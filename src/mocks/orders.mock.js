import { faker } from '@faker-js/faker/locale/es';
import { DELIVERY_PRIORITY, ORDER_STATUS } from '../constants/index.js';
import { calculateOrderTotal } from '../utils/orders.js';

// Tipos de bulto que despacha una empresa de logística
const PACKAGE_NAMES = Object.freeze([
  'Sobre de documentos',
  'Paquete pequeño',
  'Paquete mediano',
  'Paquete grande',
  'Caja frágil',
  'Tubo de planos',
]);
const MAX_ITEMS_PER_ORDER = 3;
const MAX_QUANTITY_PER_ITEM = 5;
const PRICE_RANGE = Object.freeze({ min: 500, max: 20000, multipleOf: 10 });

const generateMockItem = () => ({
  name: faker.helpers.arrayElement(PACKAGE_NAMES),
  quantity: faker.number.int({ min: 1, max: MAX_QUANTITY_PER_ITEM }),
  price: faker.number.int(PRICE_RANGE),
});

/**
 * Genera un pedido falso con la misma forma que espera el modelo de pedido.
 * Todo pedido nace en estado `created`; el total se calcula a partir de sus items.
 *
 * @param {unknown} customerId identificador del usuario dueño del pedido
 * @returns {{ customer: unknown, items: object[], deliveryAddress: string, total: number, status: string, priority: string }}
 */
export function generateMockOrder(customerId) {
  const items = Array.from(
    { length: faker.number.int({ min: 1, max: MAX_ITEMS_PER_ORDER }) },
    generateMockItem,
  );

  return {
    customer: customerId,
    items,
    deliveryAddress: `${faker.location.streetAddress()}, ${faker.location.city()}`,
    total: calculateOrderTotal(items),
    status: ORDER_STATUS.CREATED,
    priority: faker.helpers.arrayElement(Object.values(DELIVERY_PRIORITY)),
  };
}

/**
 * Genera varios pedidos falsos repartidos al azar entre los clientes indicados.
 * @param {number} quantity
 * @param {unknown[]} customerIds identificadores de los clientes disponibles (al menos uno)
 * @returns {Array<ReturnType<typeof generateMockOrder>>}
 */
export const generateMockOrders = (quantity, customerIds) =>
  Array.from({ length: quantity }, () =>
    generateMockOrder(faker.helpers.arrayElement(customerIds)),
  );
