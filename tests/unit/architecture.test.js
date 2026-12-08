import { expect } from 'chai';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as constants from '../../src/constants/index.js';
import { ERRORS } from '../../src/errors/index.js';

// Reglas de dependencia entre capas, verificadas sobre el código fuente.
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

function archivosDe(carpeta) {
  return readdirSync(carpeta, { withFileTypes: true }).flatMap((entrada) => {
    const ruta = join(carpeta, entrada.name);
    if (entrada.isDirectory()) return archivosDe(ruta);
    return entrada.name.endsWith('.js') ? [ruta] : [];
  });
}

const archivos = archivosDe(SRC).map((ruta) => ({
  // Siempre con "/" como separador, también en Windows
  nombre: relative(SRC, ruta).split(sep).join('/'),
  contenido: readFileSync(ruta, 'utf8'),
}));
const deCapa = (capa) => archivos.filter((archivo) => archivo.nombre.startsWith(`${capa}/`));
const importaciones = (archivo) =>
  [...archivo.contenido.matchAll(/from\s+'([^']+)'/g)].map((coincidencia) => coincidencia[1]);

describe('Arquitectura por capas', () => {
  it('existen las carpetas de cada capa', () => {
    for (const capa of ['config', 'constants', 'controllers', 'models', 'repositories', 'routes', 'services']) {
      expect(deCapa(capa), capa).to.not.be.empty;
    }
  });

  it('app.js arma y exporta la aplicación sin abrir un puerto: solo server.js escucha', () => {
    const escuchan = archivos.filter((archivo) => /\.listen\(/.test(archivo.contenido));
    const app = archivos.find((archivo) => archivo.nombre === 'app.js');

    expect(escuchan.map((archivo) => archivo.nombre)).to.deep.equal(['server.js']);
    expect(app.contenido).to.match(/^export default app;$/m);
  });

  it('process.env solo se lee en config/env.config.js', () => {
    const conProcessEnv = archivos
      .filter((archivo) => archivo.contenido.includes('process.env'))
      .map((archivo) => archivo.nombre);

    expect(conProcessEnv).to.deep.equal(['config/env.config.js']);
  });

  it('mongoose solo se importa en models y en la conexión a la base', () => {
    const fueraDeLugar = archivos
      .filter((archivo) => importaciones(archivo).includes('mongoose'))
      .map((archivo) => archivo.nombre)
      .filter((nombre) => !nombre.startsWith('models/') && nombre !== 'config/db.config.js');

    expect(fueraDeLugar).to.deep.equal([]);
  });

  it('Winston solo se configura en config/logger.config.js', () => {
    const conWinston = archivos
      .filter((archivo) => importaciones(archivo).some((ruta) => ruta.startsWith('winston')))
      .map((archivo) => archivo.nombre);

    expect(conWinston).to.deep.equal(['config/logger.config.js']);
  });

  it('la configuración de Swagger está separada de las rutas', () => {
    const que = (paquete) =>
      archivos
        .filter((archivo) => importaciones(archivo).includes(paquete))
        .map((archivo) => archivo.nombre);

    // La especificación se arma en un solo módulo y la aplicación solo la monta
    expect(que('swagger-jsdoc')).to.deep.equal(['docs/swagger.config.js']);
    expect(que('swagger-ui-express')).to.deep.equal(['app.js']);
    for (const archivo of [...deCapa('routes'), ...deCapa('controllers'), ...deCapa('services')]) {
      expect(importaciones(archivo).filter((ruta) => ruta.includes('/docs/')), archivo.nombre).to.be.empty;
      expect(archivo.contenido, archivo.nombre).to.not.include('@swagger');
    }
  });

  it('no quedan mensajes sueltos en la consola: todo registro pasa por el logger', () => {
    const conConsola = archivos
      .filter((archivo) => /\bconsole\.\w+\(/.test(archivo.contenido))
      .map((archivo) => archivo.nombre);

    expect(conConsola).to.deep.equal([]);
  });

  it('el logger se usa desde el arranque, la conexión, los middlewares y los services', () => {
    const conLogger = archivos
      .filter((archivo) => importaciones(archivo).some((ruta) => ruta.endsWith('/utils/logger.js')))
      .map((archivo) => archivo.nombre);

    expect(conLogger).to.include.members([
      'config/db.config.js',
      'middlewares/error.middleware.js',
      'middlewares/httpLogger.middleware.js',
      'services/mocks.service.js',
      'services/orders.service.js',
    ]);
    expect(archivos.find((archivo) => archivo.nombre === 'server.js').contenido).to.include('logger.fatal(');
  });

  it('solo los repositories importan modelos', () => {
    const conModelos = archivos
      .filter((archivo) => importaciones(archivo).some((ruta) => ruta.includes('/models/')))
      .map((archivo) => archivo.nombre.split('/')[0]);

    expect([...new Set(conModelos)]).to.deep.equal(['repositories']);
  });

  it('los controllers dependen de services y nunca de repositories ni de modelos', () => {
    // La prueba del logger es una herramienta interna sin lógica de negocio: no tiene service
    const SIN_SERVICE = ['controllers/logger.controller.js'];

    for (const archivo of deCapa('controllers')) {
      const rutas = importaciones(archivo);

      expect(rutas.some((ruta) => ruta.includes('/services/')), archivo.nombre).to.equal(
        !SIN_SERVICE.includes(archivo.nombre),
      );
      expect(rutas.filter((ruta) => /\/(repositories|models)\//.test(ruta)), archivo.nombre).to.be
        .empty;
    }
  });

  it('los services no conocen Express: no usan req ni res ni importan controllers', () => {
    for (const archivo of deCapa('services')) {
      expect(importaciones(archivo), archivo.nombre).to.not.include('express');
      expect(importaciones(archivo).filter((ruta) => ruta.includes('/controllers/'))).to.be.empty;
      expect(archivo.contenido, archivo.nombre).to.not.match(/\b(req|res)\./);
    }
  });

  it('los routers de cada recurso solo conectan rutas con métodos del controller', () => {
    const routers = deCapa('routes').filter((archivo) => archivo.nombre.endsWith('.router.js'));
    expect(routers.map((archivo) => archivo.nombre)).to.include('routes/mocks.router.js');

    // Además del controller, un router puede poner delante el middleware que recibe un archivo
    const permitida = (ruta) =>
      ruta === 'express' || ruta.includes('/controllers/') || ruta.endsWith('/middlewares/upload.middleware.js');

    for (const archivo of routers) {
      expect(importaciones(archivo).every(permitida)).to.equal(true, archivo.nombre);
      expect(archivo.contenido, archivo.nombre).to.not.match(/=>|async|await|function/);
    }
  });

  it('la configuración de Multer está en un solo archivo, separada de los routers', () => {
    const conMulter = archivos
      .filter((archivo) => importaciones(archivo).includes('multer'))
      .map((archivo) => archivo.nombre);
    const configuracion = archivos.find((archivo) => archivo.nombre === 'middlewares/upload.middleware.js');

    expect(conMulter).to.deep.equal(['middlewares/upload.middleware.js']);
    // Destino, nombre, tipos aceptados y tamaño máximo se definen ahí
    for (const pieza of ['diskStorage', 'destination', 'filename', 'fileFilter', 'limits', 'fileSize']) {
      expect(configuracion.contenido, pieza).to.include(pieza);
    }
    // Los routers solo nombran el middleware ya configurado
    for (const archivo of deCapa('routes')) {
      expect(archivo.contenido, archivo.nombre).to.not.match(/\.(single|array|fields|any|none)\(/);
    }
  });

  it('solo el almacenamiento de archivos escribe o borra en el disco', () => {
    const conArchivos = archivos
      .filter((archivo) => importaciones(archivo).some((ruta) => ruta.startsWith('node:fs')))
      .map((archivo) => archivo.nombre);

    expect(conArchivos).to.deep.equal(['utils/fileStorage.js']);
  });

  it('solo el middleware de errores arma respuestas de error', () => {
    const fueraDeLugar = archivos
      .filter((archivo) => archivo.contenido.includes('RESPONSE_STATUS.ERROR'))
      .map((archivo) => archivo.nombre);

    expect(fueraDeLugar).to.deep.equal(['middlewares/error.middleware.js']);
  });

  it('routes, controllers, services y repositories no responden por su cuenta ni atrapan errores para responder', () => {
    const capas = ['routes', 'controllers', 'services', 'repositories'].flatMap(deCapa);

    for (const archivo of capas) {
      expect(archivo.contenido, archivo.nombre).to.not.match(/\.(status|json|send|sendStatus)\(/);
    }
    for (const archivo of [...deCapa('routes'), ...deCapa('controllers')]) {
      expect(archivo.contenido, archivo.nombre).to.not.match(/\bcatch\s*[({]/);
    }
  });

  it('los códigos de error solo se escriben en el diccionario', () => {
    const codigos = Object.keys(ERRORS).map((codigo) => `'${codigo}'`);
    const resto = archivos.filter((archivo) => archivo.nombre !== 'errors/dictionary.js');

    for (const archivo of resto) {
      for (const codigo of codigos) {
        expect(archivo.contenido.includes(codigo), `${archivo.nombre} contiene ${codigo}`).to.equal(false);
      }
    }
  });

  it('todos los errores del diccionario se usan en el código', () => {
    const fuente = archivos
      .filter((archivo) => archivo.nombre !== 'errors/dictionary.js')
      .map((archivo) => archivo.contenido)
      .join('\n');
    const sinUso = Object.keys(ERRORS).filter((codigo) => !fuente.includes(`ERRORS.${codigo}`));

    expect(sinUso).to.deep.equal([]);
  });

  it('los generadores de datos falsos no acceden a la base ni a Express', () => {
    const generadores = deCapa('mocks');
    expect(generadores).to.not.be.empty;

    for (const archivo of generadores) {
      const prohibidas = importaciones(archivo).filter(
        (ruta) => /\/(repositories|models|services|controllers|routes)\//.test(ruta) || ruta === 'express',
      );
      expect(prohibidas, archivo.nombre).to.be.empty;
    }
  });
});

describe('Constantes del dominio', () => {
  it('los diccionarios están congelados', () => {
    const diccionarios = [
      'ENVIRONMENTS',
      'USER_ROLES',
      'PRODUCT_STATUS',
      'ORDER_STATUS',
      'DELIVERY_STATUS',
      'DELIVERY_PRIORITY',
      'PRODUCT_LIMITS',
      'USER_LIMITS',
      'ORDER_LIMITS',
      'LOG_LEVEL',
      'LOG_LEVEL_PRIORITY',
      'ORDER_TRANSITIONS',
      'ORDER_DELETABLE_STATUSES',
      'DELIVERY_STATUS_FOR_ORDER',
      'DELIVERY_FINAL_STATUSES',
      'MOCK_LIMITS',
      'DOCUMENT_TYPES',
      'USER_DOCUMENT_TYPES',
      'UPLOAD_FOLDERS',
      'UPLOAD_FIELDS',
      'UPLOAD_MIME_TYPES',
      'UPLOAD_LIMITS',
      'DEFAULT_LOG_LEVEL',
      'DATABASE_STATE',
      'PAGINATION',
      'SHUTDOWN',
    ];
    for (const nombre of diccionarios) {
      expect(Object.isFrozen(constants[nombre]), nombre).to.equal(true);
    }
  });

  it('definen los roles ADMIN y USER y los estados de producto', () => {
    expect(constants.USER_ROLES).to.include({ ADMIN: 'admin', USER: 'user' });
    expect(constants.PRODUCT_STATUS).to.deep.equal({
      AVAILABLE: 'available',
      OUT_OF_STOCK: 'out_of_stock',
    });
  });

  it('definen los estados de pedido y entrega y las prioridades', () => {
    expect(Object.values(constants.ORDER_STATUS)).to.deep.equal([
      'created',
      'assigned',
      'picked_up',
      'in_transit',
      'delivered',
      'cancelled',
    ]);
    expect(Object.values(constants.DELIVERY_STATUS)).to.include.members(['pending', 'assigned']);
    expect(Object.values(constants.DELIVERY_PRIORITY)).to.deep.equal(['low', 'normal', 'high']);
  });

  it('definen los tipos de documento, la carpeta de cada uno y los límites de una carga', () => {
    expect(constants.DOCUMENT_TYPES).to.deep.equal({
      USER_DOCUMENT: 'user_document',
      DRIVER_LICENSE: 'driver_license',
      DELIVERY_PROOF: 'delivery_proof',
    });
    expect(constants.UPLOAD_FOLDERS).to.deep.equal({
      user_document: 'documents',
      driver_license: 'licenses',
      delivery_proof: 'proofs',
    });
    expect(Object.keys(constants.UPLOAD_MIME_TYPES)).to.deep.equal([
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]);
    expect(constants.UPLOAD_LIMITS.MAX_FILE_SIZE).to.equal(5 * 1024 * 1024);
  });

  it('ningún rol, estado o prioridad se asigna ni se compara con un texto escrito a mano', () => {
    // Busca usos como `role: 'driver'`, `status === 'created'` o `priority = 'high'`
    const literal = /\b(role|status|priority)\s*(?::|={1,3}|!==?)\s*['"`]\w+['"`]/;

    for (const archivo of archivos.filter((a) => a.nombre !== 'constants/index.js')) {
      expect(archivo.contenido, archivo.nombre).to.not.match(literal);
    }
  });

  it('los valores de las constantes no se repiten como texto en services, mocks ni modelos', () => {
    const valores = [
      constants.USER_ROLES,
      constants.PRODUCT_STATUS,
      constants.ORDER_STATUS,
      constants.DELIVERY_STATUS,
      constants.DELIVERY_PRIORITY,
    ].flatMap((diccionario) => Object.values(diccionario));
    const literales = [...new Set(valores)].map((valor) => `'${valor}'`);
    const revisados = [...deCapa('services'), ...deCapa('mocks'), ...deCapa('models')];

    for (const archivo of revisados) {
      for (const literal of literales) {
        expect(archivo.contenido.includes(literal), `${archivo.nombre} contiene ${literal}`).to.equal(
          false,
        );
      }
    }
  });
});
