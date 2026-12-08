import { expect } from 'chai';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import request from 'supertest';
import app from '../src/app.js';
import UserModel from '../src/models/user.model.js';
import OrderModel from '../src/models/order.model.js';
import { usersRepository } from '../src/repositories/users.repository.js';
import { ordersRepository } from '../src/repositories/orders.repository.js';
import { fileStorage } from '../src/utils/fileStorage.js';
import { DOCUMENT_TYPES, ORDER_STATUS, UPLOAD_LIMITS, USER_ROLES } from '../src/constants/index.js';
import { changeOrderStatus, createOrder, createUser, expectError } from './helpers/api.js';
import { UNKNOWN_ID } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';
import { clearUploads, FIXTURES, sizeOf, storedFiles, UPLOADS_DIR } from './helpers/files.js';
import { captureLogs } from './helpers/logs.js';
import { waitFor } from './helpers/server.js';

const DOCUMENT_KEYS = ['originalName', 'fileName', 'path', 'mimeType', 'size', 'type', 'uploadedAt'];
const USER_KEYS = [
  '_id',
  'firstName',
  'lastName',
  'email',
  'role',
  'isAvailable',
  'documents',
  'createdAt',
  'updatedAt',
];
const ORDER_KEYS = [
  '_id',
  'customer',
  'items',
  'deliveryAddress',
  'total',
  'status',
  'priority',
  'proof',
  'createdAt',
  'updatedAt',
];
// Nombre que genera el servidor: marca de tiempo, 16 caracteres al azar y la extensión del tipo
const GENERATED_NAME = /^\d{13}-[0-9a-f]{16}\.(pdf|jpg|png|webp)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PDF = { filename: 'archivo.pdf', contentType: 'application/pdf' };

/** Reemplaza un método durante un test y devuelve cómo dejarlo igual que antes. */
function replaceMethod(objeto, metodo, reemplazo) {
  const original = objeto[metodo];
  objeto[metodo] = reemplazo;
  return () => {
    objeto[metodo] = original;
  };
}

describe('Carga de archivos', () => {
  let logs;

  beforeEach(async () => {
    await clearDatabase();
    clearUploads();
    logs = captureLogs();
  });

  afterEach(() => logs.restore());

  describe('POST /api/users/:uid/documents', () => {
    let usuario;
    let url;

    /** Sube un documento válido; `type` y el archivo se pueden cambiar. */
    const subir = ({ type = DOCUMENT_TYPES.USER_DOCUMENT, archivo = FIXTURES.PDF, opciones } = {}) =>
      request(app).post(url).field('type', type).attach('document', archivo, opciones);

    /** Un rechazo responde con el formato de error y no deja nada: ni archivo ni registro. */
    async function expectRejected(response, statusCode, code) {
      expectError(response, statusCode, code);
      expect(storedFiles(), 'archivos en el servidor').to.deep.equal([]);
      const guardado = await request(app).get(`/api/users/${usuario._id}`);
      expect(guardado.body.payload.documents, 'documentos del usuario').to.deep.equal([]);
    }

    beforeEach(async () => {
      usuario = await createUser();
      url = `/api/users/${usuario._id}/documents`;
    });

    describe('carga correcta', () => {
      it('guarda el archivo en uploads/documents y registra sus metadatos en el usuario', async () => {
        const response = await subir();

        expect(response.status).to.equal(200);
        expect(response.body).to.have.all.keys('status', 'payload');
        expect(response.body.status).to.equal('success');
        expect(response.body.payload).to.have.all.keys(USER_KEYS);
        expect(response.body.payload._id).to.equal(usuario._id);
        expect(response.body.payload.documents).to.have.length(1);

        const [documento] = response.body.payload.documents;
        expect(documento).to.have.all.keys(DOCUMENT_KEYS);
        expect(documento).to.include({
          originalName: 'document.pdf',
          mimeType: 'application/pdf',
          size: sizeOf(FIXTURES.PDF),
          type: 'user_document',
        });
        expect(documento.fileName).to.match(GENERATED_NAME).and.match(/\.pdf$/);
        expect(documento.uploadedAt).to.match(ISO_DATE);

        // El archivo está donde dicen sus metadatos, completo, y es el único guardado
        expect(storedFiles()).to.deep.equal([`documents/${documento.fileName}`]);
        // La ruta parte en la carpeta de cargas, sin la ubicación de esa carpeta en el servidor
        expect(documento.path).to.equal(`${path.basename(UPLOADS_DIR)}/documents/${documento.fileName}`);
        const guardado = fs.readFileSync(path.join(UPLOADS_DIR, 'documents', documento.fileName));
        expect(guardado.equals(fs.readFileSync(FIXTURES.PDF))).to.equal(true);
      });

      it('el documento queda asociado al usuario: aparece al consultarlo y al listar', async () => {
        const subido = (await subir()).body.payload.documents[0];

        const porId = await request(app).get(`/api/users/${usuario._id}`);
        const listado = await request(app).get('/api/users');

        expect(porId.body.payload.documents).to.deep.equal([subido]);
        expect(listado.body.payload[0].documents).to.deep.equal([subido]);
      });

      it('una licencia de conducir queda en uploads/licenses', async () => {
        const response = await subir({ type: DOCUMENT_TYPES.DRIVER_LICENSE, archivo: FIXTURES.PNG });

        expect(response.status).to.equal(200);
        const [documento] = response.body.payload.documents;
        expect(documento).to.include({ type: 'driver_license', mimeType: 'image/png', originalName: 'photo.png' });
        expect(documento.fileName).to.match(/\.png$/);
        expect(storedFiles()).to.deep.equal([`licenses/${documento.fileName}`]);
      });

      it('la carpeta no depende del orden de los campos: type puede llegar después del archivo', async () => {
        const response = await request(app)
          .post(url)
          .attach('document', FIXTURES.PDF)
          .field('type', DOCUMENT_TYPES.DRIVER_LICENSE);

        expect(response.status).to.equal(200);
        expect(storedFiles()).to.deep.equal([`licenses/${response.body.payload.documents[0].fileName}`]);
      });

      it('en la base de datos solo quedan los metadatos, no el contenido del archivo', async () => {
        await subir();

        const enLaBase = await UserModel.collection.findOne({ email: usuario.email });
        expect(enLaBase.documents).to.have.length(1);
        expect(enLaBase.documents[0]).to.have.all.keys(DOCUMENT_KEYS);
        expect(enLaBase.documents[0].uploadedAt).to.be.an.instanceOf(Date);
        for (const valor of Object.values(enLaBase.documents[0])) {
          expect(Buffer.isBuffer(valor?.buffer ?? valor), 'contenido binario').to.equal(false);
        }
      });

      it('cada archivo recibe un nombre único: subir dos veces el mismo no pisa el anterior', async () => {
        await subir();
        const response = await subir();

        const nombres = response.body.payload.documents.map((documento) => documento.fileName);
        expect(nombres).to.have.length(2);
        expect(new Set(nombres).size).to.equal(2);
        expect(storedFiles()).to.have.members(nombres.map((nombre) => `documents/${nombre}`));
      });

      it('guarda el nombre original como dato (con tildes y sin su ruta), pero no lo usa en el disco', async () => {
        const response = await subir({
          opciones: { filename: '../../carpeta/cédula ñandú.pdf', contentType: 'application/pdf' },
        });

        expect(response.status).to.equal(200);
        const [documento] = response.body.payload.documents;
        expect(documento.originalName).to.equal('cédula ñandú.pdf');
        expect(documento.fileName).to.match(GENERATED_NAME);
        expect(storedFiles()).to.deep.equal([`documents/${documento.fileName}`]);
      });

      it('la extensión del archivo guardado sale del tipo aceptado, no del nombre que envió el cliente', async () => {
        const response = await subir({
          archivo: FIXTURES.PNG,
          opciones: { filename: 'foto.exe', contentType: 'image/png' },
        });

        expect(response.status).to.equal(200);
        expect(response.body.payload.documents[0].fileName).to.match(/\.png$/);
        expect(response.body.payload.documents[0].originalName).to.equal('foto.exe');
      });

      it('acepta un archivo del tamaño máximo exacto (5 MB)', async () => {
        const response = await subir({ archivo: Buffer.alloc(UPLOAD_LIMITS.MAX_FILE_SIZE, 1), opciones: PDF });

        expect(response.status).to.equal(200);
        expect(response.body.payload.documents[0].size).to.equal(5 * 1024 * 1024);
      });

      it('registra la carga en el logger, con el nombre generado y sin el nombre original', async () => {
        const response = await subir({ opciones: { filename: 'cedula-de-camila.pdf', contentType: 'application/pdf' } });
        const { fileName, size } = response.body.payload.documents[0];

        const registro = logs.registros.find(({ message }) => message.startsWith('Documento cargado'));
        expect(registro.level).to.equal('info');
        expect(registro.message).to.equal(
          `Documento cargado: usuario ${usuario._id}, tipo user_document, archivo ${fileName} (${size} bytes)`,
        );
        expect(logs.registros.some(({ message }) => message.includes('cedula-de-camila'))).to.equal(false);
      });
    });

    describe('validaciones', () => {
      it('responde 400 FILE_REQUIRED cuando el formulario no trae un archivo', async () => {
        const response = await request(app).post(url).field('type', DOCUMENT_TYPES.USER_DOCUMENT);

        await expectRejected(response, 400, 'FILE_REQUIRED');
        expect(response.body.message).to.include('campo document');
      });

      it('responde 400 FILE_REQUIRED cuando la petición no es un formulario multipart', async () => {
        await expectRejected(await request(app).post(url).send({ type: 'user_document' }), 400, 'FILE_REQUIRED');
        await expectRejected(await request(app).post(url), 400, 'FILE_REQUIRED');
      });

      it('responde 400 FILE_REQUIRED cuando el archivo está vacío', async () => {
        const response = await subir({ archivo: Buffer.alloc(0), opciones: PDF });

        await expectRejected(response, 400, 'FILE_REQUIRED');
      });

      it('responde 400 UNEXPECTED_FILE_FIELD cuando el archivo viene en un campo que no es document', async () => {
        const response = await request(app)
          .post(url)
          .field('type', DOCUMENT_TYPES.USER_DOCUMENT)
          .attach('file', FIXTURES.PDF);

        await expectRejected(response, 400, 'UNEXPECTED_FILE_FIELD');
        expect(response.body.message).to.include('campo document');
      });

      it('responde 400 UNEXPECTED_FILE_FIELD cuando llegan dos archivos', async () => {
        const response = await subir().attach('document', FIXTURES.PNG);

        await expectRejected(response, 400, 'UNEXPECTED_FILE_FIELD');
      });

      it('no cuenta como archivo un campo de archivo vacío, como los que envía un formulario HTML', async () => {
        const parte = (cabeceras, contenido) => `--limite\r\n${cabeceras}\r\n\r\n${contenido}\r\n`;
        const response = await request(app)
          .post(url)
          .set('Content-Type', 'multipart/form-data; boundary=limite')
          .send(
            parte('Content-Disposition: form-data; name="type"', DOCUMENT_TYPES.USER_DOCUMENT) +
              parte(
                'Content-Disposition: form-data; name="foto"; filename=""\r\nContent-Type: application/octet-stream',
                '',
              ) +
              parte(
                'Content-Disposition: form-data; name="document"; filename="a.pdf"\r\nContent-Type: application/pdf',
                'contenido',
              ) +
              '--limite--\r\n',
          );

        expect(response.status).to.equal(200);
        expect(storedFiles()).to.deep.equal([`documents/${response.body.payload.documents[0].fileName}`]);
      });

      it('responde 400 INVALID_DOCUMENT_TYPE cuando el tipo de documento no existe', async () => {
        const response = await subir({ type: 'pasaporte' });

        await expectRejected(response, 400, 'INVALID_DOCUMENT_TYPE');
        expect(response.body.message).to.include('user_document, driver_license');
      });

      it('responde 400 INVALID_DOCUMENT_TYPE cuando falta type, viene repetido o es de un comprobante', async () => {
        const sinTipo = await request(app).post(url).attach('document', FIXTURES.PDF);
        const repetido = await subir().field('type', DOCUMENT_TYPES.DRIVER_LICENSE);
        const deComprobante = await subir({ type: DOCUMENT_TYPES.DELIVERY_PROOF });

        for (const response of [sinTipo, repetido, deComprobante]) {
          await expectRejected(response, 400, 'INVALID_DOCUMENT_TYPE');
        }
      });

      it('responde 415 INVALID_FILE_TYPE cuando el archivo no es PDF, JPEG, PNG ni WebP, y registra el intento', async () => {
        const response = await subir({ archivo: FIXTURES.TXT });

        await expectRejected(response, 415, 'INVALID_FILE_TYPE');
        expect(response.body.message).to.include('text/plain').and.include('application/pdf');

        const registro = logs.registros.find(({ message }) => message.includes('INVALID_FILE_TYPE'));
        expect(registro.level).to.equal('warning');
        expect(registro.message).to.include(`415 INVALID_FILE_TYPE en POST ${url}`).and.include('text/plain');
      });

      it('responde 413 FILE_TOO_LARGE cuando el archivo supera los 5 MB', async () => {
        const response = await subir({ archivo: Buffer.alloc(UPLOAD_LIMITS.MAX_FILE_SIZE + 1, 1), opciones: PDF });

        await expectRejected(response, 413, 'FILE_TOO_LARGE');
        expect(response.body.message).to.include('5 MB');
      });

      it('responde 400 BAD_REQUEST cuando el formulario no se puede leer o trae campos de más', async () => {
        const incompleto = await request(app)
          .post(url)
          .set('Content-Type', 'multipart/form-data; boundary=limite')
          .send(
            '--limite\r\nContent-Disposition: form-data; name="document"; filename="a.pdf"\r\n' +
              'Content-Type: application/pdf\r\n\r\ncontenido sin el cierre del formulario',
          );
        let conCampos = request(app).post(url);
        for (let numero = 0; numero <= UPLOAD_LIMITS.MAX_FIELDS; numero += 1) {
          conCampos = conCampos.field(`campo${numero}`, 'valor');
        }
        const demasiados = await conCampos.attach('document', FIXTURES.PDF);
        const valorLargo = await subir({ type: 'x'.repeat(UPLOAD_LIMITS.MAX_FIELD_SIZE + 1) });

        for (const response of [incompleto, demasiados, valorLargo]) {
          await expectRejected(response, 400, 'BAD_REQUEST');
        }
      });
    });

    describe('existencia del usuario', () => {
      it('responde 404 USER_NOT_FOUND cuando el usuario no existe, y no conserva el archivo', async () => {
        const response = await request(app)
          .post(`/api/users/${UNKNOWN_ID}/documents`)
          .field('type', DOCUMENT_TYPES.USER_DOCUMENT)
          .attach('document', FIXTURES.PDF);

        await expectRejected(response, 404, 'USER_NOT_FOUND');
      });

      it('responde 400 INVALID_ID cuando el identificador no es válido', async () => {
        const response = await request(app)
          .post('/api/users/abc/documents')
          .field('type', DOCUMENT_TYPES.USER_DOCUMENT)
          .attach('document', FIXTURES.PDF);

        await expectRejected(response, 400, 'INVALID_ID');
      });

      it('al eliminar al usuario se borran también sus archivos', async () => {
        await subir();
        await subir({ type: DOCUMENT_TYPES.DRIVER_LICENSE, archivo: FIXTURES.PNG });
        expect(storedFiles()).to.have.length(2);

        const response = await request(app).delete(`/api/users/${usuario._id}`);

        expect(response.status).to.equal(200);
        expect(response.body.payload.documents).to.have.length(2);
        expect(storedFiles()).to.deep.equal([]);
      });
    });

    describe('cupo de documentos', () => {
      const MAXIMO = UPLOAD_LIMITS.MAX_USER_DOCUMENTS;

      it(`responde 409 DOCUMENT_LIMIT_REACHED cuando el usuario ya tiene ${MAXIMO} documentos`, async () => {
        for (let numero = 1; numero <= MAXIMO; numero += 1) {
          expect((await subir()).status, `carga ${numero}`).to.equal(200);
        }

        const response = await subir();

        expectError(response, 409, 'DOCUMENT_LIMIT_REACHED');
        expect(storedFiles()).to.have.length(MAXIMO);
        expect((await request(app).get(`/api/users/${usuario._id}`)).body.payload.documents).to.have.length(MAXIMO);
      });

      it('con cargas simultáneas tampoco se supera: las que sobran se rechazan y sus archivos no quedan', async () => {
        const respuestas = await Promise.all(Array.from({ length: MAXIMO + 3 }, () => subir()));

        const aceptadas = respuestas.filter((response) => response.status === 200);
        const rechazadas = respuestas.filter((response) => response.status !== 200);
        expect(aceptadas).to.have.length(MAXIMO);
        for (const response of rechazadas) expectError(response, 409, 'DOCUMENT_LIMIT_REACHED');

        const { documents } = (await request(app).get(`/api/users/${usuario._id}`)).body.payload;
        expect(documents).to.have.length(MAXIMO);
        expect(storedFiles()).to.have.members(documents.map(({ fileName }) => `documents/${fileName}`));
      });
    });

    describe('fallas al guardar', () => {
      it('responde 500 UPLOAD_ERROR si no se pueden registrar los metadatos, y borra el archivo ya guardado', async () => {
        const restaurar = replaceMethod(usersRepository, 'addDocument', async () => {
          throw new Error('conexión perdida');
        });

        try {
          const response = await subir();

          await expectRejected(response, 500, 'UPLOAD_ERROR');
          expect(response.body.message).to.equal('No fue posible guardar el archivo');
        } finally {
          restaurar();
        }

        const registro = logs.registros.find(({ level }) => level === 'error');
        expect(registro.message).to.include('500 UPLOAD_ERROR');
        expect(registro.meta.stack).to.include('Causa:').and.include('conexión perdida');
      });

      it('responde 500 UPLOAD_ERROR si el archivo no se puede pasar a su carpeta, sin dejarlo en la temporal', async () => {
        const restaurar = replaceMethod(fileStorage, 'keep', async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        });

        try {
          await expectRejected(await subir(), 500, 'UPLOAD_ERROR');
        } finally {
          restaurar();
        }
      });

      it('si el cliente corta la conexión a mitad del envío, lo que alcanzó a llegar se borra', async () => {
        const servidor = app.listen(0);
        await new Promise((resolve) => servidor.once('listening', resolve));
        const inicio =
          '--limite\r\nContent-Disposition: form-data; name="document"; filename="a.pdf"\r\n' +
          'Content-Type: application/pdf\r\n\r\n';

        try {
          const peticion = http.request({
            port: servidor.address().port,
            method: 'POST',
            path: url,
            headers: { 'Content-Type': 'multipart/form-data; boundary=limite', 'Content-Length': 1024 * 1024 },
          });
          peticion.on('error', () => {});
          // Llega el comienzo del archivo, pero nunca el resto
          peticion.write(inicio + 'x'.repeat(64 * 1024));
          expect(await waitFor(() => storedFiles().length === 1), 'archivo en recepción').to.equal(true);
          expect(storedFiles()[0]).to.match(/^tmp\//);

          peticion.destroy();

          expect(await waitFor(() => storedFiles().length === 0), 'archivo parcial borrado').to.equal(true);
        } finally {
          await new Promise((resolve) => servidor.close(resolve));
        }
      });

      it('responde 500 UPLOAD_ERROR si el servidor no puede escribir el archivo recibido', async () => {
        const temporal = path.join(UPLOADS_DIR, 'tmp');
        fs.rmSync(temporal, { recursive: true });

        try {
          await expectRejected(await subir(), 500, 'UPLOAD_ERROR');
        } finally {
          fs.mkdirSync(temporal);
        }
      });
    });
  });

  describe('POST /api/orders/:oid/proof', () => {
    let pedido;
    let url;

    const subir = (archivo = FIXTURES.PNG, opciones) => request(app).post(url).attach('proof', archivo, opciones);

    async function expectRejected(response, statusCode, code) {
      expectError(response, statusCode, code);
      expect(storedFiles(), 'archivos en el servidor').to.deep.equal([]);
      const guardado = await request(app).get(`/api/orders/${pedido._id}`);
      expect(guardado.body.payload.proof, 'comprobante del pedido').to.equal(null);
    }

    beforeEach(async () => {
      pedido = await createOrder((await createUser())._id);
      url = `/api/orders/${pedido._id}/proof`;
    });

    describe('carga correcta', () => {
      it('guarda el comprobante en uploads/proofs y registra sus metadatos en el pedido', async () => {
        const response = await subir();

        expect(response.status).to.equal(200);
        expect(response.body).to.have.all.keys('status', 'payload');
        expect(response.body.payload).to.have.all.keys(ORDER_KEYS);
        expect(response.body.payload._id).to.equal(pedido._id);

        const { proof } = response.body.payload;
        expect(proof).to.have.all.keys(DOCUMENT_KEYS);
        expect(proof).to.include({
          originalName: 'photo.png',
          mimeType: 'image/png',
          size: sizeOf(FIXTURES.PNG),
          type: 'delivery_proof',
        });
        expect(proof.fileName).to.match(GENERATED_NAME).and.match(/\.png$/);
        expect(proof.uploadedAt).to.match(ISO_DATE);

        expect(storedFiles()).to.deep.equal([`proofs/${proof.fileName}`]);
        expect(proof.path).to.equal(`${path.basename(UPLOADS_DIR)}/proofs/${proof.fileName}`);
        const guardado = fs.readFileSync(path.join(UPLOADS_DIR, 'proofs', proof.fileName));
        expect(guardado.equals(fs.readFileSync(FIXTURES.PNG))).to.equal(true);
      });

      it('el comprobante queda asociado al pedido y no cambia su estado', async () => {
        const { proof } = (await subir()).body.payload;

        const porId = await request(app).get(`/api/orders/${pedido._id}`);
        const listado = await request(app).get('/api/orders');

        expect(porId.body.payload.proof).to.deep.equal(proof);
        expect(porId.body.payload.status).to.equal(ORDER_STATUS.CREATED);
        expect(listado.body.payload[0].proof).to.deep.equal(proof);
      });

      it('un pedido nuevo todavía no tiene comprobante: proof es null', async () => {
        expect(pedido.proof).to.equal(null);
      });

      it('en la base de datos solo quedan los metadatos del comprobante', async () => {
        await subir();

        const [enLaBase] = await OrderModel.collection.find({}).toArray();
        expect(enLaBase.proof).to.have.all.keys(DOCUMENT_KEYS);
      });

      it('acepta el campo type cuando vale delivery_proof o viene vacío', async () => {
        for (const type of [DOCUMENT_TYPES.DELIVERY_PROOF, '']) {
          const response = await subir().field('type', type);

          expect(response.status, JSON.stringify(type)).to.equal(200);
          expect(response.body.payload.proof.type).to.equal('delivery_proof');
        }
      });

      it('una carga nueva reemplaza al comprobante anterior y borra su archivo', async () => {
        const primero = (await subir()).body.payload.proof;
        const response = await subir(FIXTURES.PDF);

        expect(response.status).to.equal(200);
        const segundo = response.body.payload.proof;
        expect(segundo.fileName).to.not.equal(primero.fileName);
        expect(segundo.mimeType).to.equal('application/pdf');
        expect(storedFiles()).to.deep.equal([`proofs/${segundo.fileName}`]);
      });

      it('registra en el logger el comprobante asociado al pedido', async () => {
        const { proof } = (await subir()).body.payload;

        const registro = logs.registros.find(({ message }) => message.startsWith('Comprobante asociado'));
        expect(registro.level).to.equal('info');
        expect(registro.message).to.equal(
          `Comprobante asociado al pedido ${pedido._id}: archivo ${proof.fileName} (${proof.size} bytes)`,
        );
      });
    });

    describe('validaciones', () => {
      it('responde 400 FILE_REQUIRED cuando falta el archivo', async () => {
        const sinArchivo = await request(app).post(url).field('type', DOCUMENT_TYPES.DELIVERY_PROOF);
        const sinCuerpo = await request(app).post(url);

        for (const response of [sinArchivo, sinCuerpo]) {
          await expectRejected(response, 400, 'FILE_REQUIRED');
          expect(response.body.message).to.include('campo proof');
        }
      });

      it('responde 400 UNEXPECTED_FILE_FIELD cuando el archivo viene en el campo de otro endpoint', async () => {
        const response = await request(app).post(url).attach('document', FIXTURES.PNG);

        await expectRejected(response, 400, 'UNEXPECTED_FILE_FIELD');
        expect(response.body.message).to.include('campo proof');
      });

      it('responde 400 INVALID_DOCUMENT_TYPE cuando se envía un type que no es delivery_proof', async () => {
        const response = await subir().field('type', DOCUMENT_TYPES.USER_DOCUMENT);

        await expectRejected(response, 400, 'INVALID_DOCUMENT_TYPE');
      });

      it('responde 415 INVALID_FILE_TYPE con un archivo de un tipo no permitido', async () => {
        await expectRejected(await subir(FIXTURES.TXT), 415, 'INVALID_FILE_TYPE');
      });

      it('responde 413 FILE_TOO_LARGE cuando el archivo supera los 5 MB', async () => {
        const response = await subir(Buffer.alloc(UPLOAD_LIMITS.MAX_FILE_SIZE + 1, 1), PDF);

        await expectRejected(response, 413, 'FILE_TOO_LARGE');
      });
    });

    describe('existencia y estado del pedido', () => {
      it('responde 404 ORDER_NOT_FOUND cuando el pedido no existe, y no conserva el archivo', async () => {
        const response = await request(app).post(`/api/orders/${UNKNOWN_ID}/proof`).attach('proof', FIXTURES.PNG);

        await expectRejected(response, 404, 'ORDER_NOT_FOUND');
      });

      it('responde 400 INVALID_ID cuando el identificador no es válido', async () => {
        const response = await request(app).post('/api/orders/abc/proof').attach('proof', FIXTURES.PNG);

        await expectRejected(response, 400, 'INVALID_ID');
      });

      it('responde 409 ORDER_ALREADY_CANCELLED cuando el pedido está cancelado', async () => {
        expect((await changeOrderStatus(pedido._id, ORDER_STATUS.CANCELLED)).status).to.equal(200);

        const response = await subir();

        await expectRejected(response, 409, 'ORDER_ALREADY_CANCELLED');
        expect(response.body.message).to.include('comprobante');
      });

      it('acepta el comprobante en cualquier otro estado del pedido, sin cambiarlo', async () => {
        const repartidor = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
        await request(app).post('/api/deliveries').send({ order: pedido._id, driver: repartidor._id });

        for (const estado of [ORDER_STATUS.PICKED_UP, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED]) {
          expect((await changeOrderStatus(pedido._id, estado)).status, estado).to.equal(200);
          const response = await subir();
          expect(response.status, estado).to.equal(200);
          expect(response.body.payload.status).to.equal(estado);
        }
        expect(storedFiles()).to.have.length(1);
      });
    });

    describe('fallas al guardar', () => {
      it('responde 500 UPLOAD_ERROR si no se pueden registrar los metadatos, y borra el archivo ya guardado', async () => {
        const restaurar = replaceMethod(ordersRepository, 'replaceProof', async () => {
          throw new Error('conexión perdida');
        });

        try {
          await expectRejected(await subir(), 500, 'UPLOAD_ERROR');
        } finally {
          restaurar();
        }
      });

      it('si la carga nueva falla, el pedido conserva su comprobante anterior y su archivo', async () => {
        const anterior = (await subir()).body.payload.proof;
        const restaurar = replaceMethod(ordersRepository, 'replaceProof', async () => {
          throw new Error('conexión perdida');
        });

        try {
          expectError(await subir(FIXTURES.PDF), 500, 'UPLOAD_ERROR');
        } finally {
          restaurar();
        }

        expect((await request(app).get(`/api/orders/${pedido._id}`)).body.payload.proof).to.deep.equal(anterior);
        expect(storedFiles()).to.deep.equal([`proofs/${anterior.fileName}`]);
      });

      it('si el comprobante se registra y falla la lectura final, el registro y el archivo siguen coincidiendo', async () => {
        const anterior = (await subir()).body.payload.proof;
        const leer = ordersRepository.getById.bind(ordersRepository);
        let lecturas = 0;
        // La primera lectura comprueba que el pedido existe; la segunda arma la respuesta
        const restaurar = replaceMethod(ordersRepository, 'getById', async (id) => {
          lecturas += 1;
          if (lecturas === 2) throw new Error('conexión perdida');
          return leer(id);
        });

        let response;
        try {
          response = await subir(FIXTURES.PDF);
        } finally {
          restaurar();
        }

        expect(response.status).to.equal(500);
        const { proof } = (await request(app).get(`/api/orders/${pedido._id}`)).body.payload;
        expect(proof.fileName).to.not.equal(anterior.fileName);
        expect(storedFiles()).to.deep.equal([`proofs/${proof.fileName}`]);
      });
    });
  });
});
