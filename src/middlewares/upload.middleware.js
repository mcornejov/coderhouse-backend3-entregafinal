import { randomBytes } from 'node:crypto';
import multer from 'multer';
import { UPLOAD_FIELDS, UPLOAD_LIMITS, UPLOAD_MIME_TYPES } from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { fileStorage } from '../utils/fileStorage.js';

// Configuración central de Multer: dónde se reciben los archivos, cómo se nombran, qué tipos
// y qué tamaño se aceptan, y cómo se traducen sus errores al formato de la API. Los routers
// solo usan los middlewares que este archivo exporta; ningún otro archivo importa Multer.

const ALLOWED_MIME_TYPES = Object.keys(UPLOAD_MIME_TYPES);
const MAX_FILE_SIZE_MB = UPLOAD_LIMITS.MAX_FILE_SIZE / (1024 * 1024);
const MAX_FIELD_SIZE_KB = UPLOAD_LIMITS.MAX_FIELD_SIZE / 1024;
// Forma de un tipo MIME: solo así se repite en un mensaje lo que declaró el cliente
const MIME_TYPE_PATTERN = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/;
const RANDOM_NAME_BYTES = 8;

const storage = multer.diskStorage({
  // Todo archivo se recibe en la carpeta temporal (uploads/tmp). Cuando la carga ya pasó las
  // validaciones, el service lo pasa a la carpeta de su tipo de documento (UPLOAD_FOLDERS):
  // uploads/documents, uploads/licenses o uploads/proofs. No se elige aquí porque en un
  // formulario multipart el campo `type` puede llegar después del archivo.
  destination: (req, file, callback) => callback(null, fileStorage.tempDirectory),
  // Nombre único generado por el servidor. El nombre original no se usa para escribir en el
  // disco y la extensión sale del tipo de archivo aceptado, no de lo que envió el cliente.
  filename: (req, file, callback) => {
    const unico = `${Date.now()}-${randomBytes(RANDOM_NAME_BYTES).toString('hex')}`;
    callback(null, `${unico}${UPLOAD_MIME_TYPES[file.mimetype]}`);
  },
});

/** Acepta solo los tipos de archivo permitidos. El tipo es el que declara el cliente. */
function fileFilter(req, file, callback) {
  if (Object.hasOwn(UPLOAD_MIME_TYPES, file.mimetype)) {
    callback(null, true);
    return;
  }
  const declarado = MIME_TYPE_PATTERN.test(file.mimetype) ? file.mimetype : 'desconocido';
  callback(
    new AppError(
      ERRORS.INVALID_FILE_TYPE,
      `Tipo de archivo no permitido (${declarado}). Tipos permitidos: ${ALLOWED_MIME_TYPES.join(', ')}`,
    ),
  );
}

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: UPLOAD_LIMITS.MAX_FILE_SIZE,
    fields: UPLOAD_LIMITS.MAX_FIELDS,
    fieldSize: UPLOAD_LIMITS.MAX_FIELD_SIZE,
    // No se limita la cantidad de archivos: `single` ya rechaza un segundo archivo, y ese
    // límite contaría también los campos de archivo que un formulario HTML envía vacíos
    parts: UPLOAD_LIMITS.MAX_PARTS,
  },
  // Los nombres de archivo con tildes o eñes llegan en UTF-8
  defParamCharset: 'utf8',
});

/**
 * Traduce un error ocurrido durante la carga a un error del diccionario, para que responda con
 * el formato común de la API.
 * @param {unknown} error error que entregó Multer
 * @param {string} field campo en que el endpoint espera el archivo
 * @returns {unknown} un AppError, o el mismo error si no es propio de la carga
 */
function toUploadError(error, field) {
  if (error instanceof AppError) return error;

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new AppError(
        ERRORS.FILE_TOO_LARGE,
        `El archivo supera el tamaño máximo permitido de ${MAX_FILE_SIZE_MB} MB`,
      );
    }
    if (error.code === 'LIMIT_UNEXPECTED_FILE') {
      return new AppError(
        ERRORS.UNEXPECTED_FILE_FIELD,
        `Se espera un solo archivo, en el campo ${field}`,
      );
    }
    // Demasiados campos o partes, un valor demasiado largo o un nombre de campo inválido
    return new AppError(
      ERRORS.BAD_REQUEST,
      `El formulario no es válido: admite el archivo y hasta ${UPLOAD_LIMITS.MAX_FIELDS} campos de texto de hasta ${MAX_FIELD_SIZE_KB} KB`,
      { cause: error },
    );
  }

  // El sistema de archivos no pudo guardar lo recibido (sin espacio, sin permisos, sin carpeta)
  if (typeof error?.syscall === 'string') {
    return new AppError(ERRORS.UPLOAD_ERROR, undefined, { cause: error });
  }
  // El lector de formularios no entendió el cuerpo: está incompleto o mal armado
  if (error?.constructor === Error) {
    return new AppError(ERRORS.BAD_REQUEST, 'El formulario multipart no se pudo leer', {
      cause: error,
    });
  }
  return error;
}

/**
 * Crea el middleware que recibe un archivo en el campo indicado y lo deja en `req.file`.
 * Si la petición no trae un archivo, `req.file` queda sin definir y el service responde
 * FILE_REQUIRED. Cuando la carga falla, Multer borra lo que alcanzó a escribir.
 * @param {string} field nombre del campo del formulario
 * @returns {import('express').RequestHandler}
 */
function single(field) {
  const receive = upload.single(field);
  return function uploadSingle(req, res, next) {
    receive(req, res, (error) => {
      if (error === undefined || error === null) next();
      else next(toUploadError(error, field));
    });
  };
}

/** Recibe el documento de un usuario en el campo `document`. */
export const uploadUserDocument = single(UPLOAD_FIELDS.DOCUMENT);

/** Recibe el comprobante de un pedido en el campo `proof`. */
export const uploadOrderProof = single(UPLOAD_FIELDS.PROOF);
