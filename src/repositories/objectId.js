// Formato de los identificadores de MongoDB: 24 caracteres hexadecimales.
// Es un detalle de la persistencia, por eso vive junto a los repositories.
const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

/**
 * @param {unknown} id
 * @returns {boolean} true si el valor puede ser un identificador de documento
 */
export const isObjectId = (id) => typeof id === 'string' && OBJECT_ID_PATTERN.test(id);
