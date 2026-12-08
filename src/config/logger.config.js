import path from 'node:path';
import winston from 'winston';
import DailyRotateFile from 'winston-daily-rotate-file';
import { DEFAULT_LOG_LEVEL, ENVIRONMENTS, LOG_LEVEL, LOG_LEVEL_PRIORITY } from '../constants/index.js';

// Configuración única del logger (Winston): niveles, formato, salidas y comportamiento por
// entorno. El resto del proyecto no la repite: importa la instancia de utils/logger.js.

const { combine, timestamp, printf, colorize } = winston.format;

/** Carpeta de los archivos de log, relativa al directorio desde el que se inicia la aplicación. */
const LOG_DIRECTORY = 'logs';

/**
 * Archivos de log. Cada uno rota por día (`combined-2026-08-01.log`) y tiene un enlace con nombre
 * fijo (`combined.log`, `error.log`) que apunta siempre al archivo del día.
 */
const LOG_FILES = Object.freeze({
  // Actividad general: todo lo que el nivel del entorno deja pasar, errores incluidos
  COMBINED: Object.freeze({
    NAME_PATTERN: 'combined-%DATE%.log',
    CURRENT_NAME: 'combined.log',
    // Índice que usa la librería para saber qué archivos existen y cuáles debe eliminar
    AUDIT_NAME: '.combined-audit.json',
  }),
  // Solo error y fatal: lo que hay que revisar primero cuando algo falla
  ERROR: Object.freeze({
    NAME_PATTERN: 'error-%DATE%.log',
    CURRENT_NAME: 'error.log',
    AUDIT_NAME: '.error-audit.json',
    LEVEL: LOG_LEVEL.ERROR,
  }),
});

const FILE_ROTATION = Object.freeze({
  DATE_PATTERN: 'YYYY-MM-DD',
  // Se eliminan los archivos de más de 14 días y ninguno supera los 10 MB
  MAX_AGE: '14d',
  MAX_SIZE: '10m',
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

/**
 * Consola: muestra todo lo que el nivel deja pasar; error y fatal salen por stderr.
 * @param {{ colors: boolean }} options los colores ayudan a leer la terminal, pero ensucian el
 *   texto cuando alguna de las dos salidas se redirige a un archivo o a otro programa
 */
function createConsoleTransport({ colors }) {
  const useColors = colors && process.stdout.isTTY === true && process.stderr.isTTY === true;

  return new winston.transports.Console({
    stderrLevels: [LOG_LEVEL.FATAL, LOG_LEVEL.ERROR],
    format: useColors ? colorize({ all: true }) : undefined,
  });
}

/** Archivo que rota por día. Sin `LEVEL` propio, guarda todo lo que el logger deja pasar. */
function createFileTransport(directory, file) {
  return new DailyRotateFile({
    level: file.LEVEL,
    dirname: directory,
    filename: file.NAME_PATTERN,
    datePattern: FILE_ROTATION.DATE_PATTERN,
    maxFiles: FILE_ROTATION.MAX_AGE,
    maxSize: FILE_ROTATION.MAX_SIZE,
    createSymlink: true,
    symlinkName: file.CURRENT_NAME,
    auditFile: path.join(directory, file.AUDIT_NAME),
    eol: FILE_ROTATION.END_OF_LINE,
  });
}

/** Una salida sin nivel propio recibe todo lo que el logger deja pasar. */
const receivesEveryLevel = (transport) => transport.level === undefined;

/**
 * Agrega al logger uno de los archivos de log. El registro no debe detener la aplicación: si el
 * archivo no se puede crear o deja de estar disponible (carpeta sin permisos, disco lleno,
 * carpeta borrada), se avisa una vez y se sigue registrando en las demás salidas. Si entre ellas
 * no queda ninguna que reciba todos los niveles (el archivo de errores solo guarda error y
 * fatal), el logger recurre a la consola en cualquier entorno: es preferible a perder actividad.
 */
function addFile(logger, directory, file) {
  let transport;
  let discarded = false;
  const continueWithoutFile = (error) => {
    if (discarded) return;
    discarded = true;
    if (transport) logger.remove(transport);
    if (!logger.transports.some(receivesEveryLevel)) {
      logger.add(createConsoleTransport({ colors: false }));
    }
    logger.warning(
      `El archivo de log ${file.CURRENT_NAME} no está disponible; el registro sigue en las demás salidas: ${error.message}`,
    );
  };

  try {
    transport = createFileTransport(directory, file);
  } catch (error) {
    continueWithoutFile(error);
    return;
  }

  // La librería no reenvía al logger las fallas de escritura de su archivo: sin estos avisos,
  // una carpeta sin permisos terminaría el proceso con un error no controlado.
  transport.logStream?.on('error', continueWithoutFile);
  logger.on('error', (error, origen) => {
    if (origen === transport) continueWithoutFile(error);
  });

  // Al cambiar de archivo la librería puede fallar dentro de la propia escritura: se atrapa
  // aquí para que quien llamó a logger.error() no reciba una excepción.
  const write = transport.log.bind(transport);
  transport.log = (info, callback) => {
    try {
      write(info, callback);
    } catch (error) {
      continueWithoutFile(error);
      callback?.();
    }
  };

  logger.add(transport);
}

/**
 * Crea un logger con los niveles de la aplicación.
 *
 * | Entorno     | Nivel mínimo* | Consola        | combined.log | error.log       |
 * |-------------|---------------|----------------|--------------|-----------------|
 * | development | debug         | sí, con color**| sí           | sí (error/fatal)|
 * | production  | info          | no             | sí           | sí (error/fatal)|
 * | test        | no registra   | no             | no           | no              |
 *
 * (*) Salvo que se indique otro con `level` (variable LOG_LEVEL).
 * (**) Solo cuando la salida es una terminal.
 *
 * La consola es una herramienta del desarrollo: en producción la actividad queda en los archivos.
 * Para adjuntar la traza de un error se usa la forma de objeto: `logger.error({ message, stack })`.
 *
 * @param {{ environment?: string, level?: string, directory?: string }} [options]
 *   `environment`: valor de NODE_ENV; si falta o no se reconoce, se comporta como producción.
 *   `level`: nivel mínimo que se registra; por defecto, el del entorno.
 *   `directory`: carpeta donde se guardan los archivos; por defecto, `logs/`.
 * @returns {import('winston').Logger}
 */
export function createLogger({ environment, level, directory = LOG_DIRECTORY } = {}) {
  const isDevelopment = environment === ENVIRONMENTS.DEVELOPMENT;
  const isTest = environment === ENVIRONMENTS.TEST;

  const logger = winston.createLogger({
    levels: LOG_LEVEL_PRIORITY,
    level: level ?? DEFAULT_LOG_LEVEL[environment] ?? LOG_LEVEL.INFO,
    format: lineFormat,
    // Las pruebas no registran nada: ni ensucian la salida de la suite ni escriben en logs/
    silent: isTest,
    // Consola solo en desarrollo
    transports: isDevelopment ? [createConsoleTransport({ colors: true })] : [],
  });

  if (!isTest) {
    addFile(logger, directory, LOG_FILES.COMBINED);
    addFile(logger, directory, LOG_FILES.ERROR);
  }

  return logger;
}
