import mongoose from 'mongoose';
import { DOCUMENT_TYPES, UPLOAD_LIMITS, UPLOAD_MIME_TYPES } from '../constants/index.js';

// Metadatos de un archivo subido. El archivo queda en la carpeta de cargas del servidor: en la
// base solo se guarda esta referencia, dentro de la entidad a la que pertenece.
export const documentSchema = new mongoose.Schema(
  {
    // Nombre que tenía el archivo en el equipo de quien lo subió
    originalName: {
      type: String,
      required: true,
      maxlength: UPLOAD_LIMITS.ORIGINAL_NAME_MAX_LENGTH,
    },
    // Nombre con que quedó guardado en el servidor
    fileName: { type: String, required: true },
    // Ruta del archivo en el servidor
    path: { type: String, required: true },
    mimeType: { type: String, required: true, enum: Object.keys(UPLOAD_MIME_TYPES) },
    // Tamaño en bytes
    size: { type: Number, required: true, min: 1, max: UPLOAD_LIMITS.MAX_FILE_SIZE },
    // Tipo de documento
    type: { type: String, required: true, enum: Object.values(DOCUMENT_TYPES) },
    uploadedAt: { type: Date, required: true },
  },
  { _id: false },
);
