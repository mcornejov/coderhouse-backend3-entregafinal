// Comprobaciones de tipo reutilizables. No conocen el dominio: las reglas de negocio
// que las combinan viven en los services.

/** @returns {boolean} true si es un objeto literal (no null, no arreglo). */
export const isPlainObject = (valor) =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/** @returns {boolean} true si es un texto cuyo largo, sin espacios en los extremos, está en el rango. */
export const isTextBetween = (valor, min, max) =>
  typeof valor === 'string' && valor.trim().length >= min && valor.trim().length <= max;

/** @returns {boolean} true si el texto tiene al menos una letra o un dígito (no solo signos o espacios). */
export const hasLetterOrDigit = (valor) => typeof valor === 'string' && /[\p{L}\p{N}]/u.test(valor);

/** @returns {boolean} true si es un número finito mayor o igual a cero. */
export const isNonNegativeNumber = (valor) =>
  typeof valor === 'number' && Number.isFinite(valor) && valor >= 0;

/** @returns {boolean} true si es un entero mayor o igual a cero. */
export const isNonNegativeInteger = (valor) => Number.isSafeInteger(valor) && valor >= 0;

// Cada parte del dominio excluye el punto: así el patrón no tiene dos formas de leer el mismo
// texto y su costo es lineal, incluso con entradas hechas para hacerlo lento.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/**
 * @param {unknown} valor
 * @param {number} maxLength largo máximo admitido; se comprueba antes de evaluar el patrón
 * @returns {boolean} true si el texto tiene forma de email y no supera el largo máximo
 */
export const isEmail = (valor, maxLength) =>
  typeof valor === 'string' && valor.length <= maxLength && EMAIL_PATTERN.test(valor);

/**
 * Copia solo los campos permitidos que vengan definidos en el origen.
 * Lo que el cliente envíe de más se descarta en vez de llegar a la base de datos.
 * @param {object} origen
 * @param {readonly string[]} campos
 * @returns {object}
 */
export const pickDefined = (origen, campos) =>
  Object.fromEntries(
    campos.filter((campo) => origen[campo] !== undefined).map((campo) => [campo, origen[campo]]),
  );
