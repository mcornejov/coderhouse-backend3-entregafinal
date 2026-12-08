import { expect } from 'chai';
import { DocumentsService } from '../../src/services/documents.service.js';
import { AppError } from '../../src/errors/index.js';
import { DOCUMENT_TYPES } from '../../src/constants/index.js';

const FILE = Object.freeze({ path: 'uploads/tmp/1-abc.pdf', filename: '1-abc.pdf', size: 120 });
const DOCUMENT = Object.freeze({
  fileName: '1-abc.pdf',
  path: 'uploads/documents/1-abc.pdf',
  type: DOCUMENT_TYPES.USER_DOCUMENT,
  size: 120,
});

/** Almacenamiento simulado: anota lo que se le pide y responde lo que cada test necesita. */
function fakeStorage({ keep = async () => DOCUMENT, remove = async () => true } = {}) {
  const llamadas = { keep: [], discard: [], remove: [] };
  return {
    llamadas,
    keep: async (file, type) => {
      llamadas.keep.push([file, type]);
      return keep(file, type);
    },
    discard: async (file) => {
      llamadas.discard.push(file);
    },
    remove: async (document) => {
      llamadas.remove.push(document);
      return remove(document);
    },
  };
}

function fakeLogger() {
  const avisos = [];
  return { avisos, warning: (mensaje) => avisos.push(mensaje) };
}

async function errorDe(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('DocumentsService: lo común a todas las cargas de archivos', () => {
  describe('assertReceived', () => {
    const service = new DocumentsService({ storage: fakeStorage(), logger: fakeLogger() });

    it('acepta un archivo con contenido', () => {
      expect(() => service.assertReceived(FILE, 'document')).to.not.throw();
    });

    it('lanza FILE_REQUIRED, nombrando el campo, cuando no hay archivo', () => {
      for (const file of [undefined, null]) {
        expect(() => service.assertReceived(file, 'proof'))
          .to.throw(AppError, 'campo proof')
          .that.includes({ code: 'FILE_REQUIRED', statusCode: 400 });
      }
    });

    it('lanza FILE_REQUIRED cuando el archivo está vacío', () => {
      expect(() => service.assertReceived({ ...FILE, size: 0 }, 'document'))
        .to.throw(AppError, 'vacío')
        .that.includes({ code: 'FILE_REQUIRED' });
    });
  });

  describe('store', () => {
    it('guarda el archivo, registra sus metadatos y devuelve ambos resultados', async () => {
      const storage = fakeStorage();
      const service = new DocumentsService({ storage, logger: fakeLogger() });
      const recibidos = [];

      const guardado = await service.store(FILE, DOCUMENT_TYPES.USER_DOCUMENT, async (documento) => {
        recibidos.push(documento);
        return { _id: 'usuario' };
      });

      expect(storage.llamadas.keep).to.deep.equal([[FILE, 'user_document']]);
      expect(recibidos).to.deep.equal([DOCUMENT]);
      expect(guardado).to.deep.equal({ document: DOCUMENT, result: { _id: 'usuario' } });
      expect(storage.llamadas.remove).to.deep.equal([]);
    });

    it('si el archivo no se puede guardar, lanza UPLOAD_ERROR con la causa y no intenta registrarlo', async () => {
      const causa = new Error('ENOSPC');
      const storage = fakeStorage({
        keep: async () => {
          throw causa;
        },
      });
      const service = new DocumentsService({ storage, logger: fakeLogger() });
      let registros = 0;

      const error = await errorDe(service.store(FILE, DOCUMENT_TYPES.USER_DOCUMENT, async () => (registros += 1)));

      expect(error).to.be.an.instanceOf(AppError).that.includes({ code: 'UPLOAD_ERROR', statusCode: 500 });
      expect(error.cause).to.equal(causa);
      expect(registros).to.equal(0);
      expect(storage.llamadas.remove).to.deep.equal([]);
    });

    it('si el registro falla, borra el archivo ya guardado y lanza UPLOAD_ERROR con la causa', async () => {
      const causa = new Error('conexión perdida');
      const storage = fakeStorage();
      const service = new DocumentsService({ storage, logger: fakeLogger() });

      const error = await errorDe(
        service.store(FILE, DOCUMENT_TYPES.DELIVERY_PROOF, async () => {
          throw causa;
        }),
      );

      expect(error).to.be.an.instanceOf(AppError).that.includes({ code: 'UPLOAD_ERROR' });
      expect(error.cause).to.equal(causa);
      expect(storage.llamadas.remove).to.deep.equal([DOCUMENT]);
    });

    it('si la entidad ya no admite el registro (null), borra el archivo y devuelve null', async () => {
      const storage = fakeStorage();
      const service = new DocumentsService({ storage, logger: fakeLogger() });

      const guardado = await service.store(FILE, DOCUMENT_TYPES.USER_DOCUMENT, async () => null);

      expect(guardado).to.equal(null);
      expect(storage.llamadas.remove).to.deep.equal([DOCUMENT]);
    });
  });

  describe('discard y remove', () => {
    it('discard delega en el almacenamiento', async () => {
      const storage = fakeStorage();
      await new DocumentsService({ storage, logger: fakeLogger() }).discard(FILE);

      expect(storage.llamadas.discard).to.deep.equal([FILE]);
    });

    it('remove borra cada archivo y no registra nada cuando todo sale bien', async () => {
      const storage = fakeStorage();
      const logger = fakeLogger();
      const service = new DocumentsService({ storage, logger });

      const documentos = [
        { ...DOCUMENT, fileName: 'a.pdf', path: 'uploads/documents/a.pdf' },
        { ...DOCUMENT, fileName: 'b.png', path: 'uploads/documents/b.png' },
      ];

      await service.remove(documentos);
      await service.remove();

      expect(storage.llamadas.remove).to.deep.equal(documentos);
      expect(logger.avisos).to.deep.equal([]);
    });

    it('remove registra un warning por cada archivo que no pudo borrar y sigue con los demás', async () => {
      const storage = fakeStorage({ remove: async ({ fileName }) => fileName !== 'bloqueado.pdf' });
      const logger = fakeLogger();

      await new DocumentsService({ storage, logger }).remove([
        { ...DOCUMENT, fileName: 'bloqueado.pdf', path: 'uploads/documents/bloqueado.pdf' },
        { ...DOCUMENT, fileName: 'libre.pdf', path: 'uploads/documents/libre.pdf' },
      ]);

      expect(storage.llamadas.remove).to.have.length(2);
      expect(logger.avisos).to.deep.equal(['No se pudo eliminar el archivo uploads/documents/bloqueado.pdf']);
    });
  });
});
