import { expect } from 'chai';
import { ProductsService, statusForStock } from '../../src/services/products.service.js';
import { PRODUCT_STATUS, PRODUCT_STATUS_FILTER_ALL } from '../../src/constants/index.js';
import { UNKNOWN_ID, validProduct } from '../helpers/data.js';

// Repository simulado: el service se prueba sin base de datos ni servidor HTTP.
// Anota cada llamada para poder revisar qué le pidió el service.
function fakeRepository(respuestas = {}) {
  const llamadas = [];
  const metodo = (nombre, porDefecto) => async (...args) => {
    llamadas.push({ nombre, args });
    return nombre in respuestas ? respuestas[nombre] : porDefecto(...args);
  };

  return {
    llamadas,
    isValidId: (id) => typeof id === 'string' && id.length === 24,
    getPage: metodo('getPage', () => ({ items: [], total: 0 })),
    getById: metodo('getById', () => null),
    create: metodo('create', (datos) => ({ _id: UNKNOWN_ID, ...datos })),
    updateById: metodo('updateById', (id, cambios) => ({ _id: id, ...cambios })),
    softDeleteById: metodo('softDeleteById', (id) => ({ _id: id })),
  };
}

async function capturar(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  throw new Error('Se esperaba un error y la operación terminó bien');
}

describe('ProductsService (sin base de datos)', () => {
  describe('statusForStock', () => {
    it('sin unidades el producto queda agotado', () => {
      expect(statusForStock(0)).to.equal(PRODUCT_STATUS.OUT_OF_STOCK);
    });

    it('con al menos una unidad queda disponible', () => {
      expect(statusForStock(1)).to.equal(PRODUCT_STATUS.AVAILABLE);
    });
  });

  describe('list', () => {
    it('por defecto pide solo los productos disponibles', async () => {
      const repository = fakeRepository();
      await new ProductsService(repository).list();

      expect(repository.llamadas[0].args[0]).to.deep.equal({ status: PRODUCT_STATUS.AVAILABLE });
      expect(repository.llamadas[0].args[1]).to.deep.equal({ page: 1, limit: 10, skip: 0 });
    });

    it('con status=all no filtra por estado', async () => {
      const repository = fakeRepository();
      await new ProductsService(repository).list({ status: PRODUCT_STATUS_FILTER_ALL });

      expect(repository.llamadas[0].args[0]).to.deep.equal({});
    });

    it('con status=out_of_stock pide los agotados', async () => {
      const repository = fakeRepository();
      await new ProductsService(repository).list({ status: PRODUCT_STATUS.OUT_OF_STOCK });

      expect(repository.llamadas[0].args[0]).to.deep.equal({ status: PRODUCT_STATUS.OUT_OF_STOCK });
    });

    it('rechaza un status desconocido sin consultar el repository', async () => {
      const repository = fakeRepository();
      const error = await capturar(new ProductsService(repository).list({ status: 'vendido' }));

      expect(error.code).to.equal('VALIDATION_ERROR');
      expect(repository.llamadas).to.have.length(0);
    });
  });

  describe('create', () => {
    it('calcula el estado a partir del stock', async () => {
      const service = new ProductsService(fakeRepository());

      expect((await service.create(validProduct({ stock: 3 }))).status).to.equal(
        PRODUCT_STATUS.AVAILABLE,
      );
      expect((await service.create(validProduct({ stock: 0 }))).status).to.equal(
        PRODUCT_STATUS.OUT_OF_STOCK,
      );
    });

    it('sin stock lo crea con 0 unidades y agotado', async () => {
      const { stock, ...sinStock } = validProduct();
      const creado = await new ProductsService(fakeRepository()).create(sinStock);

      expect(creado.stock).to.equal(0);
      expect(creado.status).to.equal(PRODUCT_STATUS.OUT_OF_STOCK);
    });

    it('ignora el status y los campos desconocidos que envíe el cliente', async () => {
      const repository = fakeRepository();
      await new ProductsService(repository).create(
        validProduct({ stock: 0, status: PRODUCT_STATUS.AVAILABLE, deletedAt: null, admin: true }),
      );

      const [guardado] = repository.llamadas[0].args;
      expect(guardado.status).to.equal(PRODUCT_STATUS.OUT_OF_STOCK);
      expect(guardado).to.not.have.any.keys('deletedAt', 'admin');
    });

    it('rechaza un cuerpo que no es un objeto', async () => {
      const service = new ProductsService(fakeRepository());

      for (const cuerpo of [undefined, null, 'texto', 42, []]) {
        expect((await capturar(service.create(cuerpo))).code).to.equal('VALIDATION_ERROR');
      }
    });

    it('nombra los campos obligatorios que faltan', async () => {
      const error = await capturar(new ProductsService(fakeRepository()).create({ stock: 1 }));

      expect(error.statusCode).to.equal(400);
      expect(error.message).to.include('name').and.include('price');
    });

    it('rechaza valores inválidos', async () => {
      const service = new ProductsService(fakeRepository());
      const invalidos = [
        { name: 'A' },
        { name: 123 },
        { price: -1 },
        { price: '1500' },
        { price: Infinity },
        { stock: 1.5 },
        { stock: -1 },
        { stock: '3' },
        { description: 'x'.repeat(501) },
      ];

      for (const cambio of invalidos) {
        const error = await capturar(service.create(validProduct(cambio)));
        expect(error.code, JSON.stringify(cambio)).to.equal('VALIDATION_ERROR');
      }
    });
  });

  describe('update', () => {
    it('recalcula el estado cuando cambia el stock', async () => {
      const service = new ProductsService(fakeRepository());

      expect((await service.update(UNKNOWN_ID, { stock: 0 })).status).to.equal(
        PRODUCT_STATUS.OUT_OF_STOCK,
      );
      expect((await service.update(UNKNOWN_ID, { stock: 5 })).status).to.equal(
        PRODUCT_STATUS.AVAILABLE,
      );
    });

    it('no toca el estado si el stock no cambia', async () => {
      const repository = fakeRepository();
      await new ProductsService(repository).update(UNKNOWN_ID, { price: 2000 });

      expect(repository.llamadas[0].args[1]).to.deep.equal({ price: 2000 });
    });

    it('rechaza una actualización sin campos editables', async () => {
      const error = await capturar(
        new ProductsService(fakeRepository()).update(UNKNOWN_ID, { status: 'available' }),
      );

      expect(error.code).to.equal('VALIDATION_ERROR');
    });

    it('responde PRODUCT_NOT_FOUND si el producto no existe', async () => {
      const service = new ProductsService(fakeRepository({ updateById: null }));
      const error = await capturar(service.update(UNKNOWN_ID, { price: 1 }));

      expect(error.code).to.equal('PRODUCT_NOT_FOUND');
      expect(error.statusCode).to.equal(404);
    });
  });

  describe('identificadores', () => {
    it('rechaza un id con formato inválido antes de consultar', async () => {
      const repository = fakeRepository();
      const service = new ProductsService(repository);

      for (const operacion of [
        service.getById('123'),
        service.update('123', { price: 1 }),
        service.remove('123'),
      ]) {
        expect((await capturar(operacion)).code).to.equal('INVALID_ID');
      }
      expect(repository.llamadas).to.have.length(0);
    });

    it('getById y remove responden PRODUCT_NOT_FOUND si no existe', async () => {
      const service = new ProductsService(fakeRepository({ getById: null, softDeleteById: null }));

      expect((await capturar(service.getById(UNKNOWN_ID))).code).to.equal('PRODUCT_NOT_FOUND');
      expect((await capturar(service.remove(UNKNOWN_ID))).code).to.equal('PRODUCT_NOT_FOUND');
    });
  });
});
