const CENTS = 100;

/**
 * Total de un pedido: suma de cantidad por precio de cada item, redondeada a dos decimales
 * para no arrastrar el error de la suma en coma flotante (3 × 0,1 daría 0,30000000000000004).
 * Función pura, sin dependencias.
 * @param {Array<{ quantity: number, price: number }>} items
 * @returns {number}
 */
export const calculateOrderTotal = (items) => {
  const total = items.reduce((suma, item) => suma + item.quantity * item.price, 0);
  return Math.round(total * CENTS) / CENTS;
};
