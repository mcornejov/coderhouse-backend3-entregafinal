import { expect } from 'chai';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import UserModel from '../src/models/user.model.js';
import DeliveryModel from '../src/models/delivery.model.js';
import { ordersRepository } from '../src/repositories/orders.repository.js';
import { ORDER_STATUS, USER_ROLES } from '../src/constants/index.js';
import { advanceOrder, assignDriver, createOrder, createUser, expectError } from './helpers/api.js';
import { UNKNOWN_ID, validOrder, validUser } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';
import { captureLogs, levelOf, LOG_LEVELS, LOG_LINE } from './helpers/logs.js';
import { startServer, waitFor } from './helpers/server.js';

describe('Logger: /loggerTest y registro de eventos de la API', () => {
  let logs;

  before(() => Promise.all([UserModel.init(), DeliveryModel.init()]));
  beforeEach(async () => {
    await clearDatabase();
    logs = captureLogs();
  });
  afterEach(() => logs.restore());

  const de = (level) => logs.registros.filter((registro) => registro.level === level);
  const mensajes = (level) => de(level).map((registro) => registro.message);
  /** El registro de la petición se escribe cuando la respuesta termina de enviarse. */
  const esperarHttp = (texto) => waitFor(() => mensajes('http').some((mensaje) => mensaje.includes(texto)));

  describe('GET /loggerTest', () => {
    it('responde 200 y genera un mensaje por cada nivel', async () => {
      const response = await request(app).get('/loggerTest');
      const deLaPrueba = logs.registros.filter(({ message }) => message.startsWith('Prueba del logger'));

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal({ status: 'success', message: 'Logs generados correctamente' });
      expect(deLaPrueba.map((registro) => registro.level)).to.deep.equal(LOG_LEVELS);
      for (const { level, message } of deLaPrueba) expect(message).to.include(`nivel ${level}`);
    });

    it('solo admite GET: con otro método responde 404 ROUTE_NOT_FOUND y no genera mensajes de prueba', async () => {
      for (const method of ['post', 'put', 'delete']) {
        expectError(await request(app)[method]('/loggerTest'), 404, 'ROUTE_NOT_FOUND');
      }
      expectError(await request(app).get('/loggerTest/otra'), 404, 'ROUTE_NOT_FOUND');

      expect(logs.registros.filter(({ message }) => message.startsWith('Prueba del logger'))).to.be.empty;
    });
  });

  describe('peticiones HTTP', () => {
    it('cada petición queda con nivel http: método, ruta, status y duración', async () => {
      await request(app).get('/api/products?status=all');
      await request(app).get('/api/noexiste');

      expect(await esperarHttp('GET /api/noexiste 404')).to.equal(true);
      expect(mensajes('http')).to.satisfy((lista) =>
        lista.some((mensaje) => /^GET \/api\/products\?status=all 200 \d+ ms$/.test(mensaje)),
      );
    });

    it('nunca registra el cuerpo de la petición: ni la contraseña ni el email', async () => {
      const usuario = validUser();
      const creado = await request(app).post('/api/users').send(usuario);
      // Tampoco cuando la petición termina en error: email repetido y JSON mal formado
      const repetido = await request(app).post('/api/users').send(usuario);
      const jsonRoto = await request(app)
        .post('/api/users')
        .set('Content-Type', 'application/json')
        .send(`{"email":"${usuario.email}","password":"${usuario.password}"`);
      expect(await esperarHttp('POST /api/users 400')).to.equal(true);

      const todo = JSON.stringify(logs.registros);
      expect([creado.status, repetido.status, jsonRoto.status]).to.deep.equal([201, 409, 400]);
      expect(todo).to.not.include(usuario.password);
      expect(todo).to.not.include(usuario.email);
      expect(mensajes('info')).to.deep.equal([`Usuario registrado: ${creado.body.payload._id} (rol user)`]);
    });

    it('una petición que el cliente abandona también queda registrada, como abortada', async () => {
      // Se usa un servidor real: supertest no permite cortar la conexión a mitad de la petición
      const servidor = app.listen(0);
      await new Promise((resolve) => servidor.once('listening', resolve));
      const cuerpo = JSON.stringify(validUser({ email: 'abortada@test.com' }));

      try {
        // Registrar un usuario tarda varios milisegundos (hash de la contraseña): se corta antes
        const peticion = http.request({
          port: servidor.address().port,
          method: 'POST',
          path: '/api/users?caso=abortada',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(cuerpo) },
        });
        peticion.on('error', () => {});
        peticion.end(cuerpo);
        await waitFor(() => peticion.socket?.bytesWritten > 0);
        peticion.destroy();

        expect(await esperarHttp('POST /api/users?caso=abortada abortada')).to.equal(true);
      } finally {
        await new Promise((resolve) => servidor.close(resolve));
        // Aunque el cliente se haya ido, el servidor termina de registrar al usuario: se espera a
        // que lo haga para que esa escritura no caiga en medio de la prueba siguiente
        await waitFor(() => mensajes('info').some((mensaje) => mensaje.startsWith('Usuario registrado')));
      }
    });
  });

  describe('errores', () => {
    it('una carga que el cliente abandona queda como abortada, sin el aviso de un 400 que nadie recibió', async () => {
      const usuario = await createUser();
      const servidor = app.listen(0);
      await new Promise((resolve) => servidor.once('listening', resolve));
      const ruta = `/api/users/${usuario._id}/documents`;
      const inicio =
        '--limite\r\nContent-Disposition: form-data; name="document"; filename="a.pdf"\r\n' +
        'Content-Type: application/pdf\r\n\r\n';

      try {
        const peticion = http.request({
          port: servidor.address().port,
          method: 'POST',
          path: ruta,
          headers: { 'Content-Type': 'multipart/form-data; boundary=limite', 'Content-Length': 1024 * 1024 },
        });
        peticion.on('error', () => {});
        // Llega el comienzo del archivo, pero nunca el resto
        peticion.write(inicio + 'x'.repeat(64 * 1024));
        await waitFor(() => peticion.socket?.bytesWritten > 0);
        peticion.destroy();

        expect(await esperarHttp(`POST ${ruta} abortada`)).to.equal(true);
        expect(mensajes('warning')).to.deep.equal([]);
        expect(mensajes('error')).to.deep.equal([]);
      } finally {
        await new Promise((resolve) => servidor.close(resolve));
      }
    });

    it('una ruta inexistente queda como warning', async () => {
      await request(app).get('/api/noexiste');

      expect(mensajes('warning')).to.deep.equal([
        '404 ROUTE_NOT_FOUND en GET /api/noexiste: La ruta solicitada no existe',
      ]);
      expect(de('error')).to.be.empty;
    });

    it('un pedido no encontrado y una cantidad inválida de mocks quedan como warning', async () => {
      await request(app).get(`/api/orders/${UNKNOWN_ID}`);
      await request(app).post('/api/mocks/seed?qty=-5');

      expect(mensajes('warning')).to.have.length(2);
      expect(mensajes('warning')[0]).to.include(`404 ORDER_NOT_FOUND en GET /api/orders/${UNKNOWN_ID}`);
      expect(mensajes('warning')[1]).to.include('400 INVALID_MOCK_AMOUNT en POST /api/mocks/seed?qty=-5');
      expect(de('error')).to.be.empty;
    });

    it('una falla inesperada queda como error, con el mensaje original y la traza que el cliente no ve', async () => {
      const original = ordersRepository.getPage;
      ordersRepository.getPage = async () => {
        throw new Error('conexión perdida con la base');
      };

      let response;
      try {
        response = await request(app).get('/api/orders');
      } finally {
        ordersRepository.getPage = original;
      }

      expect(response.status).to.equal(500);
      expect(JSON.stringify(response.body)).to.not.include('conexión perdida');
      expect(mensajes('error')).to.deep.equal([
        '500 INTERNAL_SERVER_ERROR en GET /api/orders: conexión perdida con la base',
      ]);
      expect(de('error')[0].meta.stack).to.match(/^Error: conexión perdida con la base\n\s+at /);
      expect(de('warning')).to.be.empty;
    });
  });

  describe('operaciones importantes', () => {
    it('crear un pedido, asignarle repartidor y cambiar su estado quedan como info', async () => {
      const cliente = await createUser();
      const repartidor = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
      logs.registros.length = 0;

      const pedido = await createOrder(cliente._id);
      const asignacion = await assignDriver(pedido._id, repartidor._id);
      expect(asignacion.status).to.equal(201);
      const entrega = asignacion.body.payload;
      await advanceOrder(pedido._id, ORDER_STATUS.PICKED_UP);

      expect(mensajes('info')).to.deep.equal([
        `Pedido creado: ${pedido._id} (cliente ${cliente._id}, total 3990)`,
        `Entrega ${entrega._id} asignada: pedido ${pedido._id}, repartidor ${repartidor._id}`,
        `Pedido ${pedido._id}: estado assigned → picked_up`,
      ]);
    });

    it('modificar y eliminar un pedido quedan como info, y un intento rechazado, como warning', async () => {
      const cliente = await createUser();
      const pedido = await createOrder(cliente._id);
      logs.registros.length = 0;

      await request(app).put(`/api/orders/${pedido._id}`).send({ priority: 'high', deliveryAddress: 'Av. Apoquindo 4500' });
      await request(app).put(`/api/orders/${pedido._id}`).send({});
      await request(app).delete(`/api/orders/${pedido._id}`);

      expect(mensajes('info')).to.deep.equal([
        `Pedido ${pedido._id} modificado: deliveryAddress, priority`,
        `Pedido eliminado: ${pedido._id} (estaba en estado created)`,
      ]);
      expect(mensajes('warning')).to.have.length(1);
      expect(mensajes('warning')[0]).to.include(`400 VALIDATION_ERROR en PUT /api/orders/${pedido._id}`);
    });

    it('un pedido rechazado no deja registro de creación', async () => {
      await request(app).post('/api/orders').send(validOrder(UNKNOWN_ID));

      expect(de('info')).to.be.empty;
      expect(mensajes('warning')[0]).to.include('404 USER_NOT_FOUND en POST /api/orders');
    });

    it('la carga de datos de prueba queda como info y avisa las entregas sin repartidor', async () => {
      // 10 usuarios traen 3 repartidores: de 5 entregas, 2 quedan sin asignar
      await request(app).post('/api/mocks/generateData').send({ users: 10, orders: 6, deliveries: 5 });

      expect(mensajes('info')).to.deep.equal(['Datos de prueba cargados: 10 users, 6 orders, 5 deliveries']);
      expect(mensajes('warning')).to.deep.equal([
        'Datos de prueba: 2 de 5 entregas quedaron sin repartidor asignado',
      ]);
    });

    it('una vista previa de datos de prueba solo deja un registro de nivel debug', async () => {
      await request(app).get('/api/mocks/users?qty=2');

      expect(mensajes('debug')).to.deep.equal(['Datos de prueba: vista previa de 2 usuarios, sin guardar']);
      expect(de('info')).to.be.empty;
    });
  });
});

describe('Logger: registro con el servidor real', () => {
  const lineasDe = (texto) => texto.split('\n').filter((linea) => LOG_LINE.test(linea));
  const nivelDe = levelOf;
  const consola = (servidor) => servidor.stdout() + servidor.stderr();

  describe('en desarrollo', () => {
    let servidor;

    before(async function () {
      this.timeout(20000);
      servidor = await startServer({ NODE_ENV: 'development' });
    });
    after(() => servidor?.stop());

    it('al arrancar registra la conexión a MongoDB y el puerto, con fecha, nivel y mensaje', () => {
      const lineas = lineasDe(servidor.stdout());

      expect(lineas.some((linea) => / \[info\] {4}Conexión a MongoDB establecida/.test(linea))).to.equal(true);
      expect(lineas.some((linea) => / \[info\] {4}Servidor ShipNow escuchando en el puerto \d+ \(development\)/.test(linea))).to.equal(true);
    });

    it('/loggerTest muestra los seis niveles en la consola y en combined.log, y deja solo error y fatal en error.log', async () => {
      const response = await fetch(`${servidor.base}/loggerTest`);
      expect(await waitFor(() => servidor.stdout().includes('GET /loggerTest 200'))).to.equal(true);
      expect(await waitFor(() => servidor.combinedLog().includes('GET /loggerTest 200'))).to.equal(true);
      expect(await waitFor(() => servidor.errorLog().includes('nivel fatal'))).to.equal(true);

      const deLaPrueba = (texto) => lineasDe(texto).filter((linea) => linea.includes('Prueba del logger'));
      const errores = servidor.errorLog().trimEnd().split('\n');

      expect(response.status).to.equal(200);
      expect(deLaPrueba(consola(servidor)).map(nivelDe)).to.have.members(LOG_LEVELS);
      // error y fatal salen por la salida de errores; el resto, por la salida estándar
      expect(lineasDe(servidor.stderr()).map(nivelDe)).to.deep.equal(['error', 'fatal']);
      expect(deLaPrueba(servidor.combinedLog()).map(nivelDe)).to.deep.equal(LOG_LEVELS);
      expect(errores.map(nivelDe)).to.deep.equal(['error', 'fatal']);
      expect(errores[0]).to.match(/ \[error\] {3}Prueba del logger: mensaje de nivel error$/);
      expect(servidor.stdout()).to.match(/ \[http\] {4}GET \/loggerTest 200 \d+ ms/);
    });

    it('combined.log y error.log son enlaces al archivo del día', function () {
      // Crear enlaces en Windows exige permisos especiales: allí se consulta el archivo con fecha
      if (process.platform === 'win32') this.skip();

      for (const nombre of ['combined', 'error']) {
        const destino = fs.readlinkSync(path.join(servidor.logsDir, `${nombre}.log`));
        expect(destino).to.match(new RegExp(`^${nombre}-\\d{4}-\\d{2}-\\d{2}\\.log$`));
      }
    });
  });

  describe('en producción', () => {
    let servidor;

    before(async function () {
      this.timeout(20000);
      servidor = await startServer({ NODE_ENV: 'production' });
    });
    after(() => servidor?.stop());

    it('registra desde info en combined.log: el arranque y las advertencias, pero no las líneas http ni debug', async () => {
      const response = await fetch(`${servidor.base}/api/noexiste`);
      expect(await waitFor(() => servidor.combinedLog().includes('ROUTE_NOT_FOUND'))).to.equal(true);

      const niveles = lineasDe(servidor.combinedLog()).map(nivelDe);

      expect(response.status).to.equal(404);
      expect(niveles).to.include('info').and.include('warning');
      expect(niveles).to.not.include('http').and.not.include('debug');
      expect(servidor.combinedLog()).to.match(/ \[info\] {4}Servidor ShipNow escuchando en el puerto \d+ \(production\)/);
      expect(servidor.combinedLog()).to.match(/ \[warning\] 404 ROUTE_NOT_FOUND en GET \/api\/noexiste/);
      // Sin colores: un archivo no es una terminal
      expect(servidor.combinedLog()).to.not.include('\u001b[');
    });

    it('los errores no llevan details: el detalle técnico solo se responde en desarrollo', async () => {
      const response = await fetch(`${servidor.base}/api/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"firstName": ',
      });
      const body = await response.json();

      expect(response.status).to.equal(400);
      expect(body).to.have.all.keys('status', 'error', 'message');
      expect(body.error).to.equal('INVALID_JSON');
    });

    it('/loggerTest no existe: responde el 404 común y no escribe mensajes de prueba', async () => {
      const response = await fetch(`${servidor.base}/loggerTest`);
      const body = await response.json();
      expect(await waitFor(() => servidor.combinedLog().includes('GET /loggerTest'))).to.equal(true);

      expect(response.status).to.equal(404);
      expect(body).to.have.all.keys('status', 'error', 'message');
      expect(body).to.include({ status: 'error', error: 'ROUTE_NOT_FOUND' });
      expect(servidor.combinedLog()).to.match(/ \[warning\] 404 ROUTE_NOT_FOUND en GET \/loggerTest/);
      expect(servidor.combinedLog()).to.not.include('Prueba del logger');
      // Una ruta inexistente es un warning: a error.log no llega nada
      expect(servidor.errorLog()).to.equal('');
    });

    it('no escribe nada en la consola: la consola es solo del entorno de desarrollo', () => {
      expect(servidor.combinedLog()).to.not.equal('');
      expect(consola(servidor)).to.equal('');
    });
  });

  describe('en producción con LOG_LEVEL=debug', () => {
    let servidor;

    before(async function () {
      this.timeout(20000);
      servidor = await startServer({ NODE_ENV: 'production', LOG_LEVEL: 'debug' });
    });
    after(() => servidor?.stop());

    it('la variable reemplaza el nivel del entorno: aparecen también las líneas http', async () => {
      const response = await fetch(`${servidor.base}/health`);
      expect(await waitFor(() => servidor.combinedLog().includes('GET /health 200'))).to.equal(true);

      expect(response.status).to.equal(200);
      expect(servidor.combinedLog()).to.match(/ \[http\] {4}GET \/health 200 \d+ ms/);
      // El nivel cambia cuánto se registra, no dónde: la consola sigue en silencio
      expect(consola(servidor)).to.equal('');
    });
  });

  describe('si el puerto está ocupado', () => {
    it('lo registra como fatal, lo avisa por stderr, no informa la conexión como perdida y termina con código 1', async function () {
      this.timeout(20000);
      // El puerto lo elige el sistema y sigue tomado durante todo el test; si alguien más se
      // conecta, se le corta de inmediato para que el cierre del final no quede esperando
      const ocupante = net.createServer((socket) => socket.destroy()).listen(0);
      await new Promise((resolve) => ocupante.once('listening', resolve));
      const puerto = ocupante.address().port;
      const servidor = await startServer(
        { NODE_ENV: 'production', PORT: String(puerto) },
        { mustListen: false },
      );

      try {
        expect(await servidor.exited).to.equal(1);
        expect(servidor.errorLog()).to.match(/ \[fatal\] {3}No fue posible escuchar en el puerto \d+: listen EADDRINUSE/);
        expect(servidor.errorLog().trimEnd().split('\n').map(nivelDe)).to.deep.equal(['fatal']);
        // La aplicación cerró la conexión a propósito: no es una pérdida de conexión
        expect(servidor.combinedLog()).to.not.include('Conexión a MongoDB perdida');
        // Lo que impide arrancar es lo único que llega a la consola fuera de desarrollo
        expect(servidor.stderr()).to.match(/^No fue posible escuchar en el puerto \d+: listen EADDRINUSE.*\n$/);
        expect(servidor.stdout()).to.equal('');
      } finally {
        await servidor.stop();
        await new Promise((resolve) => ocupante.close(resolve));
      }
    });
  });

  describe('si MongoDB no responde al arrancar', () => {
    it('lo registra como fatal en los dos archivos, lo avisa por stderr y termina con código 1', async function () {
      // El driver espera 5 segundos a la base antes de darse por vencido
      this.timeout(20000);
      const servidor = await startServer(
        { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:1/shipnow' },
        { mustListen: false },
      );

      try {
        expect(await servidor.exited).to.equal(1);
        expect(servidor.combinedLog()).to.not.include('escuchando');
        expect(servidor.combinedLog()).to.match(/ \[fatal\] {3}No fue posible conectar a MongoDB/);
        expect(servidor.errorLog()).to.match(/^\S+ \S+ \[fatal\] {3}No fue posible conectar a MongoDB/);
        expect(servidor.stderr()).to.match(/^No fue posible conectar a MongoDB/);
      } finally {
        await servidor.stop();
      }
    });

    it('con una lista de servidores mal escrita avisa una sola línea por stderr, sin la traza de Node', async function () {
      this.timeout(20000);
      // La coma final deja un servidor vacío: el driver, además de rechazar la conexión, lanza
      // un error fuera de ella
      const servidor = await startServer(
        { NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:1,/shipnow' },
        { mustListen: false },
      );

      try {
        expect(await servidor.exited).to.equal(1);
        expect(servidor.stderr()).to.match(/^No fue posible conectar a MongoDB: .*\n$/);
        expect(servidor.stdout()).to.equal('');
        // El detalle no se pierde: queda en el archivo de errores
        expect(servidor.errorLog()).to.match(/ \[fatal\] {3}No fue posible conectar a MongoDB/);
      } finally {
        await servidor.stop();
      }
    });

    it('en desarrollo el aviso sale una sola vez por stderr, con el formato del logger', async function () {
      this.timeout(20000);
      const servidor = await startServer(
        { NODE_ENV: 'development', MONGODB_URI: 'mongodb://127.0.0.1:1/shipnow' },
        { mustListen: false },
      );

      try {
        expect(await servidor.exited).to.equal(1);
        expect(servidor.stderr().match(/No fue posible conectar a MongoDB/g)).to.have.length(1);
        expect(servidor.stderr()).to.match(/^\S+ \S+ \[fatal\] {3}No fue posible conectar a MongoDB/);
      } finally {
        await servidor.stop();
      }
    });
  });
});
