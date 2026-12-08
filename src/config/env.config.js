import dotenv from 'dotenv';
import {
  DEFAULT_CLIENT_URL,
  DEFAULT_LOG_LEVEL,
  DEFAULT_UPLOADS_DIR,
  ENVIRONMENTS,
  LOG_LEVEL,
} from '../constants/index.js';

// Único archivo del proyecto que lee process.env. El resto importa el objeto `config`.

// Carga el archivo .env si existe. Las variables ya definidas en el entorno tienen prioridad,
// así que en un contenedor o en un servidor no hace falta el archivo.
dotenv.config({ quiet: true });

const PORT_MIN = 1;
const PORT_MAX = 65535;
const MONGODB_URI_PATTERN = /^mongodb(\+srv)?:\/\/\S+$/;
const WEB_PROTOCOLS = Object.freeze(['http:', 'https:']);
// Protocolo, host (nombre, IPv4 o IPv6 entre corchetes), puerto opcional y, si trae, una ruta
const WEB_ADDRESS_PATTERN = /^https?:\/\/([a-z0-9.-]{1,253}|\[[0-9a-f:.]{2,45}\])(:\d{1,5})?(\/\S*)?$/i;

/**
 * @param {string} texto una dirección como `https://app.shipnow.cl`
 * @returns {string|null} su origen (protocolo, host y puerto), o null si no es una dirección web
 */
function toOrigin(texto) {
  // Se exige la forma completa: `new URL` aceptaría también "http:host" o un host con ";" o "*"
  if (!WEB_ADDRESS_PATTERN.test(texto) || !URL.canParse(texto)) return null;
  const url = new URL(texto);
  return WEB_PROTOCOLS.includes(url.protocol) ? url.origin : null;
}

/** Error de configuración: la aplicación no puede iniciar con el entorno recibido. */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Valida las variables de entorno y devuelve la configuración de la aplicación.
 * Recibe el entorno por parámetro para poder probarla sin tocar el proceso real.
 *
 * Reúne todos los problemas antes de fallar: quien configura el proyecto ve en un solo
 * mensaje todo lo que tiene que corregir. Los mensajes nunca repiten el valor recibido: puede
 * ser un secreto.
 *
 * Obligatorias, sin valor por defecto: PORT, MONGODB_URI, NODE_ENV y JWT_SECRET.
 * Opcionales: LOG_LEVEL (por defecto, el nivel del entorno), CLIENT_URL y UPLOADS_DIR.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {Readonly<{ port: number, mongoUri: string, nodeEnv: string, jwtSecret: string,
 *   logLevel: string, corsOrigins: readonly string[], uploadsDir: string }>}
 * @throws {ConfigError} si falta alguna variable obligatoria o alguna tiene un valor inválido
 */
export function loadConfig(env) {
  const problemas = [];
  const leer = (nombre) => (typeof env[nombre] === 'string' ? env[nombre].trim() : '');

  const port = leer('PORT');
  const mongoUri = leer('MONGODB_URI');
  const nodeEnv = leer('NODE_ENV');
  const jwtSecret = leer('JWT_SECRET');
  const logLevel = leer('LOG_LEVEL');
  // Orígenes (separados por comas) que pueden llamar a la API desde un navegador
  const clientUrls = (leer('CLIENT_URL') || DEFAULT_CLIENT_URL).split(',').map((url) => url.trim());
  // Carpeta donde se guardan los archivos subidos
  const uploadsDir = leer('UPLOADS_DIR') || DEFAULT_UPLOADS_DIR;

  if (!port) {
    problemas.push('Falta PORT: puerto donde escucha el servidor (por ejemplo, 8080).');
  } else if (!/^\d+$/.test(port) || Number(port) < PORT_MIN || Number(port) > PORT_MAX) {
    problemas.push(`PORT debe ser un número entero entre ${PORT_MIN} y ${PORT_MAX}.`);
  }

  if (!mongoUri) {
    problemas.push('Falta MONGODB_URI: cadena de conexión a MongoDB.');
  } else if (!MONGODB_URI_PATTERN.test(mongoUri)) {
    problemas.push('MONGODB_URI debe comenzar con mongodb:// o mongodb+srv://.');
  }

  const entornos = Object.values(ENVIRONMENTS);
  if (!nodeEnv) {
    problemas.push(`Falta NODE_ENV: entorno de ejecución (${entornos.join(', ')}).`);
  } else if (!entornos.includes(nodeEnv)) {
    problemas.push(`NODE_ENV debe ser uno de: ${entornos.join(', ')}.`);
  }

  if (!jwtSecret) {
    problemas.push('Falta JWT_SECRET: secreto para firmar tokens (un texto largo y aleatorio).');
  }

  const niveles = Object.values(LOG_LEVEL);
  if (logLevel && !niveles.includes(logLevel)) {
    problemas.push(`LOG_LEVEL debe ser uno de: ${niveles.join(', ')}.`);
  }

  // Un elemento vacío ("a,,b" o una coma suelta) también es un error: dejaría CORS cerrado en silencio
  const corsOrigins = clientUrls.map(toOrigin);
  if (corsOrigins.includes(null)) {
    problemas.push(
      'CLIENT_URL debe ser una dirección http:// o https:// (o varias, separadas por comas).',
    );
  }

  if (problemas.length > 0) {
    throw new ConfigError(
      [
        'Configuración de entorno inválida. La aplicación no puede iniciar:',
        ...problemas.map((problema) => `  - ${problema}`),
        'Revisa el archivo .env (puedes partir de .env.example) o las variables que recibe el contenedor.',
      ].join('\n'),
    );
  }

  return Object.freeze({
    port: Number(port),
    mongoUri,
    nodeEnv,
    jwtSecret,
    logLevel: logLevel || DEFAULT_LOG_LEVEL[nodeEnv],
    corsOrigins: Object.freeze(corsOrigins),
    uploadsDir,
  });
}

// Se evalúa al importar el módulo: si la configuración es inválida, el error se lanza
// antes de que el servidor llegue a escuchar peticiones.
export const config = loadConfig(process.env);
