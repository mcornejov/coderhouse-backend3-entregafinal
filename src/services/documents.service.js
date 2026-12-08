import { AppError, ERRORS } from '../errors/index.js';
import { fileStorage } from '../utils/fileStorage.js';
import { logger as appLogger } from '../utils/logger.js';

/**
 * Lo que tienen en común todas las cargas de archivos: comprobar que el archivo llegó, dejarlo
 * guardado junto con el registro de sus metadatos y no dejar archivos sin dueño cuando algo
 * falla. Los services de cada entidad deciden qué se puede cargar y dónde se registra.
 * No conoce Express ni Mongoose.
 */
export class DocumentsService {
  #storage;
  #logger;

  /**
   * @param {{ storage: object, logger?: object }} dependencias
   *   `storage`: objeto con la interfaz de createFileStorage (keep, discard, remove).
   *   `logger`: destino del registro de eventos; por defecto, el logger de la aplicación.
   */
  constructor({ storage, logger = appLogger }) {
    this.#storage = storage;
    this.#logger = logger;
  }

  /**
   * @param {object|undefined} file archivo que dejó el middleware de carga en la petición
   * @param {string} field campo del formulario en que se espera el archivo
   * @throws {AppError} FILE_REQUIRED si la petición no trae un archivo o el archivo está vacío
   */
  assertReceived(file, field) {
    if (!file) {
      throw new AppError(
        ERRORS.FILE_REQUIRED,
        `Falta el archivo: se envía en el campo ${field} de un formulario multipart/form-data`,
      );
    }
    if (file.size === 0) throw new AppError(ERRORS.FILE_REQUIRED, 'El archivo enviado está vacío');
  }

  /**
   * Guarda un archivo recibido en la carpeta de su tipo de documento y registra sus metadatos
   * con `persist`. El archivo solo queda en el servidor si sus metadatos quedaron registrados.
   *
   * @param {object} file archivo recibido, todavía en la carpeta temporal
   * @param {string} type valor de DOCUMENT_TYPES
   * @param {(document: object) => Promise<unknown>} persist registra los metadatos en la entidad;
   *   devuelve null si la entidad ya no admite el registro
   * @returns {Promise<{ document: object, result: unknown }|null>} los metadatos y lo que devolvió
   *   `persist`, o null si `persist` devolvió null (el archivo ya se eliminó)
   * @throws {AppError} UPLOAD_ERROR si no se pudo guardar el archivo o registrar sus metadatos
   */
  async store(file, type, persist) {
    let document;
    try {
      document = await this.#storage.keep(file, type);
      const result = await persist(document);
      if (result) return { document, result };
    } catch (error) {
      // El archivo no puede quedar guardado sin su registro en la base
      if (document) await this.remove([document]);
      throw new AppError(ERRORS.UPLOAD_ERROR, undefined, { cause: error });
    }
    await this.remove([document]);
    return null;
  }

  /**
   * Borra un archivo recibido cuya carga se rechazó. Si ya quedó guardado, no hace nada.
   * @param {object|undefined} file
   * @returns {Promise<void>}
   */
  async discard(file) {
    await this.#storage.discard(file);
  }

  /**
   * Borra del servidor los archivos de documentos que ya no pertenecen a ninguna entidad. La
   * operación que los dejó sin dueño ya se completó, así que una falla aquí solo se registra.
   * @param {Array<{ type: string, fileName: string, path: string }>} [documents] metadatos de
   *   los archivos
   * @returns {Promise<void>}
   */
  async remove(documents = []) {
    for (const document of documents) {
      if (!(await this.#storage.remove(document))) {
        this.#logger.warning(`No se pudo eliminar el archivo ${document.path}`);
      }
    }
  }
}

export const documentsService = new DocumentsService({ storage: fileStorage });
