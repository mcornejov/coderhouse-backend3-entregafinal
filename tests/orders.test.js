import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import DeliveryModel from '../src/models/delivery.model.js';
import OrderModel from '../src/models/order.model.js';
import UserModel from '../src/models/user.model.js';
import { deliveriesRepository } from '../src/repositories/deliveries.repository.js';
import { ordersRepository } from '../src/repositories/orders.repository.js';
import { DELIVERY_PRIORITY, DELIVERY_STATUS, ORDER_STATUS, USER_ROLES } from '../src/constants/index.js';
import { advanceOrder, assignDriver, changeOrderStatus, createOrder, createUser, EMPTY_PAGE, PAGE_KEYS, expectError } from './helpers/api.js';
import { UNKNOWN_ID, validOrder } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';
import { clearUploads, FIXTURES, storedFiles } from './helpers/files.js';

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

  /**
   * Ejecuta `accion` con un método de un repository envuelto, para que otra petición ocurra en
   * un punto exacto de la operación: `antes` de la llamada real o `despues` de ella.
   */
  async function conOtraPeticion(repository, metodo, { antes, despues }, accion) {
    const original = repository[metodo];
    let pendiente = true;
    repository[metodo] = async (...argumentos) => {
      const esPrimera = pendiente;
      pendiente = false;
      if (esPrimera) await antes?.();
      const resultado = await original.apply(repository, argumentos);
      if (esPrimera) await despues?.();
      return resultado;
    };
    try {
      return await accion();
    } finally {
      repository[metodo] = original;
    }
  }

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

    it('acepta hasta 50 items y responde 400 VALIDATION_ERROR con uno más, al crear y al modificar', async () => {
      const items = (cantidad) => Array.from({ length: cantidad }, () => ({ name: 'Caja', quantity: 1, price: 10 }));
      const crear = (cantidad) =>
        request(app).post('/api/orders').send(validOrder(cliente._id, { items: items(cantidad) }));

      const enElTope = await crear(50);
      expect(enElTope.status).to.equal(201);
      expect(enElTope.body.payload.items).to.have.length(50);
      expectError(await crear(51), 400, 'VALIDATION_ERROR');
      expectError(
        await request(app).put(`/api/orders/${enElTope.body.payload._id}`).send({ items: items(51) }),
        400,
        'VALIDATION_ERROR',
      );
      expect(await OrderModel.countDocuments()).to.equal(1);
    });

    it('si el cliente se elimina mientras se crea el pedido, responde 404 USER_NOT_FOUND y el pedido no queda', async () => {
      const eliminarCliente = async () =>
        expect((await request(app).delete(`/api/users/${cliente._id}`)).status).to.equal(200);

      const response = await conOtraPeticion(ordersRepository, 'create', { antes: eliminarCliente }, () =>
        request(app).post('/api/orders').send(validOrder(cliente._id)),
      );

      expectError(response, 404, 'USER_NOT_FOUND');
      expect(await OrderModel.countDocuments()).to.equal(0);
    });

    it('si el cliente cambia de rol mientras se crea el pedido, responde 400 INVALID_USER_ROLE y el pedido no queda', async () => {
      const cambiarRol = async () =>
        expect(
          (await request(app).put(`/api/users/${cliente._id}`).send({ role: USER_ROLES.DRIVER })).status,
        ).to.equal(200);

      const response = await conOtraPeticion(ordersRepository, 'create', { antes: cambiarRol }, () =>
        request(app).post('/api/orders').send(validOrder(cliente._id)),
      );

      expectError(response, 400, 'INVALID_USER_ROLE');
      expect(await OrderModel.countDocuments()).to.equal(0);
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

    it('desde cada estado con repartidor, todo paso fuera del recorrido responde 409 y no cambia nada', async () => {
      // Recorrido válido, escrito aquí y no leído de las constantes: es lo que el test vigila
      const PASOS_VALIDOS = {
        [ORDER_STATUS.ASSIGNED]: [ORDER_STATUS.PICKED_UP, ORDER_STATUS.CANCELLED],
        [ORDER_STATUS.PICKED_UP]: [ORDER_STATUS.IN_TRANSIT],
        [ORDER_STATUS.IN_TRANSIT]: [ORDER_STATUS.DELIVERED],
      };
      const CAMINO = {
        [ORDER_STATUS.ASSIGNED]: [],
        [ORDER_STATUS.PICKED_UP]: [ORDER_STATUS.PICKED_UP],
        [ORDER_STATUS.IN_TRANSIT]: [ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT],
      };

      for (const [estado, validos] of Object.entries(PASOS_VALIDOS)) {
        const conductor = await createUser({ email: `repartidor.${estado}@test.com`, role: USER_ROLES.DRIVER });
        const pedido = await createOrder(cliente._id);
        expect((await asignar(pedido._id, conductor._id)).status).to.equal(201);
        await advanceOrder(pedido._id, ...CAMINO[estado]);

        const noPermitidos = Object.values(ORDER_STATUS).filter((destino) => !validos.includes(destino));
        for (const destino of noPermitidos) {
          const response = await changeOrderStatus(pedido._id, destino);
          expectError(response, 409, 'INVALID_STATUS_TRANSITION');
        }
        expect((await OrderModel.findById(pedido._id)).status, estado).to.equal(estado);
        expect((await UserModel.findById(conductor._id)).isAvailable, estado).to.equal(false);
      }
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

    it('de dos cancelaciones simultáneas, la que llega tarde responde 409 ORDER_ALREADY_CANCELLED', async () => {
      const pedido = await createOrder(cliente._id);
      const cancelar = () => changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED);

      // La otra cancelación se completa entre la lectura y la escritura de esta
      let primera;
      const segunda = await conOtraPeticion(
        ordersRepository,
        'updateStatus',
        { antes: async () => { primera = await cancelar(); } },
        cancelar,
      );

      expect(primera.status).to.equal(200);
      expectError(segunda, 409, 'ORDER_ALREADY_CANCELLED');
    });

    it('si el pedido se cancela mientras recibe su comprobante, responde 409 y el archivo no queda', async () => {
      const pedido = await createOrder(cliente._id);
      const cancelar = async () =>
        expect((await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED)).status).to.equal(200);

      const response = await conOtraPeticion(ordersRepository, 'replaceProof', { antes: cancelar }, () =>
        request(app).post(`/api/orders/${pedido._id}/proof`).attach('proof', FIXTURES.PDF),
      );

      expectError(response, 409, 'ORDER_ALREADY_CANCELLED');
      expect((await OrderModel.findById(pedido._id)).proof).to.equal(null);
      expect(storedFiles()).to.be.empty;
    });
  });

  describe('PUT /api/orders/:oid', () => {
    const modificar = (orderId, cambios) => request(app).put(`/api/orders/${orderId}`).send(cambios);

    it('modifica la dirección y la prioridad de un pedido sin repartidor, y conserva lo demás', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await modificar(pedido._id, {
        deliveryAddress: '  Av. Apoquindo 4500, oficina 12  ',
        priority: DELIVERY_PRIORITY.HIGH,
      });

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys('status', 'payload');
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.all.keys(ORDER_KEYS);
      expect(response.body.payload).to.include({
        _id: pedido._id,
        deliveryAddress: 'Av. Apoquindo 4500, oficina 12',
        priority: DELIVERY_PRIORITY.HIGH,
        status: ORDER_STATUS.CREATED,
        total: pedido.total,
      });
      expect(response.body.payload.items).to.deep.equal(pedido.items);
      expect(response.body.payload.customer).to.deep.equal(pedido.customer);
    });

    it('al cambiar los items vuelve a calcular el total, y el cambio queda guardado', async () => {
      const pedido = await createOrder(cliente._id);
      const items = [{ name: 'Tubo de planos', quantity: 3, price: 1200.5, sku: 'no-se-guarda' }];

      const response = await modificar(pedido._id, { items });
      const guardado = await request(app).get(`/api/orders/${pedido._id}`);

      expect(response.status).to.equal(200);
      expect(response.body.payload.total).to.equal(3601.5);
      expect(guardado.body.payload.items).to.deep.equal([{ name: 'Tubo de planos', quantity: 3, price: 1200.5 }]);
      expect(guardado.body.payload.total).to.equal(3601.5);
    });

    it('ignora el cliente, el estado y el total que vengan en el cuerpo', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await modificar(pedido._id, {
        priority: DELIVERY_PRIORITY.LOW,
        customer: repartidor._id,
        status: ORDER_STATUS.DELIVERED,
        total: 1,
      });

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.include({ status: ORDER_STATUS.CREATED, total: pedido.total });
      expect(response.body.payload.customer._id).to.equal(cliente._id);
    });

    it('responde 400 VALIDATION_ERROR si no viene ningún campo modificable o algún valor es inválido', async () => {
      const pedido = await createOrder(cliente._id);
      const invalidos = [
        {},
        { customer: repartidor._id },
        { deliveryAddress: 'abc' },
        { deliveryAddress: 12345 },
        { priority: 'urgente' },
        { items: [{ name: 'Caja', quantity: 0, price: 10 }] },
        { items: [{ name: 'Caja', quantity: 1, price: -1 }] },
        { items: ['caja'] },
      ];

      for (const cambios of invalidos) {
        expectError(await modificar(pedido._id, cambios), 400, 'VALIDATION_ERROR');
      }
      expectError(await request(app).put(`/api/orders/${pedido._id}`).send([]), 400, 'VALIDATION_ERROR');
      // Nada de lo rechazado modificó el pedido
      expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload).to.deep.equal(pedido);
    });

    it('responde 400 ORDER_ITEMS_REQUIRED si los items vienen vacíos o no son una lista', async () => {
      const pedido = await createOrder(cliente._id);

      expectError(await modificar(pedido._id, { items: [] }), 400, 'ORDER_ITEMS_REQUIRED');
      expectError(await modificar(pedido._id, { items: 'caja' }), 400, 'ORDER_ITEMS_REQUIRED');
    });

    it('responde 404 ORDER_NOT_FOUND o 400 INVALID_ID según el identificador', async () => {
      expectError(await modificar(UNKNOWN_ID, { priority: DELIVERY_PRIORITY.LOW }), 404, 'ORDER_NOT_FOUND');
      expectError(await modificar('abc', { priority: DELIVERY_PRIORITY.LOW }), 400, 'INVALID_ID');
    });

    it('responde 409 ORDER_NOT_EDITABLE cuando el pedido ya tiene repartidor, y no lo modifica', async () => {
      const pedido = await createOrder(cliente._id);
      expect((await asignar(pedido._id)).status).to.equal(201);

      for (const estado of [ORDER_STATUS.ASSIGNED, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT]) {
        if (estado !== ORDER_STATUS.ASSIGNED) await advanceOrder(pedido._id, estado);
        expectError(await modificar(pedido._id, { deliveryAddress: 'Otra dirección 123' }), 409, 'ORDER_NOT_EDITABLE');
      }
      expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload.deliveryAddress).to.equal(
        pedido.deliveryAddress,
      );
    });

    it('responde 409 con el código de su estado final si el pedido ya fue entregado o cancelado', async () => {
      const entregado = await createOrder(cliente._id);
      await asignar(entregado._id);
      await advanceOrder(entregado._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED);
      const cancelado = await createOrder(cliente._id);
      await advanceOrder(cancelado._id, ORDER_STATUS.CANCELLED);

      expectError(await modificar(entregado._id, { priority: DELIVERY_PRIORITY.LOW }), 409, 'ORDER_ALREADY_DELIVERED');
      expectError(await modificar(cancelado._id, { priority: DELIVERY_PRIORITY.LOW }), 409, 'ORDER_ALREADY_CANCELLED');
    });

    it('la prioridad nueva llega a la entrega pendiente del pedido', async () => {
      const pedido = await createOrder(cliente._id, { priority: DELIVERY_PRIORITY.LOW });
      // Una entrega pendiente, como las que deja la carga de datos de prueba sin repartidores
      await DeliveryModel.create({ order: pedido._id, priority: DELIVERY_PRIORITY.LOW });

      expect((await modificar(pedido._id, { priority: DELIVERY_PRIORITY.HIGH })).status).to.equal(200);

      expect((await DeliveryModel.findOne({ order: pedido._id })).priority).to.equal(DELIVERY_PRIORITY.HIGH);
    });

    it('si la prioridad cambia mientras se asigna el repartidor, la entrega queda con la definitiva', async () => {
      const pedido = await createOrder(cliente._id, { priority: DELIVERY_PRIORITY.LOW });
      // La modificación ocurre después de que la asignación leyó el pedido y antes de que se cree
      // la entrega: todavía no hay entrega que la modificación pueda poner al día
      const cambiar = async () =>
        expect((await modificar(pedido._id, { priority: DELIVERY_PRIORITY.HIGH })).status).to.equal(200);

      const response = await conOtraPeticion(deliveriesRepository, 'create', { antes: cambiar }, () =>
        asignar(pedido._id),
      );

      expect(response.status).to.equal(201);
      expect(response.body.payload.priority).to.equal(DELIVERY_PRIORITY.HIGH);
      expect(response.body.payload.order.priority).to.equal(DELIVERY_PRIORITY.HIGH);
    });
  });

  describe('DELETE /api/orders/:oid', () => {
    const eliminar = (orderId) => request(app).delete(`/api/orders/${orderId}`);

    beforeEach(clearUploads);

    it('elimina un pedido sin repartidor: lo devuelve y deja de existir', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await eliminar(pedido._id);

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys('status', 'payload');
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.deep.equal(pedido);
      expectError(await request(app).get(`/api/orders/${pedido._id}`), 404, 'ORDER_NOT_FOUND');
      expectError(await eliminar(pedido._id), 404, 'ORDER_NOT_FOUND');
    });

    it('elimina un pedido cancelado junto con su entrega, sin tocar al repartidor ya liberado', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);

      const response = await eliminar(pedido._id);

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.include({ _id: pedido._id, status: ORDER_STATUS.CANCELLED });
      expect(await DeliveryModel.countDocuments({ order: pedido._id })).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
      // Sin pedidos ni entregas asociados, el cliente y el repartidor ya se pueden eliminar
      expect((await request(app).delete(`/api/users/${cliente._id}`)).status).to.equal(200);
      expect((await request(app).delete(`/api/users/${repartidor._id}`)).status).to.equal(200);
    });

    it('eliminar un pedido cancelado no libera al repartidor, que ya puede estar en otro pedido', async () => {
      const cancelado = await createOrder(cliente._id);
      await asignar(cancelado._id);
      await advanceOrder(cancelado._id, ORDER_STATUS.CANCELLED);
      const otro = await createOrder(cliente._id);
      expect((await asignar(otro._id)).status).to.equal(201);

      expect((await eliminar(cancelado._id)).status).to.equal(200);

      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(false);
      expect(await DeliveryModel.countDocuments({ driver: repartidor._id })).to.equal(1);
    });

    it('elimina también la entrega pendiente del pedido y el archivo de su comprobante', async () => {
      const pedido = await createOrder(cliente._id);
      await DeliveryModel.create({ order: pedido._id });
      const carga = await request(app).post(`/api/orders/${pedido._id}/proof`).attach('proof', FIXTURES.PNG);
      expect(carga.status).to.equal(200);
      expect(storedFiles()).to.have.length(1);

      const response = await eliminar(pedido._id);

      expect(response.status).to.equal(200);
      expect(response.body.payload.proof.fileName).to.equal(carga.body.payload.proof.fileName);
      expect(await DeliveryModel.countDocuments()).to.equal(0);
      expect(storedFiles()).to.be.empty;
    });

    it('responde 409 ORDER_NOT_EDITABLE si el pedido tiene repartidor o va en camino, y lo conserva', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);

      for (const estado of [ORDER_STATUS.ASSIGNED, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT]) {
        if (estado !== ORDER_STATUS.ASSIGNED) await advanceOrder(pedido._id, estado);
        expectError(await eliminar(pedido._id), 409, 'ORDER_NOT_EDITABLE');
      }
      expect((await request(app).get(`/api/orders/${pedido._id}`)).status).to.equal(200);
      expect(await DeliveryModel.countDocuments({ order: pedido._id })).to.equal(1);
    });

    it('responde 409 ORDER_ALREADY_DELIVERED si el pedido ya fue entregado', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED);

      const response = await eliminar(pedido._id);

      expectError(response, 409, 'ORDER_ALREADY_DELIVERED');
      expect(response.body.message).to.equal('Un pedido entregado no se puede eliminar');
    });

    it('responde 404 ORDER_NOT_FOUND o 400 INVALID_ID según el identificador', async () => {
      expectError(await eliminar(UNKNOWN_ID), 404, 'ORDER_NOT_FOUND');
      expectError(await eliminar('abc'), 400, 'INVALID_ID');
      expectError(await eliminar('zzzzzzzzzzzzzzzzzzzzzzzz'), 400, 'INVALID_ID');
    });

    it('si no se puede eliminar la entrega, el pedido se restaura tal como estaba y se puede reintentar', async () => {
      const pedido = await createOrder(cliente._id);
      await DeliveryModel.create({ order: pedido._id });
      const antes = await OrderModel.findById(pedido._id).lean();
      const original = deliveriesRepository.deleteByOrder;
      deliveriesRepository.deleteByOrder = async () => {
        throw new Error('conexión perdida');
      };

      let fallida;
      try {
        fallida = await eliminar(pedido._id);
      } finally {
        deliveriesRepository.deleteByOrder = original;
      }

      expectError(fallida, 500, 'INTERNAL_SERVER_ERROR');
      expect(await OrderModel.findById(pedido._id).lean()).to.deep.equal(antes);
      expect(await DeliveryModel.countDocuments({ order: pedido._id })).to.equal(1);
      expect((await eliminar(pedido._id)).status).to.equal(200);
      expect(await DeliveryModel.countDocuments()).to.equal(0);
    });

    it('si el pedido se elimina mientras se le asigna un repartidor, la asignación se deshace', async () => {
      const pedido = await createOrder(cliente._id);
      // La eliminación ocurre justo después de guardarse la entrega y antes de asignar el pedido
      const original = deliveriesRepository.create;
      deliveriesRepository.create = async (datos) => {
        const entrega = await original.call(deliveriesRepository, datos);
        expect((await eliminar(pedido._id)).status).to.equal(200);
        return entrega;
      };

      let response;
      try {
        response = await asignar(pedido._id);
      } finally {
        deliveriesRepository.create = original;
      }

      expectError(response, 404, 'ORDER_NOT_FOUND');
      expect(await DeliveryModel.countDocuments()).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('si el pedido se elimina mientras se cancela, el repartidor no queda retenido', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      // La eliminación ocurre cuando el pedido ya figura cancelado y su entrega todavía no
      let eliminacion;
      const cancelacion = await conOtraPeticion(
        deliveriesRepository,
        'setStatusByOrder',
        { antes: async () => { eliminacion = await eliminar(pedido._id); } },
        () => changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED),
      );

      expect([cancelacion.status, eliminacion.status]).to.deep.equal([200, 200]);
      expect(await OrderModel.countDocuments()).to.equal(0);
      expect(await DeliveryModel.countDocuments()).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
      // El repartidor puede tomar otro pedido
      expect((await asignar((await createOrder(cliente._id))._id)).status).to.equal(201);
    });

    it('si el pedido se cancela justo cuando se intenta eliminar, la eliminación se completa', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      // El primer intento encuentra el pedido asignado; la cancelación llega inmediatamente después
      const cancelar = async () =>
        expect((await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED)).status).to.equal(200);

      const response = await conOtraPeticion(ordersRepository, 'deleteIfStatus', { despues: cancelar }, () =>
        eliminar(pedido._id),
      );

      expect(response.status).to.equal(200);
      expect(response.body.payload.status).to.equal(ORDER_STATUS.CANCELLED);
      expect(await OrderModel.countDocuments()).to.equal(0);
      expect(await DeliveryModel.countDocuments()).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('si el pedido se cancela después de que la eliminación lo vio asignado, responde 409 y al repetirla se elimina', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      // La cancelación llega después de la lectura con que la eliminación decide su respuesta:
      // la segunda del flujo (la primera es la que comprueba que el pedido existe)
      const original = ordersRepository.getById;
      let lecturas = 0;
      ordersRepository.getById = async (...argumentos) => {
        lecturas += 1;
        const esLaDecisiva = lecturas === 2;
        const resultado = await original.apply(ordersRepository, argumentos);
        if (esLaDecisiva) await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED);
        return resultado;
      };

      let response;
      try {
        response = await eliminar(pedido._id);
      } finally {
        ordersRepository.getById = original;
      }

      // Responde por el estado que leyó (asignado), no por uno posterior
      expectError(response, 409, 'ORDER_NOT_EDITABLE');
      expect((await eliminar(pedido._id)).status).to.equal(200);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('si el pedido se elimina mientras cambia de estado, el cambio responde 404 ORDER_NOT_FOUND', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await conOtraPeticion(
        ordersRepository,
        'updateStatus',
        { antes: async () => expect((await eliminar(pedido._id)).status).to.equal(200) },
        () => changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED),
      );

      expectError(response, 404, 'ORDER_NOT_FOUND');
    });

    it('si el pedido se elimina justo después de recibir su comprobante, la carga responde 404 y no queda el archivo', async () => {
      const pedido = await createOrder(cliente._id);

      const response = await conOtraPeticion(
        ordersRepository,
        'replaceProof',
        { despues: async () => expect((await eliminar(pedido._id)).status).to.equal(200) },
        () => request(app).post(`/api/orders/${pedido._id}/proof`).attach('proof', FIXTURES.PDF),
      );

      expectError(response, 404, 'ORDER_NOT_FOUND');
      expect(storedFiles()).to.be.empty;
    });

    it('si el pedido de una entrega pendiente se elimina mientras se le asigna un repartidor, responde 404 y lo libera', async () => {
      const pedido = await createOrder(cliente._id);
      await DeliveryModel.create({ order: pedido._id });

      const response = await conOtraPeticion(
        deliveriesRepository,
        'assignDriver',
        { antes: async () => expect((await eliminar(pedido._id)).status).to.equal(200) },
        () => asignar(pedido._id),
      );

      expectError(response, 404, 'ORDER_NOT_FOUND');
      expect(await DeliveryModel.countDocuments()).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('eliminar y asignar a la vez nunca dejan una entrega sin pedido ni a un repartidor retenido', async () => {
      for (let ronda = 0; ronda < 5; ronda += 1) {
        const pedido = await createOrder(cliente._id);

        const [eliminacion, asignacion] = await Promise.all([eliminar(pedido._id), asignar(pedido._id)]);

        const existe = (await OrderModel.countDocuments({ _id: pedido._id })) === 1;
        const entregas = await DeliveryModel.countDocuments({ order: pedido._id });
        const libre = (await UserModel.findById(repartidor._id)).isAvailable;
        // Gana una de las dos: o el pedido se eliminó (sin entrega, repartidor libre) o quedó asignado
        expect([eliminacion.status, asignacion.status], `ronda ${ronda}`).to.satisfy(
          ([borrado, asignado]) => (borrado === 200) !== (asignado === 201),
        );
        expect({ existe, entregas, libre }, `ronda ${ronda}`).to.deep.equal(
          eliminacion.status === 200
            ? { existe: false, entregas: 0, libre: true }
            : { existe: true, entregas: 1, libre: false },
        );
        if (existe) await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);
      }
    });
  });

  describe('GET /api/orders/:oid/tracking', () => {
    const TRACKING_KEYS = [
      'order',
      'status',
      'priority',
      'deliveryAddress',
      'history',
      'delivery',
      'proofUploaded',
      'createdAt',
      'updatedAt',
    ];
    const seguir = (orderId) => request(app).get(`/api/orders/${orderId}/tracking`);
    const pasos = (response) => response.body.payload.history.map((paso) => paso.status);

    it('un pedido recién creado tiene un solo paso en su historial y todavía no tiene entrega', async () => {
      const pedido = await createOrder(cliente._id, { priority: DELIVERY_PRIORITY.HIGH });

      const response = await seguir(pedido._id);

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys('status', 'payload');
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.all.keys(TRACKING_KEYS);
      expect(response.body.payload).to.deep.include({
        order: pedido._id,
        status: ORDER_STATUS.CREATED,
        priority: DELIVERY_PRIORITY.HIGH,
        deliveryAddress: pedido.deliveryAddress,
        delivery: null,
        proofUploaded: false,
      });
      expect(pasos(response)).to.deep.equal([ORDER_STATUS.CREATED]);
      expect(response.body.payload.history[0]).to.have.all.keys('status', 'changedAt');
    });

    it('registra cada estado por el que pasa el pedido, en orden y con su fecha, e informa la entrega y el repartidor', async () => {
      const pedido = await createOrder(cliente._id);
      const { body: asignacion } = await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT);

      const response = await seguir(pedido._id);
      const { history, delivery } = response.body.payload;

      expect(response.status).to.equal(200);
      expect(response.body.payload.status).to.equal(ORDER_STATUS.IN_TRANSIT);
      expect(pasos(response)).to.deep.equal([
        ORDER_STATUS.CREATED,
        ORDER_STATUS.ASSIGNED,
        ORDER_STATUS.PICKED_UP,
        ORDER_STATUS.IN_TRANSIT,
      ]);
      const fechas = history.map((paso) => Date.parse(paso.changedAt));
      expect(fechas.every((fecha) => !Number.isNaN(fecha))).to.equal(true);
      expect(fechas).to.deep.equal([...fechas].sort((a, b) => a - b));
      expect(delivery).to.have.all.keys('_id', 'status', 'driver');
      expect(delivery).to.include({ _id: asignacion.payload._id, status: DELIVERY_STATUS.IN_TRANSIT });
      expect(delivery.driver).to.deep.equal({
        _id: repartidor._id,
        firstName: repartidor.firstName,
        lastName: repartidor.lastName,
        email: repartidor.email,
      });
    });

    it('informa si el pedido ya tiene comprobante y termina el historial en delivered', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED);
      expect((await request(app).post(`/api/orders/${pedido._id}/proof`).attach('proof', FIXTURES.PDF)).status).to.equal(200);

      const response = await seguir(pedido._id);

      expect(response.body.payload.proofUploaded).to.equal(true);
      expect(response.body.payload.delivery.status).to.equal(DELIVERY_STATUS.DELIVERED);
      expect(pasos(response).at(-1)).to.equal(ORDER_STATUS.DELIVERED);
      expect(pasos(response)).to.have.length(5);
    });

    it('un pedido cancelado antes de tener repartidor queda con dos pasos y sin entrega', async () => {
      const pedido = await createOrder(cliente._id);
      await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);

      const response = await seguir(pedido._id);

      expect(pasos(response)).to.deep.equal([ORDER_STATUS.CREATED, ORDER_STATUS.CANCELLED]);
      expect(response.body.payload.delivery).to.equal(null);
    });

    it('una entrega pendiente aparece sin repartidor', async () => {
      const pedido = await createOrder(cliente._id);
      await DeliveryModel.create({ order: pedido._id });

      const response = await seguir(pedido._id);

      expect(response.body.payload.delivery).to.include({ status: DELIVERY_STATUS.PENDING, driver: null });
    });

    it('un cambio de estado que se deshace no deja rastro en el historial', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);
      const original = deliveriesRepository.setStatusByOrder;
      deliveriesRepository.setStatusByOrder = async () => {
        throw new Error('conexión perdida');
      };
      try {
        expect((await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED)).status).to.equal(500);
      } finally {
        deliveriesRepository.setStatusByOrder = original;
      }

      expect(pasos(await seguir(pedido._id))).to.deep.equal([ORDER_STATUS.CREATED, ORDER_STATUS.ASSIGNED]);
    });

    it('el historial no acompaña al pedido en sus demás respuestas', async () => {
      const pedido = await createOrder(cliente._id);
      const lista = await request(app).get('/api/orders');

      expect(pedido).to.not.have.property('statusHistory');
      expect(lista.body.payload[0]).to.have.all.keys(ORDER_KEYS);
    });

    it('un pedido guardado sin historial responde con el historial vacío', async () => {
      const pedido = await createOrder(cliente._id);
      await OrderModel.collection.updateOne({ _id: (await OrderModel.findById(pedido._id))._id }, { $unset: { statusHistory: '' } });

      const response = await seguir(pedido._id);

      expect(response.status).to.equal(200);
      expect(response.body.payload.history).to.deep.equal([]);
    });

    it('los pedidos de la carga de datos de prueba también nacen con historial', async () => {
      const carga = await request(app).post('/api/mocks/generateData').send({ orders: 2, deliveries: 1 });
      expect(carga.status).to.equal(201);
      const asignado = await OrderModel.findOne({ status: ORDER_STATUS.ASSIGNED }).lean();
      const creado = await OrderModel.findOne({ status: ORDER_STATUS.CREATED }).lean();

      expect(pasos(await seguir(asignado._id))).to.deep.equal([ORDER_STATUS.CREATED, ORDER_STATUS.ASSIGNED]);
      expect(pasos(await seguir(creado._id))).to.deep.equal([ORDER_STATUS.CREATED]);
    });

    it('responde 404 ORDER_NOT_FOUND o 400 INVALID_ID según el identificador', async () => {
      expectError(await seguir(UNKNOWN_ID), 404, 'ORDER_NOT_FOUND');
      expectError(await seguir('abc'), 400, 'INVALID_ID');
    });

    it('solo admite GET', async () => {
      const pedido = await createOrder(cliente._id);
      expectError(await request(app).post(`/api/orders/${pedido._id}/tracking`), 404, 'ROUTE_NOT_FOUND');
    });
  });
});
