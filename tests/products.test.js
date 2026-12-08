import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import ProductModel from '../src/models/product.model.js';
import { PRODUCT_STATUS } from '../src/constants/index.js';
import { EMPTY_PAGE, expectError } from './helpers/api.js';
import { UNKNOWN_ID, validProduct } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';

async function crearProducto(cambios) {
  const response = await request(app).post('/api/products').send(validProduct(cambios));
  expect(response.status).to.equal(201);
  return response.body.payload;
}

describe('API de productos (/api/products)', () => {
  beforeEach(clearDatabase);

  describe('POST /api/products', () => {
    it('crea un producto disponible cuando tiene stock', async () => {
      const response = await request(app).post('/api/products').send(validProduct());

      expect(response.status).to.equal(201);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.include({
        name: 'Caja mediana',
        price: 1500,
        stock: 10,
        status: PRODUCT_STATUS.AVAILABLE,
      });
      expect(response.body.payload._id).to.match(/^[0-9a-f]{24}$/);
      expect(response.body.payload).to.not.have.any.keys('__v', 'deletedAt');
    });

    it('crea un producto agotado cuando el stock es 0, aunque el cliente envíe otro estado', async () => {
      const response = await request(app)
        .post('/api/products')
        .send(validProduct({ stock: 0, status: PRODUCT_STATUS.AVAILABLE }));

      expect(response.status).to.equal(201);
      expect(response.body.payload.status).to.equal(PRODUCT_STATUS.OUT_OF_STOCK);
    });

    it('responde 400 VALIDATION_ERROR si faltan campos obligatorios', async () => {
      const response = await request(app).post('/api/products').send({ stock: 2 });

      expectError(response, 400, 'VALIDATION_ERROR');
      expect(await ProductModel.countDocuments()).to.equal(0);
    });

    it('responde 400 VALIDATION_ERROR si el precio es negativo', async () => {
      const response = await request(app).post('/api/products').send(validProduct({ price: -5 }));
      expectError(response, 400, 'VALIDATION_ERROR');
    });

    it('responde 400 INVALID_JSON si el cuerpo está mal formado', async () => {
      const response = await request(app)
        .post('/api/products')
        .set('Content-Type', 'application/json')
        .send('{"name": ');

      expectError(response, 400, 'INVALID_JSON');
    });

    it('responde 413 PAYLOAD_TOO_LARGE si el cuerpo supera el límite', async () => {
      const response = await request(app)
        .post('/api/products')
        .send(validProduct({ description: 'x'.repeat(200 * 1024) }));

      expectError(response, 413, 'PAYLOAD_TOO_LARGE');
    });
  });

  describe('GET /api/products', () => {
    it('devuelve una lista vacía cuando no hay productos', async () => {
      const response = await request(app).get('/api/products');

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal(EMPTY_PAGE);
    });

    it('por defecto devuelve solo los productos disponibles', async () => {
      await crearProducto({ name: 'Con stock', stock: 4 });
      await crearProducto({ name: 'Agotado', stock: 0 });

      const response = await request(app).get('/api/products');

      expect(response.body.payload.map((producto) => producto.name)).to.deep.equal(['Con stock']);
    });

    it('con status=out_of_stock devuelve los agotados y con status=all, todos', async () => {
      await crearProducto({ name: 'Con stock', stock: 4 });
      await crearProducto({ name: 'Agotado', stock: 0 });

      const agotados = await request(app).get('/api/products?status=out_of_stock');
      const todos = await request(app).get('/api/products?status=all');

      expect(agotados.body.payload.map((producto) => producto.name)).to.deep.equal(['Agotado']);
      expect(todos.body.payload).to.have.length(2);
    });

    it('responde 400 VALIDATION_ERROR con un status desconocido o repetido', async () => {
      expectError(await request(app).get('/api/products?status=vendido'), 400, 'VALIDATION_ERROR');
      expectError(
        await request(app).get('/api/products?status=all&status=available'),
        400,
        'VALIDATION_ERROR',
      );
    });
  });

  describe('GET /api/products/:pid', () => {
    it('devuelve el producto solicitado', async () => {
      const creado = await crearProducto();
      const response = await request(app).get(`/api/products/${creado._id}`);

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.deep.equal(creado);
    });

    it('responde 404 PRODUCT_NOT_FOUND si no existe', async () => {
      expectError(await request(app).get(`/api/products/${UNKNOWN_ID}`), 404, 'PRODUCT_NOT_FOUND');
    });

    it('responde 400 INVALID_ID si el id no tiene formato válido', async () => {
      expectError(await request(app).get('/api/products/123'), 400, 'INVALID_ID');
      // Largo correcto, pero con caracteres que no son hexadecimales
      expectError(
        await request(app).get('/api/products/zzzzzzzzzzzzzzzzzzzzzzzz'),
        400,
        'INVALID_ID',
      );
    });
  });

  describe('PUT /api/products/:pid', () => {
    it('actualiza los campos enviados y conserva el resto', async () => {
      const creado = await crearProducto();
      const response = await request(app).put(`/api/products/${creado._id}`).send({ price: 1800 });

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.include({ price: 1800, name: 'Caja mediana', stock: 10 });
    });

    it('pasa a agotado cuando el stock baja a 0 y vuelve a disponible al reponer', async () => {
      const creado = await crearProducto();

      const sinStock = await request(app).put(`/api/products/${creado._id}`).send({ stock: 0 });
      expect(sinStock.body.payload.status).to.equal(PRODUCT_STATUS.OUT_OF_STOCK);

      const repuesto = await request(app).put(`/api/products/${creado._id}`).send({ stock: 7 });
      expect(repuesto.body.payload.status).to.equal(PRODUCT_STATUS.AVAILABLE);
    });

    it('responde 400 VALIDATION_ERROR sin campos editables o con valores inválidos', async () => {
      const creado = await crearProducto();

      expectError(
        await request(app).put(`/api/products/${creado._id}`).send({}),
        400,
        'VALIDATION_ERROR',
      );
      expectError(
        await request(app).put(`/api/products/${creado._id}`).send({ stock: 2.5 }),
        400,
        'VALIDATION_ERROR',
      );
    });

    it('responde 404 PRODUCT_NOT_FOUND si no existe', async () => {
      const response = await request(app).put(`/api/products/${UNKNOWN_ID}`).send({ price: 1 });
      expectError(response, 404, 'PRODUCT_NOT_FOUND');
    });
  });

  describe('DELETE /api/products/:pid', () => {
    it('elimina el producto: deja de aparecer en consultas pero su documento se conserva', async () => {
      const creado = await crearProducto();

      const response = await request(app).delete(`/api/products/${creado._id}`);
      expect(response.status).to.equal(200);
      expect(response.body.payload._id).to.equal(creado._id);

      expectError(await request(app).get(`/api/products/${creado._id}`), 404, 'PRODUCT_NOT_FOUND');
      // Ni aparece en el listado ni cuenta en su total
      expect((await request(app).get('/api/products?status=all')).body).to.deep.equal(EMPTY_PAGE);

      const documento = await ProductModel.findById(creado._id);
      expect(documento.deletedAt).to.be.instanceOf(Date);
    });

    it('un producto eliminado no se puede actualizar ni eliminar otra vez', async () => {
      const creado = await crearProducto();
      await request(app).delete(`/api/products/${creado._id}`);

      expectError(
        await request(app).put(`/api/products/${creado._id}`).send({ price: 1 }),
        404,
        'PRODUCT_NOT_FOUND',
      );
      expectError(
        await request(app).delete(`/api/products/${creado._id}`),
        404,
        'PRODUCT_NOT_FOUND',
      );
    });
  });
});
