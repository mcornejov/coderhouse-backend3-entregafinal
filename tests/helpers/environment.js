// Resguardos del entorno de pruebas: los usa tests/setup.js antes de tocar una base de datos.

const DATABASE_NAME = /^mongodb(?:\+srv)?:\/\/[^/?#]+\/([^/?#]+)/;
// "test" como palabra completa: shipnow_test o test-shipnow, pero no latest ni contest
const TEST_WORD = /(^|[_-])test([_-]|$)/i;

/**
 * @param {unknown} name nombre de una base de datos
 * @returns {boolean} true si el nombre dice que la base es de pruebas. "test" a secas no sirve:
 *   es la base que MongoDB usa por defecto cuando la URI no trae nombre.
 */
export const isTestDatabaseName = (name) =>
  typeof name === 'string' && name.length > 'test'.length && TEST_WORD.test(name);

/**
 * La suite vacía las colecciones antes de cada grupo de tests y elimina la base al terminar:
 * solo acepta una base cuyo nombre diga que es de pruebas.
 * @param {string} uri cadena de conexión recibida en MONGODB_URI_TEST
 * @returns {string} la misma URI, si es segura
 * @throws {Error} si el nombre de la base no lleva la palabra "test"
 */
export function assertTestDatabase(uri) {
  const nombre = uri.match(DATABASE_NAME)?.[1];
  if (!isTestDatabaseName(nombre)) {
    throw new Error(
      'MONGODB_URI_TEST debe indicar una base de pruebas: su nombre tiene que llevar la palabra ' +
        '"test" separada por "_" o "-" (por ejemplo, mongodb://127.0.0.1:27017/shipnow_test). ' +
        'La suite borra todos los datos de la base que usa.',
    );
  }
  return uri;
}
