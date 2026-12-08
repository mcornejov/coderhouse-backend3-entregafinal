import { expect } from 'chai';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import winston from 'winston';
import { createLogger } from '../../src/config/logger.config.js';
import { logger as appLogger } from '../../src/utils/logger.js';
import { ENVIRONMENTS, LOG_LEVEL, LOG_LEVEL_PRIORITY } from '../../src/constants/index.js';
import { levelOf, LOG_LEVELS, LOG_LINE } from '../helpers/logs.js';
import { waitFor } from '../helpers/server.js';

const esConsola = (transporte) => transporte instanceof winston.transports.Console;

/** Los loggers de prueba no escriben en la consola: no deben ensuciar la salida de la suite. */
function silenciarConsola(logger) {
  for (const transporte of logger.transports) {
    if (esConsola(transporte)) transporte.silent = true;
  }
  return logger;
}

/** Agrega una salida en memoria y devuelve el arreglo donde quedan las líneas registradas. */
function capturar(logger) {
  const lineas = [];
  const destino = new Writable({
    write(chunk, _encoding, callback) {
      lineas.push(String(chunk).trimEnd());
      callback();
    },
  });
  logger.add(new winston.transports.Stream({ stream: destino }));
  return lineas;
}

const registrarTodos = (logger) => LOG_LEVELS.forEach((nivel) => logger[nivel](`mensaje ${nivel}`));
const leer = (ruta) => (fs.existsSync(ruta) ? fs.readFileSync(ruta, 'utf8') : '');

describe('Logger (Winston)', () => {
  let carpeta;
  const creados = [];

  /** Crea un logger que guarda sus archivos en la carpeta temporal de la prueba. */
  function crear(environment, directory = carpeta, level = undefined) {
    const logger = silenciarConsola(createLogger({ environment, directory, level }));
    creados.push(logger);
    return logger;
  }

  const hoy = () => {
    const fecha = new Date();
    const dos = (numero) => String(numero).padStart(2, '0');
    return `${fecha.getFullYear()}-${dos(fecha.getMonth() + 1)}-${dos(fecha.getDate())}`;
  };
  const archivoDelDia = (nombre = 'error') => path.join(carpeta, `${nombre}-${hoy()}.log`);

  beforeEach(() => {
    carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'shipnow-logs-'));
  });

  afterEach(async () => {
    creados.splice(0).forEach((logger) => logger.close());
    // El archivo de log se abre y se cierra de forma asíncrona: se le da un momento antes de
    // borrar la carpeta, y el borrado reintenta si justo en ese instante aparece un archivo
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  describe('niveles', () => {
    it('define los seis niveles del proyecto, del más grave al más detallado', () => {
      const ordenados = Object.entries(LOG_LEVEL_PRIORITY)
        .sort(([, a], [, b]) => a - b)
        .map(([nivel]) => nivel);

      expect(ordenados).to.deep.equal(['fatal', 'error', 'warning', 'info', 'http', 'debug']);
      expect(Object.values(LOG_LEVEL)).to.have.members(LOG_LEVELS);
      expect(Object.isFrozen(LOG_LEVEL) && Object.isFrozen(LOG_LEVEL_PRIORITY)).to.equal(true);
    });

    it('expone un método por nivel', () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      for (const nivel of LOG_LEVELS) expect(logger[nivel], nivel).to.be.a('function');
    });

    it('en desarrollo registra todos los niveles, desde debug', () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      const lineas = capturar(logger);

      registrarTodos(logger);

      expect(lineas.map(levelOf)).to.deep.equal(LOG_LEVELS);
    });

    it('en producción registra desde info: no muestra debug ni http, y nunca calla error ni fatal', () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);
      const lineas = capturar(logger);

      registrarTodos(logger);

      expect(lineas.map(levelOf)).to.deep.equal(['info', 'warning', 'error', 'fatal']);
    });

    it('un nivel indicado (LOG_LEVEL) reemplaza al del entorno', () => {
      const detallado = crear(ENVIRONMENTS.PRODUCTION, carpeta, LOG_LEVEL.DEBUG);
      const reducido = crear(ENVIRONMENTS.DEVELOPMENT, carpeta, LOG_LEVEL.ERROR);
      const todo = capturar(detallado);
      const errores = capturar(reducido);

      registrarTodos(detallado);
      registrarTodos(reducido);

      expect(todo.map(levelOf)).to.deep.equal(LOG_LEVELS);
      expect(errores.map(levelOf)).to.deep.equal(['error', 'fatal']);
    });

    it('con un entorno desconocido se comporta como producción', () => {
      for (const environment of [undefined, 'staging']) {
        const logger = crear(environment);
        const lineas = capturar(logger);

        registrarTodos(logger);

        expect(lineas.map(levelOf), String(environment)).to.deep.equal(['info', 'warning', 'error', 'fatal']);
      }
    });
  });

  describe('formato', () => {
    it('cada línea lleva fecha y hora, nivel entre corchetes alineado y mensaje', () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      const lineas = capturar(logger);

      logger.info('Servidor ShipNow escuchando en el puerto 8080');
      logger.warning('Pedido sin repartidor asignado');
      logger.error('Falló la creación del pedido');

      expect(lineas[0]).to.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[info\] {4}Servidor ShipNow escuchando en el puerto 8080$/);
      expect(lineas[1]).to.match(/ \[warning\] Pedido sin repartidor asignado$/);
      expect(lineas[2]).to.match(/ \[error\] {3}Falló la creación del pedido$/);
    });

    it('agrega la traza de un error en las líneas siguientes', () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      const lineas = capturar(logger);

      logger.error({ message: 'Falla inesperada', stack: 'Error: boom\n    at prueba.js:1:1' });

      expect(lineas[0].split('\n')).to.have.length(3);
      expect(lineas[0]).to.match(/ \[error\] {3}Falla inesperada\nError: boom\n {4}at prueba\.js:1:1$/);
    });

    it('conserva la traza aunque el mensaje traiga un "%" (por ejemplo, una URL codificada)', () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      const lineas = capturar(logger);

      logger.error({
        message: '500 DATABASE_ERROR en GET /api/orders?nombre=%c3%b1and%c3%ba&n=%d1: sin conexión',
        stack: 'Error: sin conexión\n    at prueba.js:1:1',
      });

      expect(lineas[0]).to.include('/api/orders?nombre=%c3%b1and%c3%ba&n=%d1: sin conexión\nError: sin conexión');
    });
  });

  describe('consola', () => {
    it('solo existe en desarrollo', () => {
      expect(crear(ENVIRONMENTS.DEVELOPMENT).transports.filter(esConsola)).to.have.length(1);
      for (const environment of [ENVIRONMENTS.PRODUCTION, ENVIRONMENTS.TEST, undefined, 'staging']) {
        expect(crear(environment).transports.filter(esConsola), String(environment)).to.be.empty;
      }
    });

    it('LOG_LEVEL cambia cuánto se registra, no dónde: en producción sigue sin consola', () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION, carpeta, LOG_LEVEL.DEBUG);
      expect(logger.transports.filter(esConsola)).to.be.empty;
    });
  });

  describe('archivos de log', () => {
    it('combined.log guarda toda la actividad que el nivel deja pasar', async () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia('combined')).includes('mensaje fatal'));
      const lineas = leer(archivoDelDia('combined')).trimEnd().split('\n');

      expect(lineas.map(levelOf)).to.deep.equal(LOG_LEVELS);
      for (const linea of lineas) expect(linea).to.match(LOG_LINE);
    });

    it('en producción combined.log comienza en info', async () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia('combined')).includes('mensaje fatal'));

      expect(leer(archivoDelDia('combined')).trimEnd().split('\n').map(levelOf)).to.deep.equal([
        'info',
        'warning',
        'error',
        'fatal',
      ]);
    });

    it('error.log guarda solo error y fatal, en un archivo con la fecha del día', async () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia()).includes('mensaje fatal'));
      const lineas = leer(archivoDelDia()).trimEnd().split('\n');

      expect(lineas.map(levelOf)).to.deep.equal(['error', 'fatal']);
      for (const linea of lineas) expect(linea).to.match(LOG_LINE);
    });

    it('en producción error.log también recibe error y fatal', async () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia()).includes('mensaje fatal'));

      expect(leer(archivoDelDia()).trimEnd().split('\n').map(levelOf)).to.deep.equal(['error', 'fatal']);
    });

    it('la traza de un error queda en los dos archivos', async () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);

      logger.error({ message: 'Falla inesperada', stack: 'Error: boom\n    at prueba.js:1:1' });
      await waitFor(() => leer(archivoDelDia()).includes('prueba.js') && leer(archivoDelDia('combined')).includes('prueba.js'));

      for (const nombre of ['combined', 'error']) {
        expect(leer(archivoDelDia(nombre)), nombre).to.match(/ \[error\] {3}Falla inesperada\nError: boom\n {4}at prueba\.js:1:1\n$/);
      }
    });

    it('combined.log y error.log apuntan al archivo del día', async function () {
      // Crear enlaces en Windows exige permisos especiales: allí se consulta el archivo con fecha
      if (process.platform === 'win32') this.skip();
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);

      logger.error('visible desde el enlace');
      for (const nombre of ['combined', 'error']) {
        const enlace = path.join(carpeta, `${nombre}.log`);
        await waitFor(() => leer(enlace).includes('visible desde el enlace'));

        expect(fs.readlinkSync(enlace), nombre).to.equal(`${nombre}-${hoy()}.log`);
        expect(leer(enlace), nombre).to.include('[error]   visible desde el enlace');
      }
    });

    it('si la carpeta de logs no se puede usar, avisa una vez por archivo y sigue registrando en las demás salidas', async () => {
      const ocupado = path.join(carpeta, 'ocupado');
      fs.writeFileSync(ocupado, 'esto es un archivo, no una carpeta');
      const logger = crear(ENVIRONMENTS.PRODUCTION, ocupado);
      const lineas = capturar(logger);
      const avisos = () => lineas.filter((linea) => /El archivo de log \S+ no está disponible/.test(linea));

      logger.error('primer error');
      await waitFor(() => avisos().length === 2);
      logger.error('segundo error');

      expect(avisos().map((linea) => linea.match(/(\S+\.log) no está/)[1])).to.have.members(['combined.log', 'error.log']);
      expect(avisos().map(levelOf)).to.deep.equal(['warning', 'warning']);
      expect(lineas.filter((linea) => levelOf(linea) === 'error')).to.have.length(2);
    });

    it('si no queda ningún archivo, recurre a la consola en cualquier entorno para no quedar mudo', async () => {
      const ocupado = path.join(carpeta, 'ocupado');
      fs.writeFileSync(ocupado, 'esto es un archivo, no una carpeta');
      // Se intercepta la salida estándar mientras dura la prueba: lo que escriba el logger no
      // llega a la terminal de la suite
      const escrito = [];
      const original = process.stdout.write;
      process.stdout.write = (chunk) => {
        escrito.push(String(chunk));
        return true;
      };

      try {
        const logger = createLogger({ environment: ENVIRONMENTS.PRODUCTION, directory: ocupado });
        creados.push(logger);
        expect(logger.transports.filter(esConsola)).to.be.empty;

        logger.info('antes de saber que los archivos fallan');
        await waitFor(() => logger.transports.some(esConsola));
        logger.info('después de perder los archivos');

        expect(logger.transports).to.have.length(1);
        expect(logger.transports.filter(esConsola)).to.have.length(1);
        expect(escrito.join('')).to.match(/ \[warning\] El archivo de log \S+ no está disponible/);
        expect(escrito.join('')).to.match(/ \[info\] {4}después de perder los archivos\n/);
      } finally {
        process.stdout.write = original;
      }
    });

    it('si solo falla combined.log, la consola recibe la actividad que error.log no guarda', async () => {
      // Se interceptan las dos salidas de la consola mientras dura la prueba
      const escrito = [];
      const originales = { stdout: process.stdout.write, stderr: process.stderr.write };
      const interceptar = (chunk) => {
        escrito.push(String(chunk));
        return true;
      };
      process.stdout.write = interceptar;
      process.stderr.write = interceptar;

      try {
        const logger = createLogger({ environment: ENVIRONMENTS.PRODUCTION, directory: carpeta });
        creados.push(logger);
        const general = logger.transports.find((transporte) => transporte.level === undefined);
        general.logStream.write = () => {
          throw new Error('ENOSPC: no queda espacio en el disco');
        };

        logger.info('la escritura que falla');
        logger.info('actividad posterior');
        logger.error('un error posterior');
        await waitFor(() => leer(archivoDelDia()).includes('un error posterior'));

        // Quedan el archivo de errores y la consola: sin ella, info y warning se perderían
        expect(logger.transports).to.have.length(2);
        expect(logger.transports.filter(esConsola)).to.have.length(1);
        expect(escrito.join('')).to.match(/ \[warning\] El archivo de log combined\.log no está disponible/);
        expect(escrito.join('')).to.match(/ \[info\] {4}actividad posterior\n/);
        expect(escrito.join('')).to.match(/ \[error\] {3}un error posterior\n/);
      } finally {
        process.stdout.write = originales.stdout;
        process.stderr.write = originales.stderr;
      }
    });

    it('si un archivo falla dentro de una escritura, quien registra no recibe una excepción y el otro archivo sigue', async () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);
      const lineas = capturar(logger);
      const deErrores = logger.transports.find((transporte) => transporte.level === LOG_LEVEL.ERROR);
      deErrores.logStream.write = () => {
        throw new Error('EACCES: sin permiso para crear el archivo del día');
      };

      expect(() => logger.error('error durante la rotación')).to.not.throw();
      logger.info('la aplicación sigue');
      await waitFor(() => leer(archivoDelDia('combined')).includes('la aplicación sigue'));

      expect(lineas.some((linea) => linea.includes('El archivo de log error.log no está disponible'))).to.equal(true);
      expect(lineas.at(-1)).to.match(/ \[info\] {4}la aplicación sigue$/);
      expect(leer(archivoDelDia('combined'))).to.include('error durante la rotación').and.include('la aplicación sigue');
      expect(logger.transports.filter(esConsola)).to.be.empty;
    });
  });

  describe('entorno de pruebas', () => {
    it('no registra nada: sin consola y sin archivos', () => {
      const directorio = path.join(carpeta, 'no-debe-crearse');
      const logger = crear(ENVIRONMENTS.TEST, directorio);
      const lineas = capturar(logger);

      registrarTodos(logger);

      expect(lineas).to.be.empty;
      expect(logger.silent).to.equal(true);
      expect(fs.existsSync(directorio)).to.equal(false);
    });

    it('el logger de la aplicación usa esa configuración durante la suite', () => {
      expect(appLogger.silent).to.equal(true);
      expect(appLogger.transports).to.be.empty;
      for (const nivel of LOG_LEVELS) expect(appLogger[nivel], nivel).to.be.a('function');
    });
  });
});
