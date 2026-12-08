import { logger as appLogger } from '../utils/logger.js';

const NS_PER_MS = 1_000_000n;
// Lo que se registra en lugar del status cuando el cliente corta la conexión antes de la respuesta
const ABORTED = 'abortada';

/**
 * Crea el middleware que registra cada petición con nivel `http`: método, ruta, status y
 * duración. Nunca registra cabeceras ni cuerpos.
 *
 * La línea se escribe cuando la conexión de la petición se cierra, haya terminado bien o no:
 * así también queda constancia de las peticiones que el cliente abandona a medio camino.
 *
 * @param {{ logger?: { http: (message: string) => void } }} [options]
 * @returns {import('express').RequestHandler}
 */
export function createHttpLogger({ logger = appLogger } = {}) {
  return function httpLogger(req, res, next) {
    const inicio = process.hrtime.bigint();

    res.on('close', () => {
      const duracionMs = (process.hrtime.bigint() - inicio) / NS_PER_MS;
      const resultado = res.writableFinished ? res.statusCode : ABORTED;
      logger.http(`${req.method} ${req.originalUrl} ${resultado} ${duracionMs} ms`);
    });

    next();
  };
}
