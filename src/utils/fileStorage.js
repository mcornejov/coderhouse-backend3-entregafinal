import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { config, ConfigError } from '../config/env.config.js';
import {
  UPLOAD_FOLDERS,
  UPLOAD_LIMITS,
  UPLOAD_TEMP_FOLDER,
  UPLOAD_TEMP_MAX_AGE_MS,
} from '../constants/index.js';

// Código con que el sistema de archivos informa que el archivo no existe
const NOT_FOUND_CODE = 'ENOENT';
// Forma de los nombres que genera el middleware de carga (marca de tiempo, guion, hexadecimal y
// extensión): al limpiar la carpeta temporal solo se borran archivos con esa forma
const GENERATED_NAME = /^\d+-[0-9a-f]+\.\w+$/;
// Caracteres que no forman parte de un nombre de archivo: separadores de ruta, caracteres de
// control, saltos de línea Unicode y marcas que invierten el sentido del texto (con ellas un
// nombre puede mostrarse con otra extensión)
const PATH_SEPARATORS = /[\\/]/;
const UNSAFE_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/gu;
const HALF_CHARACTER_AT_END = /[\uD800-\uDBFF]$/;

/**
 * Deja el nombre original de un archivo apto para guardarlo como dato: sin carpetas, sin
 * caracteres de control y con un largo acotado. Nunca se usa para escribir en el disco.
 * @param {unknown} nombre nombre que declaró el cliente
 * @returns {string}
 */
export function cleanOriginalName(nombre) {
  const limpio = String(nombre ?? '')
    .split(PATH_SEPARATORS)
    .at(-1)
    .replace(UNSAFE_CHARACTERS, '')
    .trim()
    .slice(0, UPLOAD_LIMITS.ORIGINAL_NAME_MAX_LENGTH)
    // El corte puede caer en medio de un carácter de dos unidades (un emoji): su mitad se descarta
    .replace(HALF_CHARACTER_AT_END, '');
  return limpio || 'archivo';
}

/**
 * Almacenamiento de los archivos subidos. Es el único módulo que mueve o borra archivos de la
 * carpeta de cargas: los services lo usan sin conocer rutas ni el sistema de archivos.
 *
 * Estructura que mantiene dentro de `root`:
 *   tmp/        archivos recién recibidos, mientras se valida su carga
 *   documents/  documentos de usuario
 *   licenses/   licencias de conducir
 *   proofs/     comprobantes de entrega
 *
 * @param {{ root: string }} opciones `root`: carpeta de cargas; si es relativa, se resuelve una
 *   sola vez, desde el directorio en que se inició el proceso
 * @throws {ConfigError} si la carpeta no se puede crear o preparar
 */
export function createFileStorage({ root }) {
  const absoluteRoot = path.resolve(root);
  const tempDirectory = path.join(absoluteRoot, UPLOAD_TEMP_FOLDER);
  // Nombre de la carpeta de cargas: con él empieza la ruta que se guarda de cada archivo
  const rootName = path.basename(absoluteRoot);

  try {
    // Las carpetas se crean al iniciar: una carpeta de cargas nueva queda lista para usarse
    for (const carpeta of [UPLOAD_TEMP_FOLDER, ...Object.values(UPLOAD_FOLDERS)]) {
      mkdirSync(path.join(absoluteRoot, carpeta), { recursive: true });
    }
    // Lo que lleva tiempo en la carpeta temporal es de cargas que un cierre abrupto dejó a
    // medias. Lo reciente no se toca: puede ser la carga en curso de otra instancia
    const limite = Date.now() - UPLOAD_TEMP_MAX_AGE_MS;
    for (const resto of readdirSync(tempDirectory)) {
      if (!GENERATED_NAME.test(resto)) continue;
      const ruta = path.join(tempDirectory, resto);
      const datos = statSync(ruta, { throwIfNoEntry: false });
      if (datos && datos.mtimeMs < limite) rmSync(ruta, { force: true });
    }
  } catch (error) {
    throw new ConfigError(
      `No fue posible preparar la carpeta de cargas "${root}" (UPLOADS_DIR): ${error.message}`,
    );
  }

  /** Ubicación de un archivo guardado, o null si sus metadatos no describen uno. */
  const locate = (document) => {
    const carpeta = Object.hasOwn(UPLOAD_FOLDERS, document?.type) ? UPLOAD_FOLDERS[document.type] : null;
    const nombre = document?.fileName;
    if (!carpeta || typeof nombre !== 'string' || !nombre || nombre !== path.basename(nombre)) return null;
    return path.join(absoluteRoot, carpeta, nombre);
  };

  return {
    /** Carpeta donde el middleware de carga deja cada archivo recién recibido. */
    tempDirectory,

    /**
     * Pasa un archivo recibido a la carpeta de su tipo de documento y devuelve sus metadatos,
     * que es lo único que se guarda en la base de datos.
     * @param {{ path: string, filename: string, originalname: string, mimetype: string, size: number }} file
     *   archivo tal como lo entrega Multer
     * @param {string} type valor de DOCUMENT_TYPES
     * @returns {Promise<{ originalName: string, fileName: string, path: string, mimeType: string,
     *   size: number, type: string, uploadedAt: Date }>}
     */
    async keep(file, type) {
      const carpeta = UPLOAD_FOLDERS[type];
      await rename(file.path, path.join(absoluteRoot, carpeta, file.filename));

      return {
        originalName: cleanOriginalName(file.originalname),
        fileName: file.filename,
        // Ruta desde la carpeta de cargas, con "/" en cualquier sistema. No incluye dónde está
        // esa carpeta en el servidor: es un dato que las respuestas de la API no deben mostrar.
        path: [rootName, carpeta, file.filename].join('/'),
        mimeType: file.mimetype,
        size: file.size,
        type,
        uploadedAt: new Date(),
      };
    },

    /**
     * Borra un archivo recibido que sigue en la carpeta temporal. Si ya no está ahí (porque se
     * movió a su carpeta o porque Multer lo borró), no hace nada.
     * @param {{ path?: string }|undefined} file archivo tal como lo entrega Multer
     * @returns {Promise<void>}
     */
    async discard(file) {
      if (typeof file?.path !== 'string') return;
      await unlink(file.path).catch(() => {});
    },

    /**
     * Borra un archivo guardado. Lo ubica por su tipo de documento y su nombre generado, dentro
     * de la carpeta de cargas: nunca borra una ruta que venga escrita en los datos.
     * @param {{ type?: string, fileName?: string }} document metadatos del archivo
     * @returns {Promise<boolean>} false si el archivo existe y no se pudo borrar, o si los
     *   metadatos no describen un archivo de la carpeta de cargas
     */
    async remove(document) {
      const ruta = locate(document);
      if (!ruta) return false;
      try {
        await unlink(ruta);
        return true;
      } catch (error) {
        return error?.code === NOT_FOUND_CODE;
      }
    },
  };
}

/** Almacenamiento de la aplicación, en la carpeta configurada con UPLOADS_DIR. */
export const fileStorage = createFileStorage({ root: config.uploadsDir });
