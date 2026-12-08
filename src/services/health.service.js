import { config } from '../config/env.config.js';
import { isDatabaseConnected as isConnected } from '../config/db.config.js';
import { DATABASE_STATE } from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';

/**
 * Estado de la API, para que una persona, un balanceador o Docker comprueben que puede atender
 * peticiones. Informa solo datos generales: nunca variables de entorno, rutas ni credenciales.
 * No conoce Express ni Mongoose.
 */
export class HealthService {
  #environment;
  #isDatabaseConnected;
  #uptime;
  #now;

  /**
   * @param {{ environment: string, isDatabaseConnected: () => boolean, uptime?: () => number,
   *   now?: () => Date }} dependencias
   *   `environment`: entorno de ejecución. `isDatabaseConnected`: consulta el estado de la
   *   conexión, sin hacer una operación en la base. `uptime`: segundos que lleva el proceso en
   *   marcha. `now`: fecha actual.
   */
  constructor({ environment, isDatabaseConnected, uptime = () => process.uptime(), now = () => new Date() }) {
    this.#environment = environment;
    this.#isDatabaseConnected = isDatabaseConnected;
    this.#uptime = uptime;
    this.#now = now;
  }

  /**
   * @returns {{ environment: string, uptime: number, timestamp: string, database: string }}
   *   entorno, segundos en marcha, fecha y hora de la consulta (ISO 8601) y estado de la base
   * @throws {AppError} SERVICE_UNAVAILABLE si no hay conexión con la base de datos
   */
  check() {
    if (!this.#isDatabaseConnected()) throw new AppError(ERRORS.SERVICE_UNAVAILABLE);

    return {
      environment: this.#environment,
      uptime: Math.floor(this.#uptime()),
      timestamp: this.#now().toISOString(),
      database: DATABASE_STATE.CONNECTED,
    };
  }
}

export const healthService = new HealthService({
  environment: config.nodeEnv,
  isDatabaseConnected: isConnected,
});
