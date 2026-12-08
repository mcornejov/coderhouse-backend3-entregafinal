import { expect } from 'chai';
import request from 'supertest';
import app from '../../src/app.js';
import { validOrder, validUser } from './data.js';

// Peticiones que varios tests necesitan como punto de partida. Los datos se crean por la API,
// igual que lo haría un cliente, y cada creación comprueba su 201 para que una preparación
// fallida no se confunda con el caso que se quiere probar.

/**
 * Comprueba que una respuesta tenga el formato único de error de la API.
 * @param {import('supertest').Response} response
 * @param {number} statusCode
 * @param {string} code código del diccionario de errores
 */
export function expectError(response, statusCode, code) {
  expect(response.status).to.equal(statusCode);
  expect(response.body).to.have.all.keys('status', 'error', 'message');
  expect(response.body.status).to.equal('error');
  expect(response.body.error).to.equal(code);
  expect(response.body.message).to.be.a('string').that.is.not.empty;
}

/** Crea un usuario (cliente, salvo que `cambios` indique otro rol) y devuelve el payload. */
export async function createUser(cambios) {
  const response = await request(app).post('/api/users').send(validUser(cambios));
  expect(response.status).to.equal(201);
  return response.body.payload;
}

/** Crea un pedido del cliente indicado y devuelve el payload. */
export async function createOrder(customerId, cambios) {
  const response = await request(app).post('/api/orders').send(validOrder(customerId, cambios));
  expect(response.status).to.equal(201);
  return response.body.payload;
}

/** Asigna un repartidor a un pedido. Devuelve la respuesta: hay tests que esperan un rechazo. */
export const assignDriver = (orderId, driverId) =>
  request(app).post('/api/deliveries').send({ order: orderId, driver: driverId });

/** Pide un cambio de estado. Devuelve la respuesta: hay tests que esperan un rechazo. */
export const changeOrderStatus = (orderId, status) =>
  request(app).patch(`/api/orders/${orderId}/status`).send({ status });

/** Lleva un pedido por una secuencia de estados y comprueba que cada paso se acepte. */
export async function advanceOrder(orderId, ...estados) {
  for (const estado of estados) {
    expect((await changeOrderStatus(orderId, estado)).status, estado).to.equal(200);
  }
}

/** Campos de la respuesta de un listado: la página en `payload` y su posición. */
export const PAGE_KEYS = Object.freeze(['status', 'page', 'limit', 'total', 'totalPages', 'payload']);

/** Respuesta de un listado sin resultados, con la paginación por defecto. */
export const EMPTY_PAGE = Object.freeze({
  status: 'success',
  page: 1,
  limit: 10,
  total: 0,
  totalPages: 0,
  payload: [],
});
