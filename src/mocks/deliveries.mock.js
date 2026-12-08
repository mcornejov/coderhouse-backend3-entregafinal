import { DELIVERY_STATUS } from '../constants/index.js';

/**
 * Genera la entrega falsa de un pedido, con la forma que espera el modelo de entrega.
 * Con repartidor queda asignada; sin repartidor, pendiente. Hereda la prioridad del pedido.
 *
 * @param {{ _id: unknown, priority: string }} order pedido al que pertenece la entrega
 * @param {unknown} [driverId] identificador del repartidor, si hay uno disponible
 * @returns {{ order: unknown, driver: unknown, status: string, priority: string }}
 */
export function generateMockDelivery(order, driverId = null) {
  return {
    order: order._id,
    driver: driverId,
    status: driverId ? DELIVERY_STATUS.ASSIGNED : DELIVERY_STATUS.PENDING,
    priority: order.priority,
  };
}
