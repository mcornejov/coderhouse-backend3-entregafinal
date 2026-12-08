// Entorno de pruebas. Mocha carga este archivo antes que cualquier test (.mocharc.json), así que
// las variables quedan definidas antes de que algún test importe la configuración de la app.
//
// La suite usa sus propias variables y nunca las de desarrollo: como las fija aquí, el archivo
// .env del proyecto no las reemplaza (dotenv no pisa lo que ya está definido).
//   NODE_ENV     test
//   PORT         8081 (los tests no lo abren: importan la app o piden un puerto libre al sistema)
//   MONGODB_URI  por defecto, un MongoDB en memoria que se crea y se descarta en cada ejecución;
//                si se define MONGODB_URI_TEST (en el entorno o en .env.test), esa base
//   UPLOADS_DIR  una carpeta temporal para los archivos subidos, que se elimina al terminar
//   JWT_SECRET   un valor de prueba
//   LOG_LEVEL    vacía: se usa el nivel propio del entorno de pruebas (fatal)
//   CLIENT_URL   http://localhost:5173
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { assertTestDatabase, isTestDatabaseName } from './helpers/environment.js';

const TEST_ENV_FILE = fileURLToPath(new URL('../.env.test', import.meta.url));

dotenv.config({ path: TEST_ENV_FILE, quiet: true });

// Con estas variables dotenv deja que el archivo .env reemplace lo que ya está definido, y la
// aplicación cargaría la configuración de desarrollo en vez de la de pruebas
delete process.env.DOTENV_CONFIG_OVERRIDE;
delete process.env.DOTENV_OVERRIDE;

const START_ATTEMPTS = 3;

/**
 * Levanta el MongoDB en memoria. La librería elige un puerto libre y recién después lo abre: si
 * en ese instante otro proceso lo toma, el arranque falla, y basta con intentarlo de nuevo.
 */
async function startMemoryServer() {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  for (let intento = 1; ; intento += 1) {
    try {
      return await MongoMemoryServer.create();
    } catch (error) {
      if (intento === START_ATTEMPTS || !/already in use/i.test(String(error?.message))) throw error;
    }
  }
}

const externalUri = process.env.MONGODB_URI_TEST?.trim();
let mongod = null;
let mongoUri;

if (externalUri) {
  mongoUri = assertTestDatabase(externalUri);
} else {
  mongod = await startMemoryServer();
  mongoUri = mongod.getUri('shipnow_test');
}

process.env.NODE_ENV = 'test';
process.env.PORT = '8081';
process.env.MONGODB_URI = mongoUri;

process.env.JWT_SECRET = 'test_secret';
// Vacía cuenta como no definida, y evita que se cargue la del archivo .env de desarrollo
process.env.LOG_LEVEL = '';
process.env.CLIENT_URL = 'http://localhost:5173';

// Los archivos que suben los tests nunca llegan a la carpeta uploads/ del proyecto
const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipnow-uploads-'));
process.env.UPLOADS_DIR = uploadsDir;

// Pasa a true cuando se comprobó que la conexión abierta es la de la base de pruebas
let testDatabaseConfirmed = false;

export const mochaHooks = {
  async beforeAll() {
    const { default: mongoose } = await import('mongoose');
    const { config, connectDB, disconnectDB } = await import('../src/config/index.js');

    // Segunda barrera: si algo reemplazó las variables que fijó este archivo, no se conecta
    if (config.nodeEnv !== 'test' || config.mongoUri !== mongoUri) {
      throw new Error(
        'La aplicación no cargó la configuración del entorno de pruebas (NODE_ENV o MONGODB_URI ' +
          'fueron reemplazadas). La suite no se ejecuta para no tocar otra base de datos.',
      );
    }

    try {
      await connectDB();
    } catch (error) {
      const origen = externalUri ? ' indicada en MONGODB_URI_TEST' : '';
      throw new Error(`No fue posible conectar a la base de pruebas${origen}: ${error.message}`, {
        cause: error,
      });
    }

    // Tercera barrera: el nombre que resolvió el driver, que es el de la base que se va a vaciar
    if (!isTestDatabaseName(mongoose.connection.name)) {
      const nombre = mongoose.connection.name;
      await disconnectDB();
      throw new Error(`La base "${nombre}" no es de pruebas. La suite no se ejecuta.`);
    }
    testDatabaseConfirmed = true;
  },

  async afterAll() {
    const { default: mongoose } = await import('mongoose');
    const { disconnectDB } = await import('../src/config/index.js');
    const conectada = mongoose.connection.readyState === mongoose.ConnectionStates.connected;

    try {
      // Nada de lo que generó la suite queda guardado, tampoco en una base propia
      if (testDatabaseConfirmed && conectada) await mongoose.connection.dropDatabase();
    } finally {
      try {
        await disconnectDB();
      } finally {
        await mongod?.stop();
        fs.rmSync(uploadsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  },
};
