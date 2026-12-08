import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import DeliveryModel from '../src/models/delivery.model.js';
import UserModel from '../src/models/user.model.js';
import { deliveriesRepository } from '../src/repositories/deliveries.repository.js';
import { DELIVERY_PRIORITY, DELIVERY_STATUS, ORDER_STATUS, USER_ROLES } from '../src/constants/index.js';
import { advanceOrder, assignDriver, changeOrderStatus, createOrder, createUser, EMPTY_PAGE, PAGE_KEYS, expectError } from './helpers/api.js';
import { UNKNOWN_ID, validOrder } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';

const ORDER_KEYS = [
  '_id',
  'customer',
  'items',
  'deliveryAddress',
  'total',
  'status',
  'priority',
  'proof',
  'createdAt',
  'updatedAt',
];
const CUSTOMER_KEYS = ['_id', 'firstName', 'lastName', 'email'];

describe('API de pedidos (/api/orders)', () => {
  let cliente;
  let repartidor;

  // Los índices únicos deben existir antes de la primera escritura
  before(() => Promise.all([UserModel.init(), DeliveryModel.init()]));
  // Cada test parte de una base con un cliente y un repartidor, y nada más
  beforeEach(async () => {
    await clearDatabase();
    cliente = await createUser();
    repartidor = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
  });

  const asignar = (orderId, driverId = repartidor._id) => assignDriver(orderId, driverId);

  describe('GET /api/orders', () => {
    it('responde 200 con una lista vacía cuando no hay pedidos', async () => {
      const response = await request(app).get('/api/orders');

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal(EMPTY_PAGE);
    });

    it('lista los pedidos con sus items, su total y el resumen de su cliente', async () => {
      const primero = await createOrder(cliente._id);
      const segundo = await createOrder(cliente._id, {
        items: [{ name: 'Tubo de planos', quantity: 3, price: 1000 }],
        priority: DELIVERY_PRIORITY.HIGH,
      });

      const response = await request(app).get('/api/orders');

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys(PAGE_KEYS);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload.map((pedido) => pedido._id)).to.have.members([primero._id, segundo._id]);
      for (const pedido of response.body.payload) {
        expect(pedido).to.have.all.keys(ORDER_KEYS);
        expect(pedido.customer).to.deep.equal({
          _id: cliente._id,
          firstName: cliente.firstName,
          lastName: cliente.lastName,
          email: cliente.email,
        });
        expect(pedido.items).to.be.an('array').that.is.not.empty;
        expect(pedido.items[0]).to.have.all.keys('name', 'quantity', 'price');
      }
      const prioritario = response.body.payload.find((pedido) => pedido._id === segundo._id);
      expect(prioritario).to.include({ total: 3000, status: ORDER_STATUS.CREATED, priority: DELIVERY_PRIORITY.HIGH });
    });

    it('con ?status= devuelve solo los pedidos en ese estado', async () => {
      const asignado = await createOrder(cliente._id);
      await createOrder(cliente._id);
      await createOrder(cliente._id);
      expect((await asignar(asignado._id)).status).to.equal(201);

      const asignados = await request(app).get(`/api/orders?status=${ORDER_STATUS.ASSIGNED}`);
      const creados = await request(app).get(`/api/orders?status=${ORDER_STATUS.CREATED}`);
      const entregados = await request(app).get(`/api/orders?status=${ORDER_STATUS.DELIVERED}`);

      expect(asignados.body.payload.map((pedido) => pedido._id)).to.deep.equal([asignado._id]);
      expect(creados.body.payload).to.have.length(2);
      expect(creados.body.payload.every((pedido) => pedido.status === ORDER_STATUS.CREATED)).to.equal(true);
      expect(entregados.body).to.deep.equal(EMPTY_PAGE);
    });

    it('responde 400 INVALID_ORDER_STATUS si se filtra por un estado que no existe', async () => {
      expectError(await request(app).get('/api/orders?status=en-camino'), 400, 'INVALID_ORDER_STATUS');
    });
  });

  describe('GET /api/orders/:oid', () => {
    it('devuelve el pedido solicitado con el resumen de su cliente', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await request(app).get(`/api/orders/${pedido._id}`);

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.deep.equal(pedido);
      expect(response.body.payload).to.have.all.keys(ORDER_KEYS);
      expect(response.body.payload.customer).to.have.all.keys(CUSTOMER_KEYS);
      expect(response.body.payload.customer._id).to.equal(cliente._id);
    });

    it('responde 404 ORDER_NOT_FOUND si el pedido no existe', async () => {
      expectError(await request(app).get(`/api/orders/${UNKNOWN_ID}`), 404, 'ORDER_NOT_FOUND');
    });

    it('responde 400 INVALID_ID si el identificador no tiene el formato esperado', async () => {
      // El último tiene el largo correcto, pero no es hexadecimal
      for (const id of ['abc', '123', 'zzzzzzzzzzzzzzzzzzzzzzzz']) {
        expectError(await request(app).get(`/api/orders/${id}`), 400, 'INVALID_ID');
      }
    });
  });

  describe('POST /api/orders', () => {
    it('crea el pedido en estado created y calcula el total a partir de los items', async () => {
      const response = await request(app)
        .post('/api/orders')
        .send(validOrder(cliente._id, { total: 1, status: ORDER_STATUS.DELIVERED }));

      expect(response.status).to.equal(201);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.all.keys(ORDER_KEYS);
      expect(response.body.payload._id).to.match(/^[0-9a-f]{24}$/);
      expect(response.body.payload).to.include({
        total: 3990,
        status: ORDER_STATUS.CREATED,
        priority: DELIVERY_PRIORITY.NORMAL,
        deliveryAddress: 'Av. Providencia 1234, Santiago',
      });
      expect(response.body.payload.customer).to.include({ _id: cliente._id, email: cliente.email });
      expect(response.body.payload.items).to.deep.equal(validOrder(cliente._id).items);
    });

    it('el pedido creado queda guardado: se puede consultar por su identificador', async () => {
      const creado = await createOrder(cliente._id);

      const response = await request(app).get(`/api/orders/${creado._id}`);

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.deep.equal(creado);
    });

    it('redondea el total a dos decimales', async () => {
      const pedido = await createOrder(cliente._id, {
        items: [{ name: 'Etiqueta', quantity: 3, price: 0.1 }],
      });
      expect(pedido.total).to.equal(0.3);
    });

    it('responde 404 USER_NOT_FOUND si el cliente no existe', async () => {
      const response = await request(app).post('/api/orders').send(validOrder(UNKNOWN_ID));

      expectError(response, 404, 'USER_NOT_FOUND');
      expect(await request(app).get('/api/orders').then((r) => r.body.payload)).to.be.empty;
    });

    it('responde 400 ORDER_ITEMS_REQUIRED si faltan los items o vienen vacíos', async () => {
      for (const items of [undefined, [], 'caja', null]) {
        const response = await request(app).post('/api/orders').send(validOrder(cliente._id, { items }));
        expectError(response, 400, 'ORDER_ITEMS_REQUIRED');
      }
    });

    it('responde 400 VALIDATION_ERROR si falta la dirección o algún dato es inválido', async () => {
      const invalidos = [
        { deliveryAddress: undefined },
        { deliveryAddress: 'abc' },
        { priority: 'urgente' },
        { items: [{ name: 'Caja', quantity: 0, price: 100 }] },
        { items: [{ name: 'Caja', quantity: 1.5, price: 100 }] },
        { items: [{ name: 'Caja', quantity: 1, price: -1 }] },
        { items: [{ name: 'Caja', quantity: '2', price: 100 }] },
        { items: ['caja'] },
        { items: [{ name: 'Caja', quantity: 1, price: 1.7e308 }] },
        { items: [{ name: 'Caja', quantity: 9007199254740991, price: 1 }] },
        // Solo caracteres de ancho cero: no es una dirección
        { deliveryAddress: '\u200B'.repeat(8) },
        { customer: 'abc' },
        { customer: undefined },
      ];
      for (const cambios of invalidos) {
        const response = await request(app).post('/api/orders').send(validOrder(cliente._id, cambios));
        expectError(response, 400, 'VALIDATION_ERROR');
      }
    });

    it('responde 400 VALIDATION_ERROR si el cuerpo no es un objeto', async () => {
      expectError(await request(app).post('/api/orders').send([validOrder(cliente._id)]), 400, 'VALIDATION_ERROR');
      expectError(await request(app).post('/api/orders'), 400, 'VALIDATION_ERROR');
    });

    it('responde 400 INVALID_USER_ROLE si el cliente indicado es un repartidor', async () => {
      const response = await request(app).post('/api/orders').send(validOrder(repartidor._id));
      expectError(response, 400, 'INVALID_USER_ROLE');
    });
  });

  describe('PATCH /api/orders/:oid/status', () => {
    it('recorre el ciclo completo, mantiene la entrega al día y libera al repartidor', async () => {
      const pedido = await createOrder(cliente._id);
      expect((await asignar(pedido._id)).status).to.equal(201);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(false);

      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT);
      expect((await DeliveryModel.findOne({ order: pedido._id })).status).to.equal(
        DELIVERY_STATUS.IN_TRANSIT,
      );

      const response = await changeOrderStatus(pedido._id, ORDER_STATUS.DELIVERED);
      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys('status', 'payload');
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.all.keys(ORDER_KEYS);
      expect(response.body.payload).to.include({ _id: pedido._id, status: ORDER_STATUS.DELIVERED });
      expect(response.body.payload.customer).to.have.all.keys(CUSTOMER_KEYS);
      expect((await DeliveryModel.findOne({ order: pedido._id })).status).to.equal(
        DELIVERY_STATUS.DELIVERED,
      );
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('responde 400 INVALID_ORDER_STATUS si el estado no existe o no viene', async () => {
      const pedido = await createOrder(cliente._id);

      expectError(await changeOrderStatus(pedido._id, 'on_the_way'), 400, 'INVALID_ORDER_STATUS');
      expectError(await changeOrderStatus(pedido._id, undefined), 400, 'INVALID_ORDER_STATUS');
      expectError(await changeOrderStatus(pedido._id, 5), 400, 'INVALID_ORDER_STATUS');
      expectError(
        await request(app).patch(`/api/orders/${pedido._id}/status`).send([]),
        400,
        'INVALID_ORDER_STATUS',
      );
    });

    it('responde 404 ORDER_NOT_FOUND o 400 INVALID_ID según el identificador', async () => {
      expectError(await changeOrderStatus(UNKNOWN_ID, ORDER_STATUS.CANCELLED), 404, 'ORDER_NOT_FOUND');
      expectError(await changeOrderStatus('abc', ORDER_STATUS.CANCELLED), 400, 'INVALID_ID');
    });

    it('responde 409 ORDER_ALREADY_DELIVERED al cancelar un pedido ya entregado', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED);

      expectError(await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED), 409, 'ORDER_ALREADY_DELIVERED');
    });

    it('responde 409 ORDER_ALREADY_CANCELLED al modificar un pedido cancelado', async () => {
      const pedido = await createOrder(cliente._id);
      await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);

      expectError(await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED), 409, 'ORDER_ALREADY_CANCELLED');
      expectError(await asignar(pedido._id), 409, 'ORDER_ALREADY_CANCELLED');
    });

    it('responde 409 INVALID_STATUS_TRANSITION si se salta un paso del ciclo', async () => {
      const pedido = await createOrder(cliente._id);

      expectError(await changeOrderStatus(pedido._id, ORDER_STATUS.DELIVERED), 409, 'INVALID_STATUS_TRANSITION');
      // `assigned` solo se alcanza asignando un repartidor
      expectError(await changeOrderStatus(pedido._id, ORDER_STATUS.ASSIGNED), 409, 'INVALID_STATUS_TRANSITION');
      expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload.status).to.equal(
        ORDER_STATUS.CREATED,
      );
    });

    it('si falla la actualización de la entrega, el pedido vuelve a su estado y se puede reintentar', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      const original = deliveriesRepository.setStatusByOrder;
      deliveriesRepository.setStatusByOrder = async () => {
        throw new Error('conexión perdida');
      };

      let fallida;
      try {
        fallida = await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED);
      } finally {
        deliveriesRepository.setStatusByOrder = original;
      }

      expectError(fallida, 500, 'INTERNAL_SERVER_ERROR');
      expect(fallida.body.message).to.not.include('conexión perdida');
      expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload.status).to.equal(
        ORDER_STATUS.ASSIGNED,
      );
      await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('cancelar un pedido asignado cancela su entrega y libera al repartidor', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);

      expect((await DeliveryModel.findOne({ order: pedido._id })).status).to.equal(
        DELIVERY_STATUS.CANCELLED,
      );
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });
  });
});
