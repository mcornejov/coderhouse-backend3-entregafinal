import { Router } from 'express';
import productsRouter from './products.router.js';
import usersRouter from './users.router.js';
import ordersRouter from './orders.router.js';
import deliveriesRouter from './deliveries.router.js';
import mocksRouter from './mocks.router.js';

/**
 * Arma el router de la API.
 * @param {{ mocksEnabled: boolean }} opciones `mocksEnabled` monta /mocks; con false, esas rutas no existen
 * @returns {import('express').Router}
 */
export function buildApiRouter({ mocksEnabled }) {
  const router = Router();

  router.use('/products', productsRouter);
  router.use('/users', usersRouter);
  router.use('/orders', ordersRouter);
  router.use('/deliveries', deliveriesRouter);

  if (mocksEnabled) router.use('/mocks', mocksRouter);

  return router;
}
