import { faker } from '@faker-js/faker/locale/es';

/**
 * Identificador falso con el formato de los de la base de datos.
 * Solo para las vistas previas: no corresponde a ningún documento guardado.
 * @returns {string}
 */
export const generateMockId = () => faker.database.mongodbObjectId();
