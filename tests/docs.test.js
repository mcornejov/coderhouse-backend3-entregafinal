import { expect } from 'chai';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import SwaggerParser from '@apidevtools/swagger-parser';
import request from 'supertest';
import app from '../src/app.js';
import { connectDB, disconnectDB } from '../src/config/index.js';
import { buildSwaggerSpec } from '../src/docs/swagger.config.js';
import { ERRORS } from '../src/errors/index.js';
import UserModel from '../src/models/user.model.js';
import DeliveryModel from '../src/models/delivery.model.js';
import { usersRepository } from '../src/repositories/users.repository.js';
import { ordersRepository } from '../src/repositories/orders.repository.js';
import {
  DELIVERY_PRIORITY,
  DELIVERY_STATUS,
  DOCUMENT_TYPES,
  ORDER_STATUS,
  UPLOAD_LIMITS,
  UPLOAD_MIME_TYPES,
  USER_DOCUMENT_TYPES,
  USER_ROLES,
} from '../src/constants/index.js';
import { expectError } from './helpers/api.js';
import { UNKNOWN_ID, validOrder, validProduct, validUser } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';
import { clearUploads, FIXTURES } from './helpers/files.js';
import { captureLogs } from './helpers/logs.js';
import { startServer } from './helpers/server.js';

const { version } = createRequire(import.meta.url)('../package.json');
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const REQUIRED_TAGS = ['Users', 'Orders', 'Deliveries', 'Mocks', 'Logger'];
const JSON_TYPE = 'application/json';
const MULTIPART_TYPE = 'multipart/form-data';

/**
 * Convierte un schema de OpenAPI 3.0 en JSON Schema para validar respuestas reales con él.
 * - `nullable: true` se expresa como "esto o null".
 * - Se prohíben las propiedades no documentadas, salvo en las partes de un `allOf` (ahí cada
 *   parte describe solo una porción del objeto).
 */
function toJsonSchema(schema, { insideAllOf = false } = {}) {
  if (Array.isArray(schema)) return schema.map((item) => toJsonSchema(item));
  if (schema === null || typeof schema !== 'object') return schema;

  const { nullable, ...resto } = schema;
  const convertido = {};
  for (const [clave, valor] of Object.entries(resto)) {
    if (clave === 'example' || clave === 'enum' || clave === 'required') convertido[clave] = valor;
    else if (clave === 'allOf') convertido[clave] = valor.map((parte) => toJsonSchema(parte, { insideAllOf: true }));
    else if (clave === 'properties') {
      convertido[clave] = Object.fromEntries(
        Object.entries(valor).map(([nombre, propiedad]) => [nombre, toJsonSchema(propiedad)]),
      );
    } else convertido[clave] = toJsonSchema(valor);
  }
  if (convertido.properties && !insideAllOf) convertido.additionalProperties = false;
  return nullable ? { anyOf: [convertido, { type: 'null' }] } : convertido;
}

const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat('date-time', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
ajv.addFormat('email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
ajv.addFormat('password', true);
ajv.addFormat('double', true);

/** Operaciones documentadas, como `GET /api/orders/{oid}`. */
const operationsOf = (spec) =>
  Object.entries(spec.paths).flatMap(([ruta, item]) =>
    HTTP_METHODS.filter((method) => item[method]).map((method) => ({
      id: `${method.toUpperCase()} ${ruta}`,
      ruta,
      method,
      operation: item[method],
      parameters: [...(item.parameters ?? []), ...(item[method].parameters ?? [])],
    })),
  );

describe('Documentación Swagger (/api/docs)', () => {
  let spec; // tal como la entrega la API
  let resolved; // la misma, con cada $ref reemplazado por su contenido
  let logs;

  before(async () => {
    spec = (await request(app).get('/api/docs.json')).body;
    resolved = await SwaggerParser.dereference(structuredClone(spec));
    // Varias pruebas llaman a /loggerTest: sus mensajes no deben aparecer en la salida de la suite
    logs = captureLogs();
  });

  after(() => {
    logs?.restore();
    clearUploads();
  });

  /** Comprueba que el status esté documentado para la operación y que el cuerpo cumpla su schema. */
  function expectDocumented(response, method, ruta) {
    const id = `${method.toUpperCase()} ${ruta} → ${response.status}`;
    const documentada = resolved.paths[ruta][method].responses[response.status];
    expect(documentada, `${id}: status no documentado`).to.be.an('object');

    const validar = ajv.compile(toJsonSchema(documentada.content[JSON_TYPE].schema));
    expect(validar(response.body), `${id}: ${ajv.errorsText(validar.errors)}`).to.equal(true);
  }

  describe('rutas de la documentación', () => {
    it('GET /api/docs/ sirve Swagger UI', async () => {
      const response = await request(app).get('/api/docs/');

      expect(response.status).to.equal(200);
      expect(response.headers['content-type']).to.match(/text\/html/);
      expect(response.text).to.include('swagger-ui').and.include('ShipNow API');
    });

    it('la página carga la especificación de esta API y sus recursos estáticos', async () => {
      const inicio = await request(app).get('/api/docs/swagger-ui-init.js');

      expect(inicio.status).to.equal(200);
      expect(inicio.text).to.include('"title": "ShipNow API"').and.include('/api/orders/{oid}/status');
      for (const recurso of ['swagger-ui.css', 'swagger-ui-bundle.js', 'swagger-ui-standalone-preset.js']) {
        expect((await request(app).get(`/api/docs/${recurso}`)).status, recurso).to.equal(200);
      }
    });

    it('GET /api/docs redirige a /api/docs/', async () => {
      const response = await request(app).get('/api/docs');

      expect(response.status).to.equal(301);
      expect(response.headers.location).to.equal('/api/docs/');
    });

    it('GET /api/docs.json entrega la especificación OpenAPI en JSON', async () => {
      const response = await request(app).get('/api/docs.json');

      expect(response.status).to.equal(200);
      expect(response.headers['content-type']).to.match(/application\/json/);
      expect(response.body.openapi).to.match(/^3\.0\.\d+$/);
    });

    it('entrega los recursos de la página: completos, por partes y a HEAD', async () => {
      const script = await request(app).get('/api/docs/swagger-ui-init.js');
      const estilos = await request(app).get('/api/docs/swagger-ui.css');
      const parte = await request(app).get('/api/docs/swagger-ui.css').set('Range', 'bytes=0-9');
      const cabeceras = await request(app).head('/api/docs/swagger-ui.css');

      expect(script.status).to.equal(200);
      expect(script.headers['content-type']).to.match(/javascript/);
      expect(estilos.status).to.equal(200);
      expect(estilos.headers['content-type']).to.match(/^text\/css/);
      expect(parte.status).to.equal(206);
      expect(parte.text).to.have.length(10);
      expect(cabeceras.status).to.equal(200);
    });

    it('un error al entregar un recurso de la página responde JSON, sin las cabeceras del archivo', async () => {
      const peticiones = [{ Range: 'bytes=99999999-' }, { 'If-Match': '"otra-version"' }];

      for (const cabecera of peticiones) {
        const response = await request(app).get('/api/docs/swagger-ui.css').set(cabecera);

        expectError(response, 400, 'BAD_REQUEST');
        expect(response.headers['content-type']).to.match(/^application\/json/);
        // (Express calcula un ETag nuevo, el de este cuerpo JSON)
        expect(response.headers).to.not.have.any.keys(
          'content-range',
          'accept-ranges',
          'last-modified',
          'cache-control',
        );
      }
    });

    it('lo que no es la documentación responde el 404 común, también bajo /api/docs', async () => {
      const casos = [
        await request(app).get('/api/docs/no-existe'),
        await request(app).post('/api/docs/'),
        await request(app).post('/api/docs.json'),
      ];
      for (const response of casos) expectError(response, 404, 'ROUTE_NOT_FOUND');
      // Los recursos de la página se leen, y solo en su primer nivel; el package.json de la
      // librería no es parte de la documentación
      const recursos = [
        await request(app).post('/api/docs/swagger-ui-init.js'),
        await request(app).delete('/api/docs/swagger-ui-init.js'),
        await request(app).get('/api/docs/a/b/swagger-ui-init.js'),
        await request(app).get('/api/docs/package.json'),
        await request(app).post('/api/docs/x/package.json'),
      ];
      for (const response of recursos) expectError(response, 404, 'ROUTE_NOT_FOUND');
      // La página de ejemplo que trae la librería no queda expuesta
      const ejemplo = await request(app).get('/api/docs/index.html');
      expect(ejemplo.status).to.equal(302);
      expect(ejemplo.headers.location).to.equal('/api/docs');
    });
  });

  describe('especificación', () => {
    it('es un documento OpenAPI 3 válido y todas sus referencias ($ref) existen', async () => {
      await SwaggerParser.validate(structuredClone(spec));
    });

    it('incluye la información general: nombre, versión, descripción, propósito y servidor local', () => {
      expect(spec.info.title).to.equal('ShipNow API');
      expect(spec.info.version).to.equal(version);
      expect(spec.info.description).to.include('plataforma de logística').and.include('Su propósito es');
      // Un solo servidor, relativo: vale para cualquier dirección o puerto con que se abra la página
      expect(spec.servers.map((servidor) => servidor.url)).to.deep.equal(['/']);
      for (const servidor of spec.servers) expect(servidor.description).to.be.a('string').that.is.not.empty;
    });

    it('agrupa los endpoints con los tags Users, Orders, Deliveries, Mocks y Logger', () => {
      const definidos = spec.tags.map((tag) => tag.name);
      expect(definidos).to.include.members(REQUIRED_TAGS);
      for (const tag of spec.tags) expect(tag.description, tag.name).to.be.a('string').that.is.not.empty;

      for (const { id, operation } of operationsOf(spec)) {
        expect(operation.tags, id).to.have.length(1);
        expect(definidos, id).to.include(operation.tags[0]);
      }
      // Ningún tag queda vacío
      const usados = new Set(operationsOf(spec).map(({ operation }) => operation.tags[0]));
      expect([...usados]).to.have.members(definidos);
    });

    it('define schemas reutilizables para usuario, pedido, entrega, item, error y respuesta exitosa', () => {
      expect(spec.components.schemas).to.include.keys(
        'User',
        'Order',
        'Delivery',
        'OrderItem',
        'ErrorResponse',
        'SuccessResponse',
      );
      // "Reutilizables": los endpoints los referencian en vez de repetir la estructura
      const usados = new Set(JSON.stringify(spec.paths).match(/#\/components\/schemas\/\w+/g));
      for (const nombre of ['UserResponse', 'OrderResponse', 'DeliveryResponse', 'ErrorResponse', 'OrderInput']) {
        expect([...usados], nombre).to.include(`#/components/schemas/${nombre}`);
      }
      expect(JSON.stringify(spec.components.schemas.Order)).to.include('#/components/schemas/OrderItem');
    });

    it('el ejemplo de cada schema cumple su propio schema', () => {
      for (const [nombre, schema] of Object.entries(resolved.components.schemas)) {
        if (schema.example === undefined) continue;
        const validar = ajv.compile(toJsonSchema(schema));
        expect(validar(schema.example), `${nombre}: ${ajv.errorsText(validar.errors)}`).to.equal(true);
      }
      for (const nombre of ['User', 'Order', 'Delivery', 'OrderItem', 'Product', 'ErrorResponse']) {
        expect(resolved.components.schemas[nombre].example, nombre).to.be.an('object');
      }
    });

    it('cada endpoint documenta resumen, descripción, identificador, parámetros de ruta y cuerpo', () => {
      const identificadores = operationsOf(resolved).map(({ operation }) => operation.operationId);
      expect(new Set(identificadores).size, 'operationId repetido').to.equal(identificadores.length);

      for (const { id, ruta, method, operation, parameters } of operationsOf(resolved)) {
        expect(operation.summary, id).to.be.a('string').that.is.not.empty;
        expect(operation.description, id).to.be.a('string').that.is.not.empty;
        expect(operation.operationId, id).to.match(/^[a-z][A-Za-z]+$/);

        const enLaRuta = [...ruta.matchAll(/\{(\w+)\}/g)].map((coincidencia) => coincidencia[1]);
        const declarados = parameters.filter((p) => p.in === 'path').map((p) => p.name);
        expect(declarados, id).to.have.members(enLaRuta);

        // Todo lo que recibe un cuerpo documenta su forma: JSON o, en las cargas, un formulario
        // multipart con un único campo de archivo
        if (['post', 'put', 'patch'].includes(method) && ruta !== '/api/mocks/seed') {
          const { content } = operation.requestBody;
          if (content[MULTIPART_TYPE]) {
            const campos = Object.values(content[MULTIPART_TYPE].schema.properties);
            expect(campos.filter((campo) => campo.format === 'binary'), id).to.have.length(1);
          } else {
            expect(content[JSON_TYPE].schema, id).to.be.an('object');
          }
        }
      }
    });

    it('cada endpoint documenta su respuesta exitosa con un ejemplo real y sus respuestas de error', () => {
      // Si la envoltura común trajera su propio ejemplo, Swagger UI lo mostraría en lugar del de cada entidad
      expect(spec.components.schemas.SuccessResponse.example).to.equal(undefined);

      for (const { id, operation } of operationsOf(resolved)) {
        const estados = Object.keys(operation.responses).map(Number);
        const exitosa = estados.find((estado) => estado >= 200 && estado < 300);
        expect(exitosa, id).to.be.a('number');

        const { schema, example } = operation.responses[exitosa].content[JSON_TYPE];
        // La envoltura común también declara `payload`: el de la entidad es el último que lo define
        const payload = schema.allOf?.findLast((parte) => parte.properties?.payload)?.properties.payload;
        const ejemplo = example ?? schema.example ?? payload?.example ?? payload?.items?.example;
        expect(ejemplo, `${id}: la respuesta exitosa no tiene ejemplo que mostrar`).to.be.an('object');

        expect(estados.some((estado) => estado >= 400 && estado < 500) || estados.includes(500), id).to.equal(true);
        expect(estados, id).to.include(500);
      }
    });
  });

  describe('la documentación coincide con las rutas reales', () => {
    // Punto de montaje de cada router (src/routes/index.js y src/app.js)
    const MOUNT_POINTS = {
      'users.router.js': '/api/users',
      'orders.router.js': '/api/orders',
      'deliveries.router.js': '/api/deliveries',
      'products.router.js': '/api/products',
      'mocks.router.js': '/api/mocks',
      'logger.router.js': '/loggerTest',
      'health.router.js': '/health',
    };
    const ROUTE = /\.(get|post|put|patch|delete)\('([^']*)'/g;
    const toOpenApi = (method, ruta) => `${method.toUpperCase()} ${ruta.replace(/:(\w+)/g, '{$1}')}`;

    /** Rutas declaradas en los routers y en app.js, en notación OpenAPI: `GET /api/orders/{oid}`. */
    function declaredRoutes() {
      const routers = readdirSync(`${SRC}routes`).filter((nombre) => nombre.endsWith('.router.js'));
      expect(routers, 'falta el punto de montaje de un router').to.have.members(Object.keys(MOUNT_POINTS));

      const deRouters = routers.flatMap((archivo) =>
        [...readFileSync(`${SRC}routes/${archivo}`, 'utf8').matchAll(ROUTE)].map(([, method, ruta]) =>
          toOpenApi(method, `${MOUNT_POINTS[archivo]}${ruta === '/' ? '' : ruta}`),
        ),
      );
      // En app.js solo cuentan las rutas escritas como texto: las de la documentación usan constantes
      const deApp = [...readFileSync(`${SRC}app.js`, 'utf8').matchAll(new RegExp(`app${ROUTE.source}`, 'g'))].map(
        ([, method, ruta]) => toOpenApi(method, ruta),
      );
      return [...deRouters, ...deApp];
    }

    it('cada ruta de la API está documentada y no se documenta ninguna que no exista', () => {
      expect(operationsOf(spec).map(({ id }) => id)).to.have.members(declaredRoutes());
    });

    it('todas las rutas documentadas responden: ninguna termina en ROUTE_NOT_FOUND', async () => {
      for (const { id, ruta, method } of operationsOf(spec)) {
        const response = await request(app)[method](ruta.replace(/\{\w+\}/g, UNKNOWN_ID));
        expect(response.body.error, id).to.not.equal('ROUTE_NOT_FOUND');
      }
    });
  });

  describe('las respuestas reales cumplen lo documentado', () => {
    let numero = 0;
    const crear = async (ruta, cuerpo) => {
      const response = await request(app).post(ruta).send(cuerpo);
      expect(response.status, `POST ${ruta}`).to.equal(201);
      return response.body.payload;
    };
    // Cada llamada crea un usuario distinto: el email no puede repetirse
    const crearCliente = () => crear('/api/users', validUser({ email: `cliente.${++numero}@test.com` }));
    const crearRepartidor = () =>
      crear('/api/users', validUser({ email: `repartidor.${++numero}@test.com`, role: USER_ROLES.DRIVER }));
    const crearPedido = async () => crear('/api/orders', validOrder((await crearCliente())._id));
    const asignar = async (pedido) =>
      crear('/api/deliveries', { order: pedido._id, driver: (await crearRepartidor())._id });
    const cambiarEstado = (pedido, ...estados) =>
      estados.reduce(
        (anterior, status) =>
          anterior.then(() => request(app).patch(`/api/orders/${pedido._id}/status`).send({ status })),
        Promise.resolve(),
      );

    before(() => Promise.all([UserModel.init(), DeliveryModel.init()]));
    beforeEach(clearDatabase);

    it('cada respuesta exitosa tiene el status y la forma documentados', async () => {
      const pedido = await crearPedido();
      const entrega = await asignar(pedido);
      const producto = await crear('/api/products', validProduct());
      const ids = { uid: pedido.customer._id, oid: pedido._id, did: entrega._id, pid: producto._id };
      const casos = [
        ['get', '/', undefined, 200],
        ['get', '/loggerTest', undefined, 200],
        ['get', '/api/users', undefined, 200],
        ['get', '/api/users/{uid}', undefined, 200],
        ['put', '/api/users/{uid}', { lastName: 'Torres Vega' }, 200],
        ['get', '/api/orders', undefined, 200],
        ['get', '/api/orders/{oid}', undefined, 200],
        ['patch', '/api/orders/{oid}/status', { status: ORDER_STATUS.PICKED_UP }, 200],
        ['get', '/api/deliveries', undefined, 200],
        ['get', '/api/deliveries/{did}', undefined, 200],
        ['get', '/api/products', undefined, 200],
        ['get', '/api/products/{pid}', undefined, 200],
        ['put', '/api/products/{pid}', { stock: 0 }, 200],
        ['delete', '/api/products/{pid}', undefined, 200],
        ['get', '/api/mocks/users', undefined, 200],
        ['get', '/api/mocks/drivers', undefined, 200],
        ['get', '/api/mocks/orders', undefined, 200],
        ['get', '/api/mocks/deliveries', undefined, 200],
        ['get', '/api/mocks/mockingusers', undefined, 200],
        ['get', '/api/mocks/mockingorders', undefined, 200],
        ['post', '/api/mocks/seed?qty=3', undefined, 201],
      ];

      for (const [method, plantilla, cuerpo, esperado] of casos) {
        const real = plantilla.replace(/\{(\w+)\}/g, (_, nombre) => ids[nombre]);
        const peticion = request(app)[method](real);
        const response = await (cuerpo === undefined ? peticion : peticion.send(cuerpo));

        expect(response.status, `${method.toUpperCase()} ${plantilla}`).to.equal(esperado);
        expectDocumented(response, method, plantilla.split('?')[0]);
      }

      const sinDatos = await crearCliente();
      const eliminado = await request(app).delete(`/api/users/${sinDatos._id}`);
      expect(eliminado.status).to.equal(200);
      expectDocumented(eliminado, 'delete', '/api/users/{uid}');
    });

    it('modificar, seguir y eliminar un pedido responden con la forma documentada', async () => {
      // El primer pedido ya está en camino (seguimiento con entrega y repartidor); el segundo
      // sigue sin repartidor (seguimiento sin entrega, y se puede modificar y eliminar)
      const enCamino = await crearPedido();
      await asignar(enCamino);
      await cambiarEstado(enCamino, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT);
      const nuevo = await crearPedido();

      const casos = [
        ['get', `/api/orders/${enCamino._id}/tracking`, '/api/orders/{oid}/tracking', undefined],
        ['get', `/api/orders/${nuevo._id}/tracking`, '/api/orders/{oid}/tracking', undefined],
        ['put', `/api/orders/${nuevo._id}`, '/api/orders/{oid}', { priority: DELIVERY_PRIORITY.LOW }],
        ['delete', `/api/orders/${nuevo._id}`, '/api/orders/{oid}', undefined],
      ];
      for (const [method, ruta, plantilla, cuerpo] of casos) {
        const peticion = request(app)[method](ruta);
        const response = await (cuerpo === undefined ? peticion : peticion.send(cuerpo));

        expect(response.status, `${method.toUpperCase()} ${plantilla}`).to.equal(200);
        expectDocumented(response, method, plantilla);
      }
    });

    it('el cuerpo de ejemplo de cada endpoint es aceptado tal cual, cambiando solo los identificadores', async () => {
      const cliente = await crearCliente();
      const repartidor = await crearRepartidor();
      const pedido = await crear('/api/orders', validOrder(cliente._id));
      const producto = await crear('/api/products', validProduct());
      const ids = { uid: cliente._id, oid: pedido._id, pid: producto._id };
      // Identificadores reales para los campos que apuntan a otro documento
      const referencias = { customer: cliente._id, order: pedido._id, driver: repartidor._id };
      // El ejemplo de alta de usuario usa un email que cada corrida debe poder registrar
      const ajustes = { email: 'ejemplo.documentado@test.com' };
      // El orden importa: el pedido se modifica mientras no tiene repartidor; la asignación lo
      // necesita `created` (antes del cambio de estado) y al repartidor libre (antes de la carga
      // de datos de prueba, que ocupa a los disponibles)
      const turno = ({ id, ruta }) => {
        if (id === 'PUT /api/orders/{oid}') return -1;
        return ruta.startsWith('/api/mocks') ? 2 : Number(ruta.endsWith('/status'));
      };
      const conCuerpo = operationsOf(resolved)
        .filter(({ operation }) => operation.requestBody?.content[JSON_TYPE])
        .sort((a, b) => turno(a) - turno(b));

      expect(conCuerpo).to.have.length(9);
      for (const { id, ruta, method, operation } of conCuerpo) {
        const ejemplo = { ...operation.requestBody.content[JSON_TYPE].schema.example };
        for (const [campo, valor] of Object.entries({ ...referencias, ...ajustes })) {
          if (campo in ejemplo) ejemplo[campo] = valor;
        }
        const real = ruta.replace(/\{(\w+)\}/g, (_, nombre) => ids[nombre]);
        const response = await request(app)[method](real).send(ejemplo);

        expect(response.status, `${id}: ${JSON.stringify(response.body)}`).to.be.within(200, 299);
        expectDocumented(response, method, ruta);
      }
    });

    it('los endpoints de carga están documentados como multipart/form-data y aceptan ese formulario', async () => {
      const cliente = await crearCliente();
      const pedido = await crear('/api/orders', validOrder(cliente._id));
      const ids = { uid: cliente._id, oid: pedido._id };
      const cargas = operationsOf(resolved).filter(
        ({ operation }) => operation.requestBody?.content[MULTIPART_TYPE],
      );

      expect(cargas.map(({ id }) => id)).to.have.members([
        'POST /api/users/{uid}/documents',
        'POST /api/orders/{oid}/proof',
      ]);
      for (const { id, ruta, method, operation } of cargas) {
        const { schema, encoding } = operation.requestBody.content[MULTIPART_TYPE];
        let peticion = request(app)[method](ruta.replace(/\{(\w+)\}/g, (_, nombre) => ids[nombre]));

        // La petición se arma solo con lo documentado: el campo del archivo y los obligatorios
        for (const [campo, definicion] of Object.entries(schema.properties)) {
          if (definicion.format === 'binary') {
            expect(schema.required, id).to.include(campo);
            expect(encoding[campo].contentType.split(', '), id).to.deep.equal(Object.keys(UPLOAD_MIME_TYPES));
            peticion = peticion.attach(campo, FIXTURES.PDF);
          } else if (schema.required.includes(campo)) {
            peticion = peticion.field(campo, definicion.enum[0]);
          }
        }
        const response = await peticion;

        expect(response.status, `${id}: ${JSON.stringify(response.body)}`).to.equal(200);
        expectDocumented(response, method, ruta);
        expect(operation.description, id).to.include('Campo del archivo').and.include('5 MB');
      }
    });

    it('la documentación de las cargas usa los tipos, tamaños y topes reales', async () => {
      const { schemas } = resolved.components;

      expect(schemas.DocumentType.enum).to.deep.equal(Object.values(DOCUMENT_TYPES));
      expect(schemas.UserDocumentType.enum).to.deep.equal([...USER_DOCUMENT_TYPES]);
      expect(schemas.OrderProofUpload.properties.type.enum).to.deep.equal([DOCUMENT_TYPES.DELIVERY_PROOF]);
      expect(schemas.User.properties.documents.maxItems).to.equal(UPLOAD_LIMITS.MAX_USER_DOCUMENTS);
      for (const nombre of ['Document', 'OrderProof']) {
        expect(schemas[nombre].properties.mimeType.enum, nombre).to.deep.equal(Object.keys(UPLOAD_MIME_TYPES));
        expect(schemas[nombre].properties.size.maximum, nombre).to.equal(UPLOAD_LIMITS.MAX_FILE_SIZE);
      }
      // Cada tipo de documento de usuario documentado se acepta
      const cliente = await crearCliente();
      for (const type of schemas.UserDocumentType.enum) {
        const response = await request(app)
          .post(`/api/users/${cliente._id}/documents`)
          .field('type', type)
          .attach('document', FIXTURES.PNG);
        expect(response.status, type).to.equal(200);
        expectDocumented(response, 'post', '/api/users/{uid}/documents');
      }
    });

    it('una entrega sin repartidor y un producto sin descripción también cumplen su schema', async () => {
      await crearCliente();
      // Sin repartidores en la base, la entrega de la carga queda pendiente
      const carga = await request(app).post('/api/mocks/generateData').send({ orders: 1, deliveries: 1 });
      const entregas = await request(app).get('/api/deliveries');
      const sinDescripcion = await request(app).post('/api/products').send({ name: 'Sobre', price: 500 });

      expect(carga.status).to.equal(201);
      expectDocumented(carga, 'post', '/api/mocks/generateData');
      expect(entregas.body.payload[0]).to.include({ driver: null, status: DELIVERY_STATUS.PENDING });
      expectDocumented(entregas, 'get', '/api/deliveries');
      expect(sinDescripcion.status).to.equal(201);
      expectDocumented(sinDescripcion, 'post', '/api/products');
    });

    it('la validación rechaza una respuesta con campos no documentados o con un formato incorrecto', async () => {
      const real = await request(app).get(`/api/users/${(await crearCliente())._id}`);
      const validar = ajv.compile(
        toJsonSchema(resolved.paths['/api/users/{uid}'].get.responses[200].content[JSON_TYPE].schema),
      );
      const alterar = (cambios) => ({ ...real.body, payload: { ...real.body.payload, ...cambios } });

      // Así se sabe que las pruebas anteriores no pasan "por nada"
      expect(validar(real.body)).to.equal(true);
      expect(validar(alterar({ password: 'hash' })), 'campo sin documentar').to.equal(false);
      expect(validar(alterar({ email: 'no-es-email' })), 'formato de email').to.equal(false);
      expect(validar(alterar({ createdAt: 'ayer' })), 'formato de fecha').to.equal(false);
      expect(validar(alterar({ role: 'jefe' })), 'valor fuera del enum').to.equal(false);
    });
  });

  describe('los errores documentados son los reales', () => {
    // Fallas del servidor que no se pueden provocar con una petición
    const NO_PROVOCABLES = ['INTERNAL_SERVER_ERROR', 'DATABASE_ERROR'];
    const JSON_ROTO = '{"campo": ';
    const CUERPO_ENORME = { relleno: 'x'.repeat(110 * 1024) };
    let numero = 0;

    /** Errores documentados: una entrada por cada ejemplo de cada respuesta 4xx o 5xx. */
    const documentedErrors = () =>
      operationsOf(resolved).flatMap(({ id, ruta, method, operation }) =>
        Object.entries(operation.responses)
          .filter(([estado]) => Number(estado) >= 400)
          .flatMap(([estado, respuesta]) =>
            Object.values(respuesta.content[JSON_TYPE].examples ?? {}).map(({ value }) => ({
              id: `${id} → ${estado} ${value.error}`,
              ruta,
              method,
              estado: Number(estado),
              value,
            })),
          ),
      );

    before(() => Promise.all([UserModel.init(), DeliveryModel.init()]));
    beforeEach(clearDatabase);

    it('cada respuesta de error trae ejemplos con un código del diccionario y su mismo status', () => {
      for (const { id, operation } of operationsOf(resolved)) {
        for (const [estado, respuesta] of Object.entries(operation.responses)) {
          if (Number(estado) < 400) continue;
          expect(Object.keys(respuesta.content[JSON_TYPE].examples ?? {}), `${id} → ${estado}`).to.not.be.empty;
        }
      }
      for (const { id, estado, value } of documentedErrors()) {
        expect(value, id).to.have.all.keys('status', 'error', 'message');
        expect(ERRORS[value.error], `${id}: no existe en el diccionario`).to.be.an('object');
        expect(ERRORS[value.error].statusCode, id).to.equal(estado);
      }
    });

    it('todos los códigos del diccionario están documentados', () => {
      const enEndpoints = new Set(documentedErrors().map(({ value }) => value.error));
      // ROUTE_NOT_FOUND no pertenece a ningún endpoint: se explica en la descripción general
      const enLaDescripcion = Object.keys(ERRORS).filter((codigo) => spec.info.description.includes(codigo));

      expect([...new Set([...enEndpoints, ...enLaDescripcion])]).to.have.members(Object.keys(ERRORS));
      expect([...enEndpoints]).to.include.members([
        'VALIDATION_ERROR',
        'USER_NOT_FOUND',
        'ORDER_NOT_FOUND',
        'DELIVERY_NOT_FOUND',
        'INTERNAL_SERVER_ERROR',
        'INVALID_MOCK_AMOUNT',
        'INVALID_ORDER_STATUS',
        'INVALID_DELIVERY_STATUS',
      ]);
    });

    it('cada error documentado se puede provocar y responde con ese status, ese código y ese formato', async function () {
      this.timeout(60000);

      const crear = async (ruta, cuerpo) => {
        const response = await request(app).post(ruta).send(cuerpo);
        expect(response.status, `POST ${ruta}`).to.equal(201);
        return response.body.payload;
      };
      const crearCliente = () => crear('/api/users', validUser({ email: `cliente.${++numero}@test.com` }));
      const crearRepartidor = () =>
        crear('/api/users', validUser({ email: `repartidor.${++numero}@test.com`, role: USER_ROLES.DRIVER }));
      const crearPedido = async () => crear('/api/orders', validOrder((await crearCliente())._id));
      const asignar = (pedido, repartidor) =>
        request(app).post('/api/deliveries').send({ order: pedido._id, driver: repartidor._id });
      const avanzar = async (pedido, ...estados) => {
        for (const status of estados) {
          const response = await request(app).patch(`/api/orders/${pedido._id}/status`).send({ status });
          expect(response.status, `pedido → ${status}`).to.equal(200);
        }
      };
      const pedidoAsignado = async () => {
        const pedido = await crearPedido();
        expect((await asignar(pedido, await crearRepartidor())).status).to.equal(201);
        return pedido;
      };
      const pedidoEntregado = async () => {
        const pedido = await pedidoAsignado();
        await avanzar(pedido, ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED);
        return pedido;
      };
      const pedidoCancelado = async () => {
        const pedido = await crearPedido();
        await avanzar(pedido, ORDER_STATUS.CANCELLED);
        return pedido;
      };
      const estado = (pedido, status) => request(app).patch(`/api/orders/${pedido._id}/status`).send({ status });

      // Un identificador válido cualquiera para llegar a la validación que se quiere probar
      const conIds = (ruta, id = UNKNOWN_ID) => ruta.replace(/\{\w+\}/g, id);
      const enviar = (method, ruta, cuerpo) => {
        const peticion = request(app)[method](ruta);
        return cuerpo === undefined ? peticion : peticion.send(cuerpo);
      };

      /** Casos de error comunes a los endpoints de carga de archivos, con la clave de cada uno. */
      function cargasDe(operacion, { campo, campos, destino, inexistente, tipoInvalido, repository }) {
        const subir = async (ruta, { en = campo, archivo = FIXTURES.PNG, opciones, extra = {} } = {}) => {
          let peticion = request(app).post(ruta);
          for (const [nombre, valor] of Object.entries({ ...campos, ...extra })) {
            peticion = peticion.field(nombre, valor);
          }
          return archivo === null ? peticion : peticion.attach(en, archivo, opciones);
        };
        const [codigoInexistente, rutaInexistente] = inexistente;
        const [objeto, metodo] = repository;

        return {
          [`${operacion} FILE_REQUIRED`]: async () => subir(await destino(), { archivo: null }),
          [`${operacion} UNEXPECTED_FILE_FIELD`]: async () => subir(await destino(), { en: 'archivo' }),
          // Un campo de texto más de los que admite el formulario
          [`${operacion} BAD_REQUEST`]: async () =>
            subir(await destino(), {
              extra: Object.fromEntries(
                Array.from({ length: UPLOAD_LIMITS.MAX_FIELDS + 1 }, (_, numero) => [`campo${numero}`, 'x']),
              ),
            }),
          [`${operacion} INVALID_DOCUMENT_TYPE`]: async () => subir(await destino(), { extra: { type: tipoInvalido } }),
          [`${operacion} INVALID_FILE_TYPE`]: async () => subir(await destino(), { archivo: FIXTURES.TXT }),
          [`${operacion} FILE_TOO_LARGE`]: async () =>
            subir(await destino(), {
              archivo: Buffer.alloc(UPLOAD_LIMITS.MAX_FILE_SIZE + 1, 1),
              opciones: { filename: 'grande.pdf', contentType: 'application/pdf' },
            }),
          [`${operacion} ${codigoInexistente}`]: () => subir(rutaInexistente),
          [`${operacion} UPLOAD_ERROR`]: async () => {
            const original = objeto[metodo];
            objeto[metodo] = async () => {
              throw new Error('conexión perdida');
            };
            try {
              return await subir(await destino());
            } finally {
              objeto[metodo] = original;
            }
          },
        };
      }

      /** Casos que valen para cualquier endpoint que documente ese código. */
      const GENERALES = {
        INVALID_PAGINATION: ({ method, ruta }) => enviar(method, `${ruta}?limit=0`),
        INVALID_ID: ({ method, ruta }) => enviar(method, conIds(ruta, 'abc'), method === 'get' ? undefined : {}),
        BAD_REQUEST: ({ method, ruta }) => enviar(method, conIds(ruta, '%E0%A4%A')),
        INVALID_JSON: ({ method, ruta }) =>
          request(app)[method](conIds(ruta)).set('Content-Type', JSON_TYPE).send(JSON_ROTO),
        PAYLOAD_TOO_LARGE: ({ method, ruta }) => enviar(method, conIds(ruta), CUERPO_ENORME),
        UNSUPPORTED_MEDIA_TYPE: ({ method, ruta }) =>
          request(app)[method](conIds(ruta)).set('Content-Type', `${JSON_TYPE}; charset=latin1`).send('{}'),
        USER_NOT_FOUND: ({ method, ruta }) => enviar(method, conIds(ruta), method === 'put' ? { firstName: 'Ana' } : undefined),
        ORDER_NOT_FOUND: ({ method, ruta }) =>
          enviar(
            method,
            conIds(ruta),
            { patch: { status: ORDER_STATUS.CANCELLED }, put: { priority: DELIVERY_PRIORITY.LOW } }[method],
          ),
        DELIVERY_NOT_FOUND: ({ method, ruta }) => enviar(method, conIds(ruta)),
        PRODUCT_NOT_FOUND: ({ method, ruta }) => enviar(method, conIds(ruta), method === 'put' ? { stock: 1 } : undefined),
        INVALID_MOCK_AMOUNT: ({ method, ruta }) => enviar(method, `${ruta}?qty=0`),
        MOCK_GENERATION_ERROR: async ({ method, ruta }) => {
          const original = usersRepository.insertMany;
          usersRepository.insertMany = async () => {
            throw new Error('conexión perdida');
          };
          try {
            return await enviar(method, ruta.endsWith('/seed') ? `${ruta}?qty=3` : ruta, { users: 3 });
          } finally {
            usersRepository.insertMany = original;
          }
        },
      };

      /** Casos propios de un endpoint, cuando el error depende del estado de los datos. */
      const PROPIOS = {
        'GET /health SERVICE_UNAVAILABLE': async () => {
          await disconnectDB();
          try {
            return await enviar('get', '/health');
          } finally {
            await connectDB();
          }
        },
        'GET /api/users INVALID_USER_ROLE': () => enviar('get', '/api/users?role=jefe'),
        'POST /api/users VALIDATION_ERROR': () => enviar('post', '/api/users', { firstName: 'Ana' }),
        'POST /api/users INVALID_USER_ROLE': () =>
          enviar('post', '/api/users', validUser({ email: 'rol@test.com', role: 'superadmin' })),
        'POST /api/users USER_ALREADY_EXISTS': async () => {
          const existente = await crearCliente();
          return enviar('post', '/api/users', validUser({ email: existente.email }));
        },
        'PUT /api/users/{uid} VALIDATION_ERROR': async () =>
          enviar('put', `/api/users/${(await crearCliente())._id}`, { email: 'otro@test.com' }),
        'PUT /api/users/{uid} INVALID_USER_ROLE': async () =>
          enviar('put', `/api/users/${(await crearCliente())._id}`, { role: 'jefe' }),
        'PUT /api/users/{uid} USER_HAS_RELATED_DATA': async () =>
          enviar('put', `/api/users/${(await crearPedido()).customer._id}`, { role: USER_ROLES.DRIVER }),
        'DELETE /api/users/{uid} USER_HAS_RELATED_DATA': async () =>
          enviar('delete', `/api/users/${(await crearPedido()).customer._id}`),
        'GET /api/orders INVALID_ORDER_STATUS': () => enviar('get', '/api/orders?status=on_the_way'),
        'POST /api/orders ORDER_ITEMS_REQUIRED': async () =>
          enviar('post', '/api/orders', validOrder((await crearCliente())._id, { items: [] })),
        'POST /api/orders VALIDATION_ERROR': async () =>
          enviar('post', '/api/orders', validOrder((await crearCliente())._id, { deliveryAddress: 'abc' })),
        'POST /api/orders INVALID_USER_ROLE': async () =>
          enviar('post', '/api/orders', validOrder((await crearRepartidor())._id)),
        'POST /api/orders USER_NOT_FOUND': () => enviar('post', '/api/orders', validOrder(UNKNOWN_ID)),
        'PUT /api/orders/{oid} VALIDATION_ERROR': async () =>
          enviar('put', `/api/orders/${(await crearPedido())._id}`, { customer: UNKNOWN_ID }),
        'PUT /api/orders/{oid} ORDER_ITEMS_REQUIRED': async () =>
          enviar('put', `/api/orders/${(await crearPedido())._id}`, { items: [] }),
        'PUT /api/orders/{oid} ORDER_NOT_EDITABLE': async () =>
          enviar('put', `/api/orders/${(await pedidoAsignado())._id}`, { priority: DELIVERY_PRIORITY.LOW }),
        'PUT /api/orders/{oid} ORDER_ALREADY_DELIVERED': async () =>
          enviar('put', `/api/orders/${(await pedidoEntregado())._id}`, { priority: DELIVERY_PRIORITY.LOW }),
        'PUT /api/orders/{oid} ORDER_ALREADY_CANCELLED': async () =>
          enviar('put', `/api/orders/${(await pedidoCancelado())._id}`, { priority: DELIVERY_PRIORITY.LOW }),
        'DELETE /api/orders/{oid} ORDER_NOT_EDITABLE': async () =>
          enviar('delete', `/api/orders/${(await pedidoAsignado())._id}`),
        'DELETE /api/orders/{oid} ORDER_ALREADY_DELIVERED': async () =>
          enviar('delete', `/api/orders/${(await pedidoEntregado())._id}`),
        'PATCH /api/orders/{oid}/status INVALID_ORDER_STATUS': async () => estado(await crearPedido(), 'on_the_way'),
        'PATCH /api/orders/{oid}/status INVALID_STATUS_TRANSITION': async () =>
          estado(await crearPedido(), ORDER_STATUS.DELIVERED),
        'PATCH /api/orders/{oid}/status ORDER_ALREADY_DELIVERED': async () =>
          estado(await pedidoEntregado(), ORDER_STATUS.CANCELLED),
        'PATCH /api/orders/{oid}/status ORDER_ALREADY_CANCELLED': async () =>
          estado(await pedidoCancelado(), ORDER_STATUS.CANCELLED),
        'GET /api/deliveries INVALID_DELIVERY_STATUS': () => enviar('get', '/api/deliveries?status=perdida'),
        'POST /api/deliveries VALIDATION_ERROR': () => enviar('post', '/api/deliveries', {}),
        'POST /api/deliveries INVALID_USER_ROLE': async () => asignar(await crearPedido(), await crearCliente()),
        'POST /api/deliveries ORDER_NOT_FOUND': async () => asignar({ _id: UNKNOWN_ID }, await crearRepartidor()),
        'POST /api/deliveries USER_NOT_FOUND': async () => asignar(await crearPedido(), { _id: UNKNOWN_ID }),
        'POST /api/deliveries DELIVERY_ALREADY_ASSIGNED': async () =>
          asignar(await pedidoAsignado(), await crearRepartidor()),
        'POST /api/deliveries DRIVER_NOT_AVAILABLE': async () => {
          const ocupado = await crearRepartidor();
          expect((await asignar(await crearPedido(), ocupado)).status).to.equal(201);
          return asignar(await crearPedido(), ocupado);
        },
        'POST /api/deliveries ORDER_ALREADY_DELIVERED': async () =>
          asignar(await pedidoEntregado(), await crearRepartidor()),
        'POST /api/deliveries ORDER_ALREADY_CANCELLED': async () =>
          asignar(await pedidoCancelado(), await crearRepartidor()),
        'GET /api/products VALIDATION_ERROR': () => enviar('get', '/api/products?status=vendido'),
        'POST /api/products VALIDATION_ERROR': () => enviar('post', '/api/products', { name: 'x' }),
        'PUT /api/products/{pid} VALIDATION_ERROR': () => enviar('put', conIds('/api/products/{pid}'), {}),
        'POST /api/mocks/seed INVALID_MOCK_AMOUNT': () => enviar('post', '/api/mocks/seed'),
        'POST /api/mocks/generateData INVALID_MOCK_AMOUNT': () =>
          enviar('post', '/api/mocks/generateData', { users: -1 }),
        ...cargasDe('POST /api/users/{uid}/documents', {
          campo: 'document',
          campos: { type: DOCUMENT_TYPES.USER_DOCUMENT },
          destino: async () => `/api/users/${(await crearCliente())._id}/documents`,
          inexistente: ['USER_NOT_FOUND', `/api/users/${UNKNOWN_ID}/documents`],
          tipoInvalido: 'pasaporte',
          repository: [usersRepository, 'addDocument'],
        }),
        'POST /api/users/{uid}/documents DOCUMENT_LIMIT_REACHED': async () => {
          const destino = `/api/users/${(await crearCliente())._id}/documents`;
          const subir = () =>
            request(app).post(destino).field('type', DOCUMENT_TYPES.USER_DOCUMENT).attach('document', FIXTURES.PNG);
          for (let numero = 1; numero <= UPLOAD_LIMITS.MAX_USER_DOCUMENTS; numero += 1) {
            expect((await subir()).status, `carga ${numero}`).to.equal(200);
          }
          return subir();
        },
        ...cargasDe('POST /api/orders/{oid}/proof', {
          campo: 'proof',
          campos: {},
          destino: async () => `/api/orders/${(await crearPedido())._id}/proof`,
          inexistente: ['ORDER_NOT_FOUND', `/api/orders/${UNKNOWN_ID}/proof`],
          tipoInvalido: DOCUMENT_TYPES.USER_DOCUMENT,
          repository: [ordersRepository, 'replaceProof'],
        }),
        'POST /api/orders/{oid}/proof ORDER_ALREADY_CANCELLED': async () =>
          request(app).post(`/api/orders/${(await pedidoCancelado())._id}/proof`).attach('proof', FIXTURES.PNG),
      };

      const documentados = documentedErrors().filter(({ value }) => !NO_PROVOCABLES.includes(value.error));
      expect(documentados.length).to.be.above(80);

      for (const error of documentados) {
        const clave = `${error.method.toUpperCase()} ${error.ruta} ${error.value.error}`;
        const provocar = PROPIOS[clave] ?? GENERALES[error.value.error];
        expect(provocar, `${error.id}: documentado pero sin caso de prueba`).to.be.a('function');

        const response = await provocar(error);

        expect(response.status, error.id).to.equal(error.estado);
        expect(response.body.error, error.id).to.equal(error.value.error);
        expectDocumented(response, error.method, error.ruta);
      }
    });
  });

  describe('en producción', () => {
    it('la especificación no incluye las herramientas internas, que en ese entorno no existen', () => {
      const produccion = buildSwaggerSpec({ includeDevTools: false });
      const rutas = Object.keys(produccion.paths);

      expect(rutas.filter((ruta) => ruta.startsWith('/api/mocks') || ruta.startsWith('/loggerTest'))).to.be.empty;
      expect(produccion.tags.map((tag) => tag.name)).to.deep.equal(['Users', 'Orders', 'Deliveries', 'Products', 'General']);
      expect(rutas).to.include.members(['/api/users', '/api/orders', '/api/deliveries', '/health', '/']);
      // Ni schemas, ni ejemplos, ni la sugerencia de usar un endpoint que responde 404
      expect(JSON.stringify(produccion)).to.not.match(/mock|loggerTest/i);
    });

    it('fuera de producción la especificación sí las incluye', () => {
      const rutas = Object.keys(buildSwaggerSpec().paths);

      expect(rutas).to.include.members(['/loggerTest', '/api/mocks/generateData']);
      expect(buildSwaggerSpec().tags.map((tag) => tag.name)).to.include.members(['Mocks', 'Logger']);
    });

    it('sigue siendo un documento OpenAPI válido', async () => {
      await SwaggerParser.validate(buildSwaggerSpec({ includeDevTools: false }));
    });

    it('el servidor real sirve la documentación sin las herramientas internas', async function () {
      this.timeout(20000);
      const servidor = await startServer({ NODE_ENV: 'production' });

      try {
        const pagina = await fetch(`${servidor.base}/api/docs/`);
        const produccion = await (await fetch(`${servidor.base}/api/docs.json`)).json();

        expect(pagina.status).to.equal(200);
        expect(Object.keys(produccion.paths).some((ruta) => ruta.startsWith('/api/mocks'))).to.equal(false);
        expect(Object.keys(produccion.paths)).to.not.include('/loggerTest');
        expect(Object.keys(produccion.paths)).to.include.members(['/api/orders', '/health']);
      } finally {
        await servidor.stop();
      }
    });
  });
});
