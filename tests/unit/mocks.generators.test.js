import { expect } from 'chai';
import { generateMockDriver, generateMockUser, generateMockUsers } from '../../src/mocks/users.mock.js';
import { generateMockOrder, generateMockOrders } from '../../src/mocks/orders.mock.js';
import { generateMockDelivery } from '../../src/mocks/deliveries.mock.js';
import {
  DELIVERY_PRIORITY,
  DELIVERY_STATUS,
  MOCK_USER_PASSWORD,
  ORDER_STATUS,
  USER_ROLES,
} from '../../src/constants/index.js';
import { isEmail } from '../../src/utils/validators.js';
import { UNKNOWN_ID } from '../helpers/data.js';

describe('Generadores de datos falsos (sin base de datos)', () => {
  describe('usuarios', () => {
    it('un usuario tiene todos los campos que exige el modelo y es cliente por defecto', () => {
      const usuario = generateMockUser();

      expect(usuario).to.have.all.keys(
        'firstName',
        'lastName',
        'email',
        'password',
        'role',
        'isAvailable',
      );
      expect(usuario.firstName).to.be.a('string').and.not.empty;
      expect(usuario.lastName).to.be.a('string').and.not.empty;
      expect(usuario.role).to.equal(USER_ROLES.USER);
      expect(usuario.password).to.equal(MOCK_USER_PASSWORD);
    });

    it('el email es válido aunque el nombre tenga tildes o espacios', () => {
      for (const usuario of generateMockUsers(100)) {
        expect(isEmail(usuario.email, 254), usuario.email).to.equal(true);
        expect(usuario.email).to.match(/^[a-z0-9.]+@test\.com$/);
      }
    });

    it('un repartidor es un usuario con rol de repartidor y disponible', () => {
      expect(generateMockDriver()).to.include({ role: USER_ROLES.DRIVER, isAvailable: true });
    });

    it('genera la cantidad pedida, con clientes y repartidores en la proporción definida', () => {
      const usuarios = generateMockUsers(10);
      const roles = usuarios.map((usuario) => usuario.role);

      expect(usuarios).to.have.length(10);
      expect(roles.filter((rol) => rol === USER_ROLES.USER)).to.have.length(7);
      expect(roles.filter((rol) => rol === USER_ROLES.DRIVER)).to.have.length(3);
    });

    it('con dos usuarios genera un cliente y un repartidor', () => {
      expect(generateMockUsers(2).map((usuario) => usuario.role)).to.deep.equal([
        USER_ROLES.USER,
        USER_ROLES.DRIVER,
      ]);
    });

    it('los emails no se repiten dentro de una misma tanda', () => {
      const emails = generateMockUsers(100).map((usuario) => usuario.email);
      expect(new Set(emails).size).to.equal(100);
    });
  });

  describe('pedidos', () => {
    it('un pedido pertenece al cliente indicado, nace en created y su total calza con los items', () => {
      for (let i = 0; i < 50; i += 1) {
        const pedido = generateMockOrder(UNKNOWN_ID);
        const esperado = pedido.items.reduce((suma, item) => suma + item.quantity * item.price, 0);

        expect(pedido.customer).to.equal(UNKNOWN_ID);
        expect(pedido.status).to.equal(ORDER_STATUS.CREATED);
        expect(Object.values(DELIVERY_PRIORITY)).to.include(pedido.priority);
        expect(pedido.deliveryAddress).to.be.a('string').and.not.empty;
        expect(pedido.items.length).to.be.within(1, 3);
        expect(pedido.total).to.equal(esperado);
      }
    });

    it('cada item tiene nombre, cantidad entera positiva y precio no negativo', () => {
      for (const item of generateMockOrders(30, [UNKNOWN_ID]).flatMap((pedido) => pedido.items)) {
        expect(item).to.have.all.keys('name', 'quantity', 'price');
        expect(Number.isInteger(item.quantity) && item.quantity >= 1).to.equal(true);
        expect(item.price).to.be.at.least(0);
      }
    });

    it('reparte los pedidos solo entre los clientes entregados', () => {
      const clientes = ['a', 'b', 'c'];
      const usados = new Set(generateMockOrders(60, clientes).map((pedido) => pedido.customer));

      expect([...usados].every((cliente) => clientes.includes(cliente))).to.equal(true);
      expect(usados.size).to.be.above(1);
    });
  });

  describe('entregas', () => {
    const pedido = { _id: UNKNOWN_ID, priority: DELIVERY_PRIORITY.HIGH };

    it('con repartidor queda asignada y hereda la prioridad del pedido', () => {
      expect(generateMockDelivery(pedido, 'id-repartidor')).to.deep.equal({
        order: UNKNOWN_ID,
        driver: 'id-repartidor',
        status: DELIVERY_STATUS.ASSIGNED,
        priority: DELIVERY_PRIORITY.HIGH,
      });
    });

    it('sin repartidor queda pendiente y sin conductor', () => {
      expect(generateMockDelivery(pedido)).to.include({
        driver: null,
        status: DELIVERY_STATUS.PENDING,
      });
    });
  });
});
