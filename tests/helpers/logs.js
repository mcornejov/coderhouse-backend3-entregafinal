import { logger } from '../../src/utils/logger.js';
import { LOG_LEVEL } from '../../src/constants/index.js';

/** Niveles de log, del más detallado al más grave. */
export const LOG_LEVELS = Object.freeze(['debug', 'http', 'info', 'warning', 'error', 'fatal']);

/** Forma de una línea de log: `2026-08-01 10:12:03 [info]    mensaje`. */
export const LOG_LINE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[(debug|http|info|warning|error|fatal)\] +\S/;

/** @returns {string|undefined} nivel de una línea de log, o undefined si no tiene esa forma */
export const levelOf = (linea) => linea.match(LOG_LINE)?.[1];

/**
 * Intercepta el logger de la aplicación durante una prueba y guarda cada registro.
 * @returns {{ registros: Array<{ level: string, message: string, meta?: object }>, restore: () => void }}
 */
export function captureLogs() {
  const registros = [];
  const niveles = Object.values(LOG_LEVEL);
  for (const level of niveles) {
    logger[level] = (entrada) => {
      // El logger admite un texto o un objeto `{ message, stack }`
      const { message, ...meta } = typeof entrada === 'string' ? { message: entrada } : entrada;
      registros.push({ level, message, meta });
    };
  }
  // Los métodos originales viven en el prototipo: al borrar los interceptores vuelven a quedar a la vista
  return { registros, restore: () => niveles.forEach((level) => delete logger[level]) };
}
