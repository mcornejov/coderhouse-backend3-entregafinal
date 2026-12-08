import { inspect } from 'node:util';
import { RESPONSE_STATUS } from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { logger as appLogger } from '../utils/logger.js';

// Errores que el lector de JSON de Express atribuye al cliente, según su status HTTP
const CLIENT_ERRORS_BY_STATUS = new Map([
  [ERRORS.PAYLOAD_TOO_LARGE.statusCode, ERRORS.PAYLOAD_TOO_LARGE],
  [ERRORS.UNSUPPORTED_MEDIA_TYPE.statusCode, ERRORS.UNSUPPORTED_MEDIA_TYPE],
]);
const JSON_SYNTAX_ERROR_TYPE = 'entity.parse.failed';
// Los errores del driver de MongoDB y de la conexión se llaman Mongo… (MongoServerError,
// MongoNetworkError, MongooseServerSelectionError, …)
const DATABASE_ERROR_NAME = /^Mongo/;
const SERVER_ERROR_STATUS = 500;
// Cabeceras que describen un archivo estático. Si el error nació al entregarlo (un rango
// imposible, una condición que no se cumple), ya estaban puestas y no valen para esta respuesta
const STATIC_FILE_HEADERS = Object.freeze([
  'Content-Range',
  'Accept-Ranges',
  'ETag',
  'Last-Modified',
  'Cache-Control',
]);

/**
 * Busca en el diccionario el error que corresponde a una falla que no es un AppError.
 * @param {unknown} error
 * @returns {import('../errors/dictionary.js').ErrorDefinition}
 */
function definitionFor(error) {
  // Express lanza URIError cuando la ruta trae un %XX que no se puede decodificar
  if (error instanceof URIError) return ERRORS.BAD_REQUEST;
  if (error?.type === JSON_SYNTAX_ERROR_TYPE) return ERRORS.INVALID_JSON;

  // El lector de JSON marca con `expose` y un status 4xx los problemas de la petición:
  // cuerpo demasiado grande, codificación no soportada, cuerpo comprimido ilegible, etc.
  const status = error?.status;
  if (error?.expose === true && status >= 400 && status < SERVER_ERROR_STATUS) {
    return CLIENT_ERRORS_BY_STATUS.get(status) ?? ERRORS.BAD_REQUEST;
  }

  if (typeof error?.name === 'string' && DATABASE_ERROR_NAME.test(error.name)) {
    return ERRORS.DATABASE_ERROR;
  }
  return ERRORS.INTERNAL_SERVER_ERROR;
}

/**
 * Traza de un error para el registro. Si el error envuelve a otro (`cause`), agrega también
 * la traza del original, que es la que dice dónde nació la falla.
 * @param {unknown} error
 * @returns {string|undefined}
 */
function traceOf(error) {
  if (!(error instanceof Error)) return undefined;
  const { cause } = error;
  if (cause === undefined) return error.stack;
  return `${error.stack}\nCausa: ${cause instanceof Error ? cause.stack : inspect(cause)}`;
}

/**
 * Crea el middleware global de errores: el único lugar de la API que arma respuestas de error.
 *
 * - Un AppError responde con su código, status y mensaje.
 * - Un problema de la petición detectado por Express responde con su entrada del diccionario.
 * - Cualquier otra falla responde un 500 con mensaje genérico, sin detalles internos.
 *
 * Cada error queda además en el registro, con un nivel acorde a su gravedad: los errores
 * esperados (4xx) como `warning` y las fallas del servidor (5xx) como `error`, con la traza de
 * la falla que las provocó.
 *
 * @param {{ exposeDetails?: boolean,
 *   logger?: { warning: Function, error: Function } }} [options]
 *   `exposeDetails`: agrega la propiedad `details` a la respuesta. Pensado solo para desarrollo.
 *   `logger`: destino del registro; por defecto, el logger de la aplicación.
 * @returns {import('express').ErrorRequestHandler}
 */
export function createErrorHandler({ exposeDetails = false, logger = appLogger } = {}) {
  // Express reconoce un middleware de errores por sus cuatro parámetros
  return function errorHandler(error, req, res, next) {
    // Si la respuesta ya comenzó a enviarse no se puede cambiar: se delega en Express
    if (res.headersSent) {
      next(error);
      return;
    }

    const esAppError = error instanceof AppError;
    // Un AppError ya trae el código y el status de su entrada del diccionario
    const { code, statusCode } = esAppError ? error : definitionFor(error);
    // El mensaje de una falla inesperada puede traer datos internos: se responde el del diccionario
    const message = esAppError ? error.message : ERRORS[code].message;
    const origen = `${statusCode} ${code} en ${req.method} ${req.originalUrl}`;

    if (statusCode >= SERVER_ERROR_STATUS) {
      // El registro sí conserva el mensaje original y la traza: es lo que permite investigar.
      // `inspect` describe cualquier valor lanzado, incluso los que no se pueden convertir a texto.
      const original = error instanceof Error ? error.message : inspect(error);
      // Un AppError sin causa lo lanzó la aplicación a propósito (por ejemplo, el health check
      // sin base de datos): su traza no aporta y se repetiría en cada consulta
      const deliberado = esAppError && error.cause === undefined;
      // Se registra como objeto: así la traza no se pierde aunque la URL traiga un "%"
      logger.error({ message: `${origen}: ${original}`, stack: deliberado ? undefined : traceOf(error) });
    } else if (!req.socket?.destroyed) {
      // Si el cliente ya cortó la conexión, nadie recibe este error: la petición queda
      // registrada como abortada y no como un rechazo que no ocurrió
      logger.warning(`${origen}: ${message}`);
    }

    const body = { status: RESPONSE_STATUS.ERROR, error: code, message };

    if (exposeDetails) {
      const details = esAppError ? (error.details ?? error.cause?.message) : error?.message;
      if (details !== undefined) body.details = details;
    }

    for (const cabecera of STATIC_FILE_HEADERS) res.removeHeader(cabecera);
    // El tipo se fija de forma explícita: `json()` respeta un Content-Type puesto antes
    res.status(statusCode).type('json').json(body);
  };
}
