import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import UserModel from '../src/models/user.model.js';
import OrderModel from '../src/models/order.model.js';
import DeliveryModel from '../src/models/delivery.model.js';
import ProductModel from '../src/models/product.model.js';
import { DELIVERY_STATUS, ORDER_STATUS, PRODUCT_STATUS, USER_ROLES } from '../src/constants/index.js';
import { expectError, PAGE_KEYS } from './helpers/api.js';
import { validProduct } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';

// Datos de la suite: 30 usuarios (21 clientes y 9 repartidores), 12 pedidos, 12 entregas (9 con
// repartidor y 3 pendientes) y 12 productos (9 con stock y 3 agotados).
const LISTADOS = [
  { ruta: '/api/users', total: 30 },
  { ruta: '/api/orders', total: 12 },
  { ruta: '/api/deliveries', total: 12 },
  { ruta: '/api/products', query: { status: 'all' }, total: 12 },
];

const FILTRADOS = [
  { ruta: '/api/users', query: { role: USER_ROLES.DRIVER }, total: 9, campo: 'role' },
  { ruta: '/api/orders', query: { status: ORDER_STATUS.ASSIGNED }, total: 9, campo: 'status' },
  { ruta: '/api/deliveries', query: { status: DELIVERY_STATUS.PENDING }, total: 3, campo: 'status' },
  { ruta: '/api/products', query: {}, total: 9, campo: 'status', valor: PRODUCT_STATUS.AVAILABLE },
];

const listar = (ruta, query = {}) => request(app).get(ruta).query(query);
const ids = (response) => response.body.payload.map((elemento) => elemento._id);

describe('Paginación de los listados', () => {
  before(async () => {
    await clearDatabase();

    const carga = await request(app).post('/api/mocks/generateData').send({ users: 30, orders: 12, deliveries: 12 });
    expect(carga.status).to.equal(201);

    for (let numero = 1; numero <= 12; numero += 1) {
      const producto = validProduct({ name: `Caja ${numero}`, stock: numero <= 3 ? 0 : 5 });
      const response = await request(app).post('/api/products').send(producto);
      expect(response.status).to.equal(201);
    }
  });

  after(clearDatabase);

  for (const { ruta, query, total } of LISTADOS) {
    describe(`GET ${ruta}`, () => {
      it('sin parámetros devuelve la primera página, de 10 resultados, con el total', async () => {
        const response = await listar(ruta, query);

        expect(response.status).to.equal(200);
        expect(response.body).to.have.all.keys(PAGE_KEYS);
        expect(response.body).to.include({
          status: 'success',
          page: 1,
          limit: 10,
          total,
          totalPages: Math.ceil(total / 10),
        });
        expect(response.body.payload).to.have.length(10);
      });

      it('con page y limit devuelve ese tramo del listado, en el mismo orden', async () => {
        const completo = await listar(ruta, { ...query, limit: 100 });
        const segunda = await listar(ruta, { ...query, page: 2, limit: 5 });

        expect(completo.status).to.equal(200);
        expect(completo.body.payload).to.have.length(total);
        expect(segunda.status).to.equal(200);
        expect(segunda.body).to.include({ page: 2, limit: 5, total, totalPages: Math.ceil(total / 5) });
        expect(ids(segunda)).to.deep.equal(ids(completo).slice(5, 10));
      });

      it('al recorrer todas las páginas cada resultado aparece una sola vez', async () => {
        const vistos = [];
        const paginas = Math.ceil(total / 7);

        for (let page = 1; page <= paginas; page += 1) {
          const response = await listar(ruta, { ...query, page, limit: 7 });
          expect(response.status).to.equal(200);
          expect(response.body.payload).to.have.length(page < paginas ? 7 : total - 7 * (paginas - 1));
          vistos.push(...ids(response));
        }

        expect(new Set(vistos).size).to.equal(total);
      });

      it('una página posterior a la última responde 200 con payload vacío y los mismos totales', async () => {
        const response = await listar(ruta, { ...query, page: 50 });

        expect(response.status).to.equal(200);
        expect(response.body).to.deep.equal({
          status: 'success',
          page: 50,
          limit: 10,
          total,
          totalPages: Math.ceil(total / 10),
          payload: [],
        });
      });

      it('responde 400 INVALID_PAGINATION si page o limit no son válidos', async () => {
        const invalidos = [
          'page=0',
          'page=-1',
          'page=abc',
          'page=1.5',
          'page=',
          'page=1&page=2',
          'limit=0',
          'limit=-10',
          'limit=101',
          'limit=todos',
          'limit=',
          'limit=5&limit=6',
        ];

        for (const texto of invalidos) {
          const response = await request(app).get(`${ruta}?${texto}`);
          expectError(response, 400, 'INVALID_PAGINATION');
          expect(response.body.message, texto).to.include(texto.startsWith('page') ? 'page' : 'limit');
        }
      });
    });
  }

  describe('índices', () => {
    const ORDEN = { createdAt: -1, _id: -1 };
    const CONSULTAS = [
      ['usuarios sin filtro', UserModel, {}],
      ['usuarios por rol', UserModel, { role: USER_ROLES.DRIVER }],
      ['pedidos sin filtro', OrderModel, {}],
      ['pedidos por estado', OrderModel, { status: ORDER_STATUS.ASSIGNED }],
      ['entregas sin filtro', DeliveryModel, {}],
      ['entregas por estado', DeliveryModel, { status: DELIVERY_STATUS.PENDING }],
      ['productos no eliminados', ProductModel, { deletedAt: null }],
      ['productos por estado', ProductModel, { deletedAt: null, status: PRODUCT_STATUS.AVAILABLE }],
    ];

    /** Etapas del plan con que MongoDB resuelve una consulta, de la última a la primera. */
    const etapasDe = (plan) => (plan ? [plan.stage, ...etapasDe(plan.inputStage)] : []);

    it('cada listado lee su página ya ordenada desde un índice, sin recorrer ni ordenar la colección', async () => {
      for (const [nombre, modelo, filtro] of CONSULTAS) {
        await modelo.init();
        const explicacion = await modelo.find(filtro).sort(ORDEN).skip(5).limit(5).explain('queryPlanner');
        const etapas = etapasDe(explicacion.queryPlanner.winningPlan);

        expect(etapas, nombre).to.include('IXSCAN');
        expect(etapas, nombre).to.not.include('COLLSCAN');
        expect(etapas, nombre).to.not.include('SORT');
      }
    });
  });

  describe('paginación junto con los filtros', () => {
    for (const { ruta, query, total, campo, valor } of FILTRADOS) {
      it(`GET ${ruta} cuenta y pagina solo los resultados del filtro`, async () => {
        const esperado = valor ?? Object.values(query)[0];
        const primera = await listar(ruta, { ...query, limit: 2 });
        const ultima = await listar(ruta, { ...query, limit: 2, page: Math.ceil(total / 2) });

        expect(primera.status).to.equal(200);
        expect(primera.body).to.include({ page: 1, limit: 2, total, totalPages: Math.ceil(total / 2) });
        expect(primera.body.payload).to.have.length(2);
        expect(ultima.body.payload).to.have.length(total % 2 === 0 ? 2 : 1);
        for (const elemento of [...primera.body.payload, ...ultima.body.payload]) {
          expect(elemento[campo]).to.equal(esperado);
        }
      });
    }

    it('un filtro inválido y una paginación inválida responden cada uno con su propio error', async () => {
      expectError(await listar('/api/users', { role: 'jefe' }), 400, 'INVALID_USER_ROLE');
      expectError(await listar('/api/orders', { status: 'on_the_way' }), 400, 'INVALID_ORDER_STATUS');
      expectError(await listar('/api/users', { role: 'jefe', limit: 0 }), 400, 'INVALID_PAGINATION');
    });
  });
});
