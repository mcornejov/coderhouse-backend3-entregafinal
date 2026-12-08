import { faker } from '@faker-js/faker/locale/es';
import { MOCK_LIMITS, MOCK_USER_PASSWORD, USER_ROLES } from '../constants/index.js';

const EMAIL_SUFFIX_LENGTH = 6;
const COMBINING_MARKS = /[\u0300-\u036f]/g;

/** Deja un nombre apto para la parte local de un email: sin tildes, en minúsculas y con puntos. */
const toEmailPart = (texto) =>
  texto
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');

/**
 * Genera un usuario falso con la misma forma que espera el modelo de usuario.
 * La contraseña va en texto plano: quien lo guarde debe reemplazarla por su hash.
 *
 * @param {string} [role] valor de USER_ROLES; por defecto, cliente
 * @returns {{ firstName: string, lastName: string, email: string, password: string, role: string, isAvailable: boolean }}
 */
export function generateMockUser(role = USER_ROLES.USER) {
  const firstName = faker.person.firstName();
  const lastName = faker.person.lastName();
  // El sufijo aleatorio evita que dos personas con el mismo nombre choquen en el email, que es único
  const sufijo = faker.string.hexadecimal({ length: EMAIL_SUFFIX_LENGTH, casing: 'lower', prefix: '' });

  return {
    firstName,
    lastName,
    email: `${toEmailPart(firstName)}.${toEmailPart(lastName)}.${sufijo}@test.com`,
    password: MOCK_USER_PASSWORD,
    role,
    isAvailable: true,
  };
}

/**
 * Genera un repartidor falso: un usuario con rol de repartidor, disponible para tomar entregas.
 * @returns {ReturnType<typeof generateMockUser>}
 */
export const generateMockDriver = () => generateMockUser(USER_ROLES.DRIVER);

/**
 * Reparte una cantidad de usuarios entre clientes y repartidores según MOCK_LIMITS.DRIVER_RATIO.
 * El resultado se redondea: con pocos usuarios la proporción es aproximada.
 * @param {number} quantity
 * @returns {{ customers: number, drivers: number }}
 */
export function splitMockUsers(quantity) {
  const drivers = Math.round(quantity * MOCK_LIMITS.DRIVER_RATIO);
  return { customers: quantity - drivers, drivers };
}

/**
 * Genera varios usuarios falsos: clientes y repartidores, repartidos con splitMockUsers.
 * @param {number} quantity
 * @returns {Array<ReturnType<typeof generateMockUser>>} primero los clientes, luego los repartidores
 */
export function generateMockUsers(quantity) {
  const { customers, drivers } = splitMockUsers(quantity);

  return [
    ...Array.from({ length: customers }, () => generateMockUser(USER_ROLES.USER)),
    ...Array.from({ length: drivers }, () => generateMockDriver()),
  ];
}
