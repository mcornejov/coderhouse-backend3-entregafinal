import mongoose from 'mongoose';
import { config } from './env.config.js';
import { logger } from '../utils/logger.js';

const SERVER_SELECTION_TIMEOUT_MS = 5000;

let eventsRegistered = false;
// disconnectDB() también dispara el evento `disconnected`: ese cierre es deliberado, no una falla
let closing = false;

/** Deja en el registro los cambios de estado de la conexión mientras la aplicación está en marcha. */
function registerConnectionEvents() {
  if (eventsRegistered) return;
  eventsRegistered = true;

  mongoose.connection.on('disconnected', () => {
    // Sin base de datos la API no puede atender peticiones: es un error, no una advertencia
    if (!closing) logger.error('Conexión a MongoDB perdida');
  });
  mongoose.connection.on('reconnected', () => logger.info('Conexión a MongoDB restablecida'));
}

/**
 * Abre la conexión a MongoDB con la URI validada en la configuración.
 * La URI nunca se escribe en el registro: puede contener credenciales.
 * @returns {Promise<void>}
 */
export async function connectDB() {
  logger.debug('Conectando a MongoDB...');
  await mongoose.connect(config.mongoUri, {
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
  });
  logger.info('Conexión a MongoDB establecida');
  registerConnectionEvents();
}

/**
 * @returns {boolean} true si la conexión a MongoDB está abierta en este momento
 */
export function isDatabaseConnected() {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}

/**
 * Cierra la conexión a MongoDB.
 * @returns {Promise<void>}
 */
export async function disconnectDB() {
  closing = true;
  try {
    await mongoose.disconnect();
  } finally {
    closing = false;
  }
}
