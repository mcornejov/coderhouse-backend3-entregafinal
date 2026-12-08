import { logger as appLogger } from '../utils/logger.js';
import { sendMessage } from '../utils/responses.js';
import { LOG_LEVEL } from '../constants/index.js';

// Del más detallado al más grave, el orden en que conviene leerlos
const LEVELS = Object.freeze([
  LOG_LEVEL.DEBUG,
  LOG_LEVEL.HTTP,
  LOG_LEVEL.INFO,
  LOG_LEVEL.WARNING,
  LOG_LEVEL.ERROR,
  LOG_LEVEL.FATAL,
]);

/**
 * Herramienta interna para validar la configuración del logger: no es una funcionalidad del
 * negocio y por eso no tiene service ni repository. Emite un mensaje por cada nivel: se ven en
 * la consola (solo en desarrollo) y en logs/combined.log; a logs/error.log llegan solo error y fatal.
 */
export class LoggerController {
  #logger;

  /** @param {object} logger logger con un método por nivel */
  constructor(logger) {
    this.#logger = logger;
  }

  test = (req, res) => {
    for (const level of LEVELS) {
      this.#logger[level](`Prueba del logger: mensaje de nivel ${level}`);
    }
    sendMessage(res, 'Logs generados correctamente');
  };
}

export const loggerController = new LoggerController(appLogger);
