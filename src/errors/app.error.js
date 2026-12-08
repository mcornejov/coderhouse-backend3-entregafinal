/**
 * Error personalizado de la aplicación: representa un problema previsto, definido en el
 * diccionario de errores. No depende de Express: los services y repositories lo lanzan y el
 * middleware global decide cómo responder.
 */
export class AppError extends Error {
  /**
   * @param {import('./dictionary.js').ErrorDefinition} definition entrada del diccionario ERRORS
   * @param {string} [message] mensaje específico del caso; si se omite se usa el del diccionario
   * @param {{ cause?: unknown, details?: unknown }} [options]
   *   `cause`: error original, para el registro del servidor.
   *   `details`: información adicional para quien desarrolla; solo se responde en desarrollo.
   */
  constructor(definition, message, { cause, details } = {}) {
    super(message ?? definition.message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.code = definition.code;
    this.statusCode = definition.statusCode;
    if (details !== undefined) this.details = details;
    // Deja el stack trace a partir de quien lanzó el error, sin la línea de este constructor
    Error.captureStackTrace?.(this, AppError);
  }
}
