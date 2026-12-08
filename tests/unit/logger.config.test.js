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

/** Los loggers de prueba no escriben en la consola: no deben ensuciar la salida de la suite. */
function silenciarConsola(logger) {
  for (const transporte of logger.transports) {
    if (transporte instanceof winston.transports.Console) transporte.silent = true;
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
  const archivoDelDia = () => path.join(carpeta, `error-${hoy()}.log`);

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

  describe('archivo de errores', () => {
    it('guarda solo error y fatal, en un archivo con la fecha del día', async () => {
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia()).includes('mensaje fatal'));
      const lineas = leer(archivoDelDia()).trimEnd().split('\n');

      expect(lineas.map(levelOf)).to.deep.equal(['error', 'fatal']);
      for (const linea of lineas) expect(linea).to.match(LOG_LINE);
    });

    it('en producción también se guardan, aunque la consola comience en info', async () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);

      registrarTodos(logger);
      await waitFor(() => leer(archivoDelDia()).includes('mensaje fatal'));

      expect(leer(archivoDelDia()).trimEnd().split('\n').map(levelOf)).to.deep.equal(['error', 'fatal']);
    });

    it('error.log apunta al archivo del día', async function () {
      // Crear enlaces en Windows exige permisos especiales: allí se consulta el archivo con fecha
      if (process.platform === 'win32') this.skip();
      const logger = crear(ENVIRONMENTS.DEVELOPMENT);
      const enlace = path.join(carpeta, 'error.log');

      logger.error('visible desde el enlace');
      await waitFor(() => leer(enlace).includes('visible desde el enlace'));

      expect(fs.readlinkSync(enlace)).to.equal(`error-${hoy()}.log`);
      expect(leer(enlace)).to.include('[error]   visible desde el enlace');
    });

    it('si la carpeta de logs no se puede usar, avisa una vez y sigue registrando en las demás salidas', async () => {
      const ocupado = path.join(carpeta, 'ocupado');
      fs.writeFileSync(ocupado, 'esto es un archivo, no una carpeta');
      const logger = crear(ENVIRONMENTS.PRODUCTION, ocupado);
      const lineas = capturar(logger);
      const avisos = () => lineas.filter((linea) => linea.includes('El archivo de errores no está disponible'));

      logger.error('primer error');
      await waitFor(() => avisos().length > 0);
      logger.error('segundo error');

      expect(lineas.filter((linea) => levelOf(linea) === 'error')).to.have.length(2);
      expect(avisos()).to.have.length(1);
      expect(levelOf(avisos()[0])).to.equal('warning');
    });

    it('si el archivo falla dentro de una escritura, quien registra no recibe una excepción', () => {
      const logger = crear(ENVIRONMENTS.PRODUCTION);
      const lineas = capturar(logger);
      const archivo = logger.transports.find((transporte) => transporte.logStream);
      archivo.logStream.write = () => {
        throw new Error('EACCES: sin permiso para crear el archivo del día');
      };

      expect(() => logger.error('error durante la rotación')).to.not.throw();
      logger.info('la aplicación sigue');

      expect(lineas.some((linea) => linea.includes('El archivo de errores no está disponible'))).to.equal(true);
      expect(lineas.at(-1)).to.match(/ \[info\] {4}la aplicación sigue$/);
    });
  });

  describe('entorno de pruebas', () => {
    it('solo muestra lo fatal y no crea archivos', () => {
      const directorio = path.join(carpeta, 'no-debe-crearse');
      const logger = crear(ENVIRONMENTS.TEST, directorio);
      const lineas = capturar(logger);

      registrarTodos(logger);

      expect(lineas.map(levelOf)).to.deep.equal(['fatal']);
      expect(fs.existsSync(directorio)).to.equal(false);
    });

    it('el logger de la aplicación usa esa configuración durante la suite', () => {
      expect(appLogger.level).to.equal('fatal');
      for (const nivel of LOG_LEVELS) expect(appLogger[nivel], nivel).to.be.a('function');
    });
  });
});
