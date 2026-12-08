import { expect } from 'chai';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../src/app.js';
import UserModel from '../src/models/user.model.js';
import OrderModel from '../src/models/order.model.js';
import DeliveryModel from '../src/models/delivery.model.js';
import {
  DELIVERY_PRIORITY,
  DELIVERY_STATUS,
  MOCK_USER_PASSWORD,
  ORDER_STATUS,
  USER_ROLES,
} from '../src/constants/index.js';
import { usersRepository } from '../src/repositories/users.repository.js';
import { ordersRepository } from '../src/repositories/orders.repository.js';
import { expectError } from './helpers/api.js';
import { clearDatabase } from './helpers/database.js';
import { startServer } from './helpers/server.js';

const contarDocumentos = async () => ({
  users: await UserModel.countDocuments(),
  orders: await OrderModel.countDocuments(),
  deliveries: await DeliveryModel.countDocuments(),
});
const BASE_VACIA = { users: 0, orders: 0, deliveries: 0 };

// Un usuario de vista previa no trae identificador ni contraseña: todavía no existe en la base
const MOCK_USER_KEYS = ['firstName', 'lastName', 'email', 'role', 'isAvailable'];
const esperarCantidadInvalida = (response) => expectError(response, 400, 'INVALID_MOCK_AMOUNT');

describe('API de datos de prueba (/api/mocks)', () => {
  before(() => Promise.all([UserModel.init(), OrderModel.init(), DeliveryModel.init()]));
  beforeEach(clearDatabase);

  describe('vistas previas: no guardan nada', () => {
    it('GET /api/mocks/users?qty=2 devuelve un cliente y un repartidor sin guardarlos', async () => {
      const response = await request(app).get('/api/mocks/users?qty=2');

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.length(2);
      expect(response.body.payload.map((usuario) => usuario.role)).to.deep.equal([
        USER_ROLES.USER,
        USER_ROLES.DRIVER,
      ]);
      for (const usuario of response.body.payload) {
        expect(usuario).to.have.all.keys(MOCK_USER_KEYS);
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('GET /api/mocks/mockingusers devuelve 50 usuarios con roles válidos', async () => {
      const response = await request(app).get('/api/mocks/mockingusers');

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys('status', 'payload');
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.length(50);
      for (const usuario of response.body.payload) {
        expect(usuario).to.have.all.keys(MOCK_USER_KEYS);
        expect(Object.values(USER_ROLES)).to.include(usuario.role);
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('GET /api/mocks/mockingorders y /orders devuelven pedidos con estados y prioridades permitidos', async () => {
      for (const ruta of ['/api/mocks/mockingorders', '/api/mocks/orders?qty=5']) {
        const response = await request(app).get(ruta);

        expect(response.status, ruta).to.equal(200);
        expect(response.body.payload).to.not.be.empty;
        for (const pedido of response.body.payload) {
          expect(pedido).to.have.all.keys(
            'customer',
            'items',
            'deliveryAddress',
            'total',
            'status',
            'priority',
          );
          expect(Object.values(ORDER_STATUS)).to.include(pedido.status);
          expect(Object.values(DELIVERY_PRIORITY)).to.include(pedido.priority);
        }
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('GET /api/mocks/drivers devuelve solo repartidores disponibles', async () => {
      const response = await request(app).get('/api/mocks/drivers?qty=4');

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.length(4);
      for (const repartidor of response.body.payload) {
        expect(repartidor).to.have.all.keys(MOCK_USER_KEYS);
        expect(repartidor).to.include({ role: USER_ROLES.DRIVER, isAvailable: true });
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('sin qty, cada vista previa devuelve 50 elementos', async () => {
      for (const ruta of ['users', 'drivers', 'orders', 'deliveries']) {
        const response = await request(app).get(`/api/mocks/${ruta}`);
        expect(response.status, ruta).to.equal(200);
        expect(response.body.payload, ruta).to.have.length(50);
      }
    });

    it('GET /api/mocks/deliveries devuelve entregas con estados permitidos', async () => {
      const response = await request(app).get('/api/mocks/deliveries?qty=10');

      expect(response.status).to.equal(200);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.length(10);
      for (const entrega of response.body.payload) {
        expect(entrega).to.have.all.keys('order', 'driver', 'status', 'priority');
        expect(Object.values(DELIVERY_STATUS)).to.include(entrega.status);
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('responden 400 INVALID_MOCK_AMOUNT con un qty inválido', async () => {
      for (const qty of ['0', '-3', '101', 'muchos', '2.5', '']) {
        esperarCantidadInvalida(await request(app).get(`/api/mocks/users?qty=${qty}`));
      }
      esperarCantidadInvalida(await request(app).get('/api/mocks/orders?qty=1&qty=2'));
      for (const ruta of ['drivers', 'orders', 'deliveries', 'mockingusers', 'mockingorders']) {
        esperarCantidadInvalida(await request(app).get(`/api/mocks/${ruta}?qty=0`));
      }
    });
  });

  describe('POST /api/mocks/seed', () => {
    it('inserta los usuarios en MongoDB y responde cuántos y en qué colección', async () => {
      const response = await request(app).post('/api/mocks/seed?qty=10');

      expect(response.status).to.equal(201);
      expect(response.body).to.deep.equal({
        status: 'success',
        payload: { insertados: 10, coleccion: 'users' },
      });
      expect(await UserModel.countDocuments()).to.equal(10);
      expect(await UserModel.countDocuments({ role: USER_ROLES.DRIVER })).to.equal(3);
    });

    it('los usuarios insertados quedan con la contraseña de prueba hasheada', async () => {
      expect((await request(app).post('/api/mocks/seed?qty=2')).status).to.equal(201);
      const usuarios = await UserModel.find().select('+password');

      expect(usuarios).to.have.length(2);

      for (const usuario of usuarios) {
        expect(usuario.password).to.not.equal(MOCK_USER_PASSWORD);
        expect(await bcrypt.compare(MOCK_USER_PASSWORD, usuario.password)).to.equal(true);
      }
    });

    it('los usuarios insertados aparecen en GET /api/users, sin contraseña', async () => {
      await request(app).post('/api/mocks/seed?qty=4');
      const response = await request(app).get('/api/users');

      expect(response.body.payload).to.have.length(4);
      expect(response.body.payload.every((usuario) => !('password' in usuario))).to.equal(true);
    });

    it('responde 400 INVALID_MOCK_AMOUNT sin qty o con un qty inválido, y no inserta', async () => {
      for (const ruta of ['/api/mocks/seed', '/api/mocks/seed?qty=0', '/api/mocks/seed?qty=500']) {
        esperarCantidadInvalida(await request(app).post(ruta));
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('se puede ejecutar varias veces sin chocar con los datos anteriores', async () => {
      for (let i = 0; i < 3; i += 1) {
        expect((await request(app).post('/api/mocks/seed?qty=20')).status).to.equal(201);
      }
      expect(await UserModel.countDocuments()).to.equal(60);
    });
  });

  describe('POST /api/mocks/generateData', () => {
    const cargar = (body) => request(app).post('/api/mocks/generateData').send(body);

    it('inserta usuarios, pedidos y entregas y resume cada colección', async () => {
      const response = await cargar({ users: 10, orders: 20, deliveries: 5 });

      expect(response.status).to.equal(201);
      expect(response.body).to.deep.equal({
        status: 'success',
        payload: [
          { insertados: 10, coleccion: 'users' },
          { insertados: 20, coleccion: 'orders' },
          { insertados: 5, coleccion: 'deliveries' },
        ],
      });
      expect(await contarDocumentos()).to.deep.equal({ users: 10, orders: 20, deliveries: 5 });
    });

    it('cada pedido pertenece a un usuario que existe y tiene rol de cliente', async () => {
      expect((await cargar({ users: 10, orders: 20 })).status).to.equal(201);
      const pedidos = await OrderModel.find().populate('customer');

      expect(pedidos).to.have.length(20);

      for (const pedido of pedidos) {
        expect(pedido.customer, 'cliente inexistente').to.not.equal(null);
        expect(pedido.customer.role).to.equal(USER_ROLES.USER);
        const total = pedido.items.reduce((suma, item) => suma + item.quantity * item.price, 0);
        expect(pedido.total).to.equal(total);
      }
    });

    it('cada entrega pertenece a un pedido distinto que existe y hereda su prioridad', async () => {
      expect((await cargar({ users: 10, orders: 8, deliveries: 8 })).status).to.equal(201);
      const entregas = await DeliveryModel.find().populate('order');

      expect(entregas).to.have.length(8);

      for (const entrega of entregas) {
        expect(entrega.order, 'pedido inexistente').to.not.equal(null);
        expect(entrega.priority).to.equal(entrega.order.priority);
      }
      expect(new Set(entregas.map((entrega) => String(entrega.order._id))).size).to.equal(8);
    });

    it('la base no admite dos entregas para un mismo pedido', async () => {
      await cargar({ users: 10, orders: 1, deliveries: 1 });
      const { order } = await DeliveryModel.findOne();

      let error;
      try {
        await DeliveryModel.create({ order });
      } catch (rechazo) {
        error = rechazo;
      }
      expect(error?.code).to.equal(11000);
    });

    it('dos cargas simultáneas no asignan el mismo repartidor a más de una entrega', async () => {
      const respuestas = await Promise.all([
        cargar({ users: 10, orders: 5, deliveries: 5 }),
        cargar({ users: 10, orders: 5, deliveries: 5 }),
        cargar({ users: 10, orders: 5, deliveries: 5 }),
      ]);
      expect(respuestas.map((response) => response.status)).to.deep.equal([201, 201, 201]);

      const asignadas = await DeliveryModel.find({ status: DELIVERY_STATUS.ASSIGNED });
      const repartidores = asignadas.map((entrega) => String(entrega.driver));

      // 9 repartidores en total: a lo sumo 9 entregas asignadas, cada una con uno distinto
      expect(new Set(repartidores).size).to.equal(repartidores.length);
      expect(repartidores).to.have.length(9);
      expect(await UserModel.countDocuments({ role: USER_ROLES.DRIVER, isAvailable: true })).to.equal(0);
    });

    it('las entregas asignadas tienen un repartidor real, y estados coherentes con su pedido', async () => {
      // 10 usuarios → 3 repartidores; 5 entregas → 3 asignadas y 2 pendientes
      await cargar({ users: 10, orders: 6, deliveries: 5 });
      const entregas = await DeliveryModel.find().populate('order').populate('driver');
      const asignadas = entregas.filter((entrega) => entrega.status === DELIVERY_STATUS.ASSIGNED);
      const pendientes = entregas.filter((entrega) => entrega.status === DELIVERY_STATUS.PENDING);

      expect(asignadas).to.have.length(3);
      expect(pendientes).to.have.length(2);
      for (const entrega of asignadas) {
        expect(entrega.driver.role).to.equal(USER_ROLES.DRIVER);
        expect(entrega.driver.isAvailable).to.equal(false);
        expect(entrega.order.status).to.equal(ORDER_STATUS.ASSIGNED);
      }
      for (const entrega of pendientes) {
        expect(entrega.driver).to.equal(null);
        expect(entrega.order.status).to.equal(ORDER_STATUS.CREATED);
      }
      expect(new Set(asignadas.map((entrega) => String(entrega.driver._id))).size).to.equal(3);
      // El pedido que no recibió entrega sigue recién creado
      expect(await OrderModel.countDocuments({ status: ORDER_STATUS.CREATED })).to.equal(3);
    });

    it('sin users usa los clientes que ya están en la base', async () => {
      await request(app).post('/api/mocks/seed?qty=5');
      // Con 50 pedidos, elegir por error a un repartidor como cliente no pasaría inadvertido
      const response = await cargar({ orders: 50 });

      expect(response.status).to.equal(201);
      expect(await UserModel.countDocuments()).to.equal(5);
      const clientes = await OrderModel.distinct('customer');
      expect(await UserModel.countDocuments({ _id: { $in: clientes }, role: USER_ROLES.USER })).to.equal(
        clientes.length,
      );
    });

    it('una segunda carga reutiliza solo repartidores que sigan disponibles', async () => {
      await cargar({ users: 10, orders: 3, deliveries: 3 });
      await cargar({ users: 1, orders: 2, deliveries: 2 });

      // Los 3 repartidores quedaron ocupados en la primera carga: las 2 entregas nuevas esperan
      expect(await DeliveryModel.countDocuments({ status: DELIVERY_STATUS.ASSIGNED })).to.equal(3);
      expect(await DeliveryModel.countDocuments({ status: DELIVERY_STATUS.PENDING })).to.equal(2);
    });

    it('los datos cargados se ven en GET /api/orders y GET /api/deliveries con sus relaciones', async () => {
      await cargar({ users: 10, orders: 4, deliveries: 2 });

      const pedidos = await request(app).get('/api/orders');
      const entregas = await request(app).get(`/api/deliveries?status=${DELIVERY_STATUS.ASSIGNED}`);

      expect(pedidos.body.payload).to.have.length(4);
      expect(pedidos.body.payload[0].customer).to.have.all.keys(
        '_id',
        'firstName',
        'lastName',
        'email',
      );
      expect(entregas.body.payload).to.have.length(2);
      expect(entregas.body.payload[0].driver).to.have.all.keys('_id', 'firstName', 'lastName', 'email');
      expect(entregas.body.payload[0].order).to.include.keys('deliveryAddress', 'total', 'status');
    });

    it('responde 400 INVALID_MOCK_AMOUNT ante cantidades inválidas y no inserta nada', async () => {
      const invalidos = [
        {},
        { users: 0, orders: 0, deliveries: 0 },
        { users: 'muchos' },
        { users: -5 },
        { users: 1000 },
        { users: 3.5 },
        { users: 5, orders: 2, deliveries: 3 },
        { orders: 3 },
        [1, 2, 3],
      ];

      for (const body of invalidos) {
        esperarCantidadInvalida(await cargar(body));
      }
      esperarCantidadInvalida(await request(app).post('/api/mocks/generateData'));
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });

    it('un pedido cancelado durante la carga no vuelve a quedar asignado', async () => {
      // La cancelación llega cuando la entrega ya existe y el pedido todavía no pasa a assigned
      const original = ordersRepository.setStatus;
      let cancelado;
      ordersRepository.setStatus = async (ids, ...resto) => {
        ordersRepository.setStatus = original;
        [cancelado] = ids;
        const cancelacion = await request(app)
          .patch(`/api/orders/${cancelado}/status`)
          .send({ status: ORDER_STATUS.CANCELLED });
        expect(cancelacion.status).to.equal(200);
        return original.call(ordersRepository, ids, ...resto);
      };

      let response;
      try {
        response = await cargar({ users: 10, orders: 2, deliveries: 2 });
      } finally {
        ordersRepository.setStatus = original;
      }

      expect(response.status).to.equal(201);
      expect((await OrderModel.findById(cancelado)).status).to.equal(ORDER_STATUS.CANCELLED);
      expect((await DeliveryModel.findOne({ order: cancelado })).status).to.equal(DELIVERY_STATUS.CANCELLED);
      expect(await OrderModel.countDocuments({ status: ORDER_STATUS.ASSIGNED })).to.equal(1);
    });
  });

  describe('falla de la base durante la carga', () => {
    it('responde 500 MOCK_GENERATION_ERROR con el formato común y sin detalles internos', async () => {
      const original = usersRepository.insertMany;
      usersRepository.insertMany = async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:27017');
      };

      let respuestas;
      try {
        respuestas = [
          await request(app).post('/api/mocks/seed?qty=3'),
          await request(app).post('/api/mocks/generateData').send({ users: 3 }),
        ];
      } finally {
        usersRepository.insertMany = original;
      }

      for (const response of respuestas) {
        expectError(response, 500, 'MOCK_GENERATION_ERROR');
        expect(JSON.stringify(response.body)).to.not.include('ECONNREFUSED');
      }
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });
  });

  describe('en producción', () => {
    // Se levanta el servidor real en otro proceso con NODE_ENV=production
    let servidor;
    let base;

    before(async function () {
      this.timeout(20000);
      servidor = await startServer({ NODE_ENV: 'production' });
      ({ base } = servidor);
    });

    after(() => servidor?.stop());

    it('las rutas de mocks no existen y el resto de la API sigue funcionando', async () => {
      for (const [method, ruta] of [
        ['GET', '/api/mocks/users'],
        ['GET', '/api/mocks/drivers'],
        ['GET', '/api/mocks/mockingusers'],
        ['POST', '/api/mocks/seed?qty=1'],
        ['POST', '/api/mocks/generateData'],
      ]) {
        const response = await fetch(base + ruta, { method });
        const body = await response.json();
        expect(response.status, ruta).to.equal(404);
        expect(body).to.have.all.keys('status', 'error', 'message');
        expect(body).to.include({ status: 'error', error: 'ROUTE_NOT_FOUND' });
      }

      expect((await fetch(`${base}/api/products`)).status).to.equal(200);
      expect(await contarDocumentos()).to.deep.equal(BASE_VACIA);
    });
  });
});
