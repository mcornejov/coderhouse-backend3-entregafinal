import { AppError, ERRORS } from '../errors/index.js';

/** Toda petición que no coincidió con ninguna ruta termina aquí. */
export const notFoundHandler = (req, res, next) => {
  next(new AppError(ERRORS.ROUTE_NOT_FOUND));
};
