// Datos de prueba controlados: cada test parte de estos valores y cambia solo lo que quiere probar.

/** Identificador con formato válido que no corresponde a ningún documento. */
export const UNKNOWN_ID = '665f4d0a8f9a1b001234abcd';

export const validProduct = (cambios = {}) => ({
  name: 'Caja mediana',
  description: 'Caja de cartón de 40 x 30 x 30 cm',
  price: 1500,
  stock: 10,
  ...cambios,
});

export const validUser = (cambios = {}) => ({
  firstName: 'Camila',
  lastName: 'Torres',
  email: 'camila.torres@test.com',
  password: 'clave-segura-123',
  ...cambios,
});

export const validOrder = (customer, cambios = {}) => ({
  customer,
  items: [
    { name: 'Caja mediana', quantity: 2, price: 1500 },
    { name: 'Sobre acolchado', quantity: 1, price: 990 },
  ],
  deliveryAddress: 'Av. Providencia 1234, Santiago',
  ...cambios,
});
