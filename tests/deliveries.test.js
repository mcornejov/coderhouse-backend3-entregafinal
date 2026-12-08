import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import DeliveryModel from '../src/models/delivery.model.js';
import UserModel from '../src/models/user.model.js';
import { deliveriesRepository } from '../src/repositories/deliveries.repository.js';
import { DELIVERY_PRIORITY, DELIVERY_STATUS, ORDER_STATUS, USER_ROLES } from '../src/constants/index.js';
import { advanceOrder, assignDriver, createOrder, createUser, EMPTY_PAGE, expectError } from './helpers/api.js';
import { UNKNOWN_ID } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';

const DELIVERY_KEYS = ['_id', 'order', 'driver', 'status', 'priority', 'createdAt', 'updatedAt'];
// Del pedido viaja solo el resumen, sin sus items
const ORDER_SUMMARY_KEYS = ['_id', 'customer', 'deliveryAddress', 'total', 'status', 'priority'];
const DRIVER_KEYS = ['_id', 'firstName', 'lastName', 'email'];

describe('API de entregas (/api/deliveries)', () => {
  let cliente;
  let repartidor;

  // Los índices únicos deben existir antes de la primera escritura
  before(() => Promise.all([UserModel.init(), DeliveryModel.init()]));
  // Cada test parte de una base con un cliente y un repartidor disponible, y nada más
  beforeEach(async () => {
    await clearDatabase();
    cliente = await createUser();
    repartidor = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
  });

  const asignar = (orderId, driverId = repartidor._id) => assignDriver(orderId, driverId);

  /** Deja una entrega asignada al repartidor y devuelve su payload. */
  async function crearEntrega(cambiosDelPedido) {
    const pedido = await createOrder(cliente._id, cambiosDelPedido);
    const response = await asignar(pedido._id);
    expect(response.status).to.equal(201);
    return response.body.payload;
  }

  /**
   * Deja una entrega pendiente, sin repartidor. Solo la carga de datos de prueba las crea, y lo
   * hace cuando no queda ningún repartidor disponible.
   */
  async function crearEntregaPendiente() {
    const carga = await request(app).post('/api/mocks/generateData').send({ orders: 1, deliveries: 1 });
    expect(carga.status).to.equal(201);
    return DeliveryModel.findOne({ status: DELIVERY_STATUS.PENDING });
  }

  describe('GET /api/deliveries', () => {
    it('responde 200 con una lista vacía cuando no hay entregas', async () => {
      const response = await request(app).get('/api/deliveries');

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal(EMPTY_PAGE);
    });

    it('lista las entregas con el resumen de su pedido y de su repartidor', async () => {
      const entrega = await crearEntrega();

      const response = await request(app).get('/api/deliveries');

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.length(1);
      const [listada] = response.body.payload;
      expect(listada).to.have.all.keys(DELIVERY_KEYS);
      expect(listada).to.include({ _id: entrega._id, status: DELIVERY_STATUS.ASSIGNED });
      expect(listada.order).to.have.all.keys(ORDER_SUMMARY_KEYS);
      expect(listada.order).to.include({ customer: cliente._id, total: 3990, status: ORDER_STATUS.ASSIGNED });
      expect(listada.driver).to.deep.equal({
        _id: repartidor._id,
        firstName: repartidor.firstName,
        lastName: repartidor.lastName,
        email: repartidor.email,
      });
    });

    it('con ?status= devuelve solo las entregas en ese estado; las pendientes no tienen repartidor', async () => {
      const asignada = await crearEntrega();
      // El único repartidor quedó ocupado: la siguiente entrega no tiene a quién asignarse
      const pendiente = await crearEntregaPendiente();

      const asignadas = await request(app).get(`/api/deliveries?status=${DELIVERY_STATUS.ASSIGNED}`);
      const pendientes = await request(app).get(`/api/deliveries?status=${DELIVERY_STATUS.PENDING}`);

      expect(asignadas.body.payload.map((entrega) => entrega._id)).to.deep.equal([asignada._id]);
      expect(pendientes.body.payload.map((entrega) => entrega._id)).to.deep.equal([String(pendiente._id)]);
      expect(pendientes.body.payload[0].driver).to.equal(null);
    });

    it('responde 400 INVALID_DELIVERY_STATUS si se filtra por un estado que no existe', async () => {
      expectError(await request(app).get('/api/deliveries?status=perdida'), 400, 'INVALID_DELIVERY_STATUS');
    });
  });

  describe('GET /api/deliveries/:did', () => {
    it('devuelve la entrega solicitada', async () => {
      const entrega = await crearEntrega();

      const response = await request(app).get(`/api/deliveries/${entrega._id}`);

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.deep.equal(entrega);
      expect(response.body.payload).to.have.all.keys(DELIVERY_KEYS);
      expect(response.body.payload.driver).to.have.all.keys(DRIVER_KEYS);
    });

    it('responde 404 DELIVERY_NOT_FOUND si la entrega no existe', async () => {
      expectError(await request(app).get(`/api/deliveries/${UNKNOWN_ID}`), 404, 'DELIVERY_NOT_FOUND');
    });

    it('responde 400 INVALID_ID si el identificador no tiene el formato esperado', async () => {
      expectError(await request(app).get('/api/deliveries/abc'), 400, 'INVALID_ID');
    });
  });

  describe('POST /api/deliveries', () => {
    it('asigna el repartidor: crea la entrega, lo deja no disponible y el pedido pasa a assigned', async () => {
      const pedido = await createOrder(cliente._id, { priority: DELIVERY_PRIORITY.HIGH });
      const response = await asignar(pedido._id);

      expect(response.status).to.equal(201);
      expect(response.body.payload).to.include({ status: DELIVERY_STATUS.ASSIGNED, priority: DELIVERY_PRIORITY.HIGH });
      expect(response.body.payload.order._id).to.equal(pedido._id);
      expect(response.body.payload.driver._id).to.equal(repartidor._id);
      expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload.status).to.equal(
        ORDER_STATUS.ASSIGNED,
      );
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(false);
    });

    it('responde 409 DRIVER_NOT_AVAILABLE si el repartidor ya tiene una entrega en curso', async () => {
      const primero = await createOrder(cliente._id);
      const segundo = await createOrder(cliente._id);
      await asignar(primero._id);

      expectError(await asignar(segundo._id), 409, 'DRIVER_NOT_AVAILABLE');
      expect((await request(app).get(`/api/orders/${segundo._id}`)).body.payload.status).to.equal(
        ORDER_STATUS.CREATED,
      );
      expect(await DeliveryModel.countDocuments()).to.equal(1);
    });

    it('responde 409 DELIVERY_ALREADY_ASSIGNED si el pedido ya tiene repartidor', async () => {
      const otro = await createUser({ email: 'otro.repartidor@test.com', role: USER_ROLES.DRIVER });
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);

      expectError(await asignar(pedido._id, otro._id), 409, 'DELIVERY_ALREADY_ASSIGNED');
      expect((await UserModel.findById(otro._id)).isAvailable).to.equal(true);
    });

    it('dos asignaciones simultáneas del mismo repartidor: solo una lo obtiene', async () => {
      const primero = await createOrder(cliente._id);
      const segundo = await createOrder(cliente._id);

      const respuestas = await Promise.all([asignar(primero._id), asignar(segundo._id)]);
      const estados = respuestas.map((r) => r.status).sort();

      expect(estados).to.deep.equal([201, 409]);
      expectError(respuestas.find((r) => r.status === 409), 409, 'DRIVER_NOT_AVAILABLE');
      expect(await DeliveryModel.countDocuments()).to.equal(1);
    });

    it('dos repartidores simultáneos para el mismo pedido: solo uno queda asignado', async () => {
      const otro = await createUser({ email: 'otro.repartidor@test.com', role: USER_ROLES.DRIVER });
      const pedido = await createOrder(cliente._id);

      const respuestas = await Promise.all([asignar(pedido._id), asignar(pedido._id, otro._id)]);

      expect(respuestas.map((r) => r.status).sort()).to.deep.equal([201, 409]);
      expectError(respuestas.find((r) => r.status === 409), 409, 'DELIVERY_ALREADY_ASSIGNED');
      expect(await DeliveryModel.countDocuments()).to.equal(1);
      expect(await UserModel.countDocuments({ role: USER_ROLES.DRIVER, isAvailable: false })).to.equal(1);
    });

    it('responde 404 si el pedido o el repartidor no existen', async () => {
      const pedido = await createOrder(cliente._id);

      expectError(await asignar(UNKNOWN_ID), 404, 'ORDER_NOT_FOUND');
      expectError(await asignar(pedido._id, UNKNOWN_ID), 404, 'USER_NOT_FOUND');
    });

    it('responde 400 INVALID_USER_ROLE si el usuario indicado no es repartidor', async () => {
      const pedido = await createOrder(cliente._id);
      expectError(await asignar(pedido._id, cliente._id), 400, 'INVALID_USER_ROLE');
    });

    it('responde 400 VALIDATION_ERROR si faltan datos o los identificadores son inválidos', async () => {
      const pedido = await createOrder(cliente._id);

      expectError(await request(app).post('/api/deliveries').send({}), 400, 'VALIDATION_ERROR');
      expectError(await asignar(pedido._id, 'abc'), 400, 'VALIDATION_ERROR');
      expectError(await asignar({ $ne: null }), 400, 'VALIDATION_ERROR');
    });

    it('si el pedido se cancela mientras se asigna, la asignación se deshace y el repartidor queda libre', async () => {
      const pedido = await createOrder(cliente._id);
      // La cancelación ocurre justo después de guardarse la entrega y antes de asignar el pedido
      const original = deliveriesRepository.create;
      deliveriesRepository.create = async (datos) => {
        const entrega = await original.call(deliveriesRepository, datos);
        await advanceOrder(pedido._id, ORDER_STATUS.CANCELLED);
        return entrega;
      };

      let response;
      try {
        response = await asignar(pedido._id);
      } finally {
        deliveriesRepository.create = original;
      }

      expectError(response, 409, 'ORDER_ALREADY_CANCELLED');
      expect(await DeliveryModel.countDocuments({ driver: repartidor._id, status: DELIVERY_STATUS.ASSIGNED })).to.equal(0);
      expect((await UserModel.findById(repartidor._id)).isAvailable).to.equal(true);
    });

    it('completa una entrega pendiente creada por la carga de datos de prueba', async () => {
      await crearEntrega();
      const pendiente = await crearEntregaPendiente();
      const nuevo = await createUser({ email: 'nuevo.repartidor@test.com', role: USER_ROLES.DRIVER });

      const response = await asignar(String(pendiente.order), nuevo._id);

      expect(response.status).to.equal(201);
      expect(response.body.payload._id).to.equal(String(pendiente._id));
      expect(response.body.payload.status).to.equal(DELIVERY_STATUS.ASSIGNED);
      expect(response.body.payload.driver._id).to.equal(nuevo._id);
      expect(await DeliveryModel.countDocuments()).to.equal(2);
    });
  });
});
