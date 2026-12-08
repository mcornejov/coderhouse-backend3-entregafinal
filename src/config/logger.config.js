import path from 'node:path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { DEFAULT_LOG_LEVEL, ENVIRONMENTS, LOG_LEVEL, LOG_LEVEL_PRIORITY } from '../constants/index.js';

// Configuración única del logger (Winston): niveles, formato, salidas y comportamiento por
// entorno. El resto del proyecto no la repite: importa la instancia de utils/logger.js.

const { combine, timestamp, printf, colorize } = winston.format;

/** Carpeta de los archivos de log, relativa al directorio desde el que se inicia la aplicación. */
const LOG_DIRECTORY = 'logs';

/** Archivo de errores: uno por día, con un enlace `error.log` que apunta siempre al del día. */
const ERROR_FILE = Object.freeze({
  NAME_PATTERN: 'error-%DATE%.log',
  DATE_PATTERN: 'YYYY-MM-DD',
  CURRENT_NAME: 'error.log',
  // Rotación: se eliminan los archivos de más de 14 días y ninguno supera los 10 MB
  MAX_AGE: '14d',
  MAX_SIZE: '10m',
  // Índice que usa la librería para saber qué archivos existen y cuáles debe eliminar
  AUDIT_NAME: '.error-audit.json',
  // El mismo salto de línea en todos los sistemas operativos
  END_OF_LINE: '\n',
});

const TIMESTAMP_FORMAT = 'YYYY-MM-DD HH:mm:ss';
// Las etiquetas se alinean al ancho de la más larga, "[warning]"
const LEVEL_COLUMN_WIDTH = `[${LOG_LEVEL.WARNING}]`.length;

winston.addColors({
  [LOG_LEVEL.FATAL]: 'bold red',
  [LOG_LEVEL.ERROR]: 'red',
  [LOG_LEVEL.WARNING]: 'yellow',
  [LOG_LEVEL.INFO]: 'green',
  [LOG_LEVEL.HTTP]: 'cyan',
  [LOG_LEVEL.DEBUG]: 'gray',
});

/**
 * Una línea por evento: `2026-08-01 10:12:03 [info]    mensaje`.
 * Si el evento trae una traza (`stack`), se agrega en las líneas siguientes.
 */
const lineFormat = combine(
  timestamp({ format: TIMESTAMP_FORMAT }),
  printf(({ timestamp: fecha, level, message, stack }) => {
    const etiqueta = `[${level}]`.padEnd(LEVEL_COLUMN_WIDTH);
    const traza = stack ? `\n${stack}` : '';
    return `${fecha} ${etiqueta} ${message}${traza}`;
  }),
);

/** Consola: muestra todo lo que el nivel del entorno deja pasar; error y fatal salen por stderr. */
function createConsoleTransport(environment) {
  // Los colores ayudan a leer la terminal en desarrollo. No se usan en producción ni cuando
  // alguna de las dos salidas se redirige a un archivo o a otro programa: ahí ensucian el texto.
  const useColors =
    environment === ENVIRONMENTS.DEVELOPMENT &&
    process.stdout.isTTY === true &&
    process.stderr.isTTY === true;

  return new winston.transports.Console({
    stderrLevels: [LOG_LEVEL.FATAL, LOG_LEVEL.ERROR],
    format: useColors ? colorize({ all: true }) : undefined,
  });
}

/** Archivo: guarda solo error y fatal, en un archivo por día que rota solo. */
function createErrorFileTransport(directory) {
  return new DailyRotateFile({
    level: LOG_LEVEL.ERROR,
    dirname: directory,
    filename: ERROR_FILE.NAME_PATTERN,
    datePattern: ERROR_FILE.DATE_PATTERN,
    maxFiles: ERROR_FILE.MAX_AGE,
    maxSize: ERROR_FILE.MAX_SIZE,
    createSymlink: true,
    symlinkName: ERROR_FILE.CURRENT_NAME,
    auditFile: path.join(directory, ERROR_FILE.AUDIT_NAME),
    eol: ERROR_FILE.END_OF_LINE,
  });
}

/**
 * Agrega al logger el archivo de errores. El registro no debe detener la aplicación: si el
 * archivo no se puede crear o deja de estar disponible (carpeta sin permisos, disco lleno,
 * carpeta borrada), se avisa una vez y se sigue registrando solo en la consola.
 */
function addErrorFile(logger, directory) {
  let errorFile;
  let discarded = false;
  const continueWithoutFile = (error) => {
    if (discarded) return;
    discarded = true;
    if (errorFile) logger.remove(errorFile);
    logger.warning(
      `El archivo de errores no está disponible; se registra solo en la consola: ${error.message}`,
    );
  };

  try {
    errorFile = createErrorFileTransport(directory);
  } catch (error) {
    continueWithoutFile(error);
    return;
  }

  // La librería no reenvía al logger las fallas de escritura de su archivo: sin estos avisos,
  // una carpeta sin permisos terminaría el proceso con un error no controlado.
  errorFile.logStream?.on('error', continueWithoutFile);
  logger.on('error', continueWithoutFile);

  // Al cambiar de archivo la librería puede fallar dentro de la propia escritura: se atrapa
  // aquí para que quien llamó a logger.error() no reciba una excepción.
  const write = errorFile.log.bind(errorFile);
  errorFile.log = (info, callback) => {
    try {
      write(info, callback);
    } catch (error) {
      continueWithoutFile(error);
      callback?.();
    }
  };

  logger.add(errorFile);
}

/**
 * Crea un logger con los niveles de la aplicación.
 *
 * | Entorno     | Nivel mínimo* | Consola           | Archivo de errores |
 * |-------------|---------------|-------------------|--------------------|
 * | development | debug         | sí, con colores** | sí                 |
 * | production  | info          | sí, sin colores   | sí                 |
 * | test        | fatal         | sí, sin colores   | no                 |
 *
 * (*) Salvo que se indique otro con `level` (variable LOG_LEVEL).
 * (**) Solo cuando la salida es una terminal.
 *
 * Para adjuntar la traza de un error se usa la forma de objeto: `logger.error({ message, stack })`.
 *
 * @param {{ environment?: string, level?: string, directory?: string }} [options]
 *   `environment`: valor de NODE_ENV; si falta o no se reconoce, se comporta como producción.
 *   `level`: nivel mínimo que se registra; por defecto, el del entorno.
 *   `directory`: carpeta donde se guarda el archivo de errores; por defecto, `logs/`.
 * @returns {import('winston').Logger}
 */
export function createLogger({ environment, level, directory = LOG_DIRECTORY } = {}) {
  const logger = winston.createLogger({
    levels: LOG_LEVEL_PRIORITY,
    level: level ?? DEFAULT_LOG_LEVEL[environment] ?? LOG_LEVEL.INFO,
    format: lineFormat,
    transports: [createConsoleTransport(environment)],
  });

  // Las pruebas no escriben en disco: la carpeta logs/ del proyecto queda intacta
  if (environment !== ENVIRONMENTS.TEST) addErrorFile(logger, directory);

  return logger;
}
