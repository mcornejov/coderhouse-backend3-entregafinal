import { config } from '../config/env.config.js';
import { createLogger } from '../config/logger.config.js';

/**
 * Logger de la aplicación, configurado según el entorno y el nivel de LOG_LEVEL. Todo el proyecto importa esta instancia.
 * Uso: `logger.info('mensaje')`, `logger.warning('mensaje')`, `logger.error({ message, stack })`.
 * Niveles disponibles: debug, http, info, warning, error y fatal.
 */
export const logger = createLogger({ environment: config.nodeEnv, level: config.logLevel });
