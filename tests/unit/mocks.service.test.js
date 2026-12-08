import { expect } from 'chai';
import { MocksService } from '../../src/services/mocks.service.js';
import { DELIVERY_STATUS, MOCK_LIMITS, ORDER_STATUS, USER_ROLES } from '../../src/constants/index.js';

// Repositories simulados en memoria: el service se prueba sin base de datos.
// `registro` anota el orden de las escrituras.
function fakeRepositories({
  clientes = [],
  repartidores = [],
  fallaAlInsertar = false,
  fallaAlInsertarEntregas = false,
} = {}) {
  const registro = [];
  let siguienteId = 1;
  const conId = (documentos, prefijo) =>
    documentos.map((documento) => ({ _id: `${prefijo}-${siguienteId++}`, ...documento }));

  return {
    registro,
    usersRepository: {
      collectionName: 'users',
      getAll: async () => clientes,
      insertMany: async (usuarios) => {
        if (fallaAlInsertar) throw new Error('conexión perdida');
        registro.push(['users.insertMany', usuarios]);
        const creados = conId(usuarios, 'u');
        repartidores.push(...creados.filter((usuario) => usuario.role === USER_ROLES.DRIVER));
        return creados;
      },
      reserveAvailableByRole: async (role, limit) => {
        const reservados = repartidores.splice(0, limit);
        registro.push(['users.reserve', reservados.map((repartidor) => repartidor._id)]);
        return reservados;
      },
      setAvailability: async (ids, isAvailable) => registro.push(['users.setAvailability', ids, isAvailable]),
    },
    ordersRepository: {
      collectionName: 'orders',
      insertMany: async (pedidos) => {
        registro.push(['orders.insertMany', pedidos]);
        return conId(pedidos, 'o');
      },
      setStatus: async (ids, status) => registro.push(['orders.setStatus', ids, status]),
    },
    deliveriesRepository: {
      collectionName: 'deliveries',
      insertMany: async (entregas) => {
        if (fallaAlInsertarEntregas) throw new Error('conexión perdida');
        registro.push(['deliveries.insertMany', entregas]);
        return conId(entregas, 'd');
      },
    },
  };
}

const hashPassword = async (password) => `hash(${password})`;
const crearService = (repositories, logger) => new MocksService(repositories, { hashPassword, logger });

/** Logger simulado: guarda cada registro con su nivel. */
function crearLoggerEspia() {
  const registros = [];
  const nivel = (level) => (message) => registros.push({ level, message });
  return { registros, debug: nivel('debug'), info: nivel('info'), warning: nivel('warning') };
}

async function capturar(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  throw new Error('Se esperaba un error y la operación terminó bien');
}

describe('MocksService (sin base de datos)', () => {
  describe('vistas previas', () => {
    it('no escriben en ningún repository', () => {
      const repositories = fakeRepositories();
      const service = crearService(repositories);

      service.previewUsers('5');
      service.previewDrivers('5');
      service.previewOrders('5');
      service.previewDeliveries('5');

      expect(repositories.registro).to.have.length(0);
    });

    it('sin qty generan la cantidad por defecto', () => {
      const service = crearService(fakeRepositories());

      expect(service.previewUsers()).to.have.length(MOCK_LIMITS.DEFAULT_QUANTITY);
      expect(service.previewDrivers()).to.have.length(MOCK_LIMITS.DEFAULT_QUANTITY);
      expect(service.previewOrders()).to.have.length(MOCK_LIMITS.DEFAULT_QUANTITY);
      expect(service.previewDeliveries()).to.have.length(MOCK_LIMITS.DEFAULT_QUANTITY);
    });

    it('la vista previa de repartidores solo trae repartidores, sin contraseña', () => {
      const repartidores = crearService(fakeRepositories()).previewDrivers('8');

      expect(repartidores).to.have.length(8);
      for (const repartidor of repartidores) {
        expect(repartidor.role).to.equal(USER_ROLES.DRIVER);
        expect(repartidor).to.not.have.property('password');
      }
    });

    it('cada pedido de la vista previa tiene su propio cliente inventado', () => {
      const clientes = crearService(fakeRepositories())
        .previewOrders('20')
        .map((pedido) => pedido.customer);

      expect(new Set(clientes).size).to.equal(20);
    });

    it('los usuarios de la vista previa no traen contraseña', () => {
      const usuarios = crearService(fakeRepositories()).previewUsers('10');

      expect(usuarios).to.have.length(10);
      for (const usuario of usuarios) {
        expect(usuario).to.not.have.property('password');
      }
    });

    it('las entregas de la vista previa combinan asignadas con repartidor y pendientes sin él', () => {
      const entregas = crearService(fakeRepositories()).previewDeliveries('10');

      for (const entrega of entregas) {
        const asignada = entrega.status === DELIVERY_STATUS.ASSIGNED;
        expect(asignada ? entrega.driver !== null : entrega.driver === null).to.equal(true);
      }
      expect(entregas.filter((entrega) => entrega.driver !== null)).to.have.length(3);
    });

    it('rechazan un qty inválido con INVALID_MOCK_AMOUNT', () => {
      const service = crearService(fakeRepositories());
      const invalidos = ['0', '-1', '101', '2.5', 'muchos', '', ' 5', '1e2', ['1', '2'], 5];

      for (const qty of invalidos) {
        expect(() => service.previewUsers(qty), JSON.stringify(qty))
          .to.throw()
          .with.property('code', 'INVALID_MOCK_AMOUNT');
      }
    });
  });

  describe('seedUsers', () => {
    it('inserta la cantidad pedida con la contraseña hasheada y resume la carga', async () => {
      const repositories = fakeRepositories();
      const resumen = await crearService(repositories).seedUsers('10');

      const [, usuarios] = repositories.registro[0];
      expect(resumen).to.deep.equal({ insertados: 10, coleccion: 'users' });
      expect(usuarios).to.have.length(10);
      expect(usuarios.every((usuario) => usuario.password === 'hash(coder123)')).to.equal(true);
    });

    it('exige qty: una operación que escribe no asume una cantidad por defecto', async () => {
      const repositories = fakeRepositories();
      const error = await capturar(crearService(repositories).seedUsers(undefined));

      expect(error.code).to.equal('INVALID_MOCK_AMOUNT');
      expect(repositories.registro).to.have.length(0);
    });

    it('convierte una falla de la base en MOCK_GENERATION_ERROR y conserva la causa', async () => {
      const error = await capturar(
        crearService(fakeRepositories({ fallaAlInsertar: true })).seedUsers('3'),
      );

      expect(error.code).to.equal('MOCK_GENERATION_ERROR');
      expect(error.statusCode).to.equal(500);
      expect(error.cause.message).to.equal('conexión perdida');
    });
  });

  describe('generateData', () => {
    it('inserta en orden: usuarios, pedidos y entregas, reservando antes a los repartidores', async () => {
      const repositories = fakeRepositories();
      await crearService(repositories).generateData({ users: 10, orders: 6, deliveries: 4 });

      expect(repositories.registro.map(([operacion]) => operacion)).to.deep.equal([
        'users.insertMany',
        'orders.insertMany',
        'users.reserve',
        'deliveries.insertMany',
        'orders.setStatus',
      ]);
    });

    it('si falla la creación de entregas, libera a los repartidores que había reservado', async () => {
      const repositories = fakeRepositories({ fallaAlInsertarEntregas: true });
      const error = await capturar(
        crearService(repositories).generateData({ users: 10, orders: 5, deliveries: 5 }),
      );

      const reservados = repositories.registro.find(([op]) => op === 'users.reserve')[1];
      const liberacion = repositories.registro.find(([op]) => op === 'users.setAvailability');

      expect(error.code).to.equal('MOCK_GENERATION_ERROR');
      expect(reservados).to.have.length(3);
      expect(liberacion.slice(1)).to.deep.equal([reservados, true]);
    });

    it('una falla al consultar los clientes existentes también es MOCK_GENERATION_ERROR', async () => {
      const repositories = fakeRepositories();
      repositories.usersRepository.getAll = async () => {
        throw new Error('conexión perdida');
      };
      const error = await capturar(crearService(repositories).generateData({ orders: 2 }));

      expect(error.code).to.equal('MOCK_GENERATION_ERROR');
      expect(error.cause.message).to.equal('conexión perdida');
      expect(repositories.registro).to.have.length(0);
    });

    it('resume cuántos documentos insertó en cada colección', async () => {
      const resumen = await crearService(fakeRepositories()).generateData({
        users: 10,
        orders: 6,
        deliveries: 4,
      });

      expect(resumen).to.deep.equal([
        { insertados: 10, coleccion: 'users' },
        { insertados: 6, coleccion: 'orders' },
        { insertados: 4, coleccion: 'deliveries' },
      ]);
    });

    it('los pedidos pertenecen a clientes de la carga, nunca a repartidores', async () => {
      const repositories = fakeRepositories();
      await crearService(repositories).generateData({ users: 10, orders: 20 });

      const pedidos = repositories.registro.find(([op]) => op === 'orders.insertMany')[1];
      expect(pedidos.every((pedido) => /^u-[1-7]$/.test(pedido.customer))).to.equal(true);
    });

    it('cada entrega apunta a un pedido distinto de la misma carga', async () => {
      const repositories = fakeRepositories();
      await crearService(repositories).generateData({ users: 10, orders: 6, deliveries: 4 });

      const entregas = repositories.registro.find(([op]) => op === 'deliveries.insertMany')[1];
      const pedidos = entregas.map((entrega) => entrega.order);
      expect(new Set(pedidos).size).to.equal(4);
      expect(pedidos.every((id) => id.startsWith('o-'))).to.equal(true);
    });

    it('asigna un repartidor por entrega mientras haya; el resto queda pendiente', async () => {
      const repositories = fakeRepositories();
      // 10 usuarios → 3 repartidores; 5 entregas → 3 asignadas y 2 pendientes
      await crearService(repositories).generateData({ users: 10, orders: 5, deliveries: 5 });

      const entregas = repositories.registro.find(([op]) => op === 'deliveries.insertMany')[1];
      const asignadas = entregas.filter((entrega) => entrega.status === DELIVERY_STATUS.ASSIGNED);
      const pendientes = entregas.filter((entrega) => entrega.status === DELIVERY_STATUS.PENDING);

      expect(asignadas).to.have.length(3);
      expect(new Set(asignadas.map((entrega) => entrega.driver)).size).to.equal(3);
      expect(pendientes).to.have.length(2);
      expect(pendientes.every((entrega) => entrega.driver === null)).to.equal(true);
    });

    it('reserva un repartidor por entrega asignada y pasa sus pedidos a assigned', async () => {
      const repositories = fakeRepositories();
      await crearService(repositories).generateData({ users: 10, orders: 5, deliveries: 5 });

      const reserva = repositories.registro.find(([op]) => op === 'users.reserve');
      const estado = repositories.registro.find(([op]) => op === 'orders.setStatus');

      expect(reserva[1]).to.have.length(3);
      expect(estado[1]).to.have.length(3);
      expect(estado[2]).to.deep.equal({ from: ORDER_STATUS.CREATED, to: ORDER_STATUS.ASSIGNED });
    });

    it('sin repartidores todas las entregas quedan pendientes y no cambia ningún estado', async () => {
      const repositories = fakeRepositories();
      await crearService(repositories).generateData({ users: 1, orders: 2, deliveries: 2 });

      expect(repositories.registro.map(([operacion]) => operacion)).to.deep.equal([
        'users.insertMany',
        'orders.insertMany',
        'users.reserve',
        'deliveries.insertMany',
      ]);
    });

    it('sin users en la petición usa los clientes que ya existen', async () => {
      const repositories = fakeRepositories({ clientes: [{ _id: 'cliente-existente' }] });
      await crearService(repositories).generateData({ orders: 3 });

      const pedidos = repositories.registro.find(([op]) => op === 'orders.insertMany')[1];
      expect(pedidos.every((pedido) => pedido.customer === 'cliente-existente')).to.equal(true);
    });

    it('rechaza pedidos sin clientes disponibles y no inserta nada', async () => {
      const repositories = fakeRepositories();
      const error = await capturar(crearService(repositories).generateData({ orders: 3 }));

      expect(error.code).to.equal('INVALID_MOCK_AMOUNT');
      expect(repositories.registro).to.have.length(0);
    });

    it('rechaza cantidades inválidas sin insertar nada', async () => {
      const invalidos = [
        undefined,
        null,
        [],
        'texto',
        {},
        { users: 0, orders: 0, deliveries: 0 },
        { users: 'muchos' },
        { users: -1 },
        { users: 2.5 },
        { users: 101 },
        { users: '10' },
        { users: 5, orders: 2, deliveries: 3 },
        { users: 5, deliveries: 1 },
        { users: null, orders: null },
      ];

      for (const body of invalidos) {
        const repositories = fakeRepositories();
        const error = await capturar(crearService(repositories).generateData(body));

        expect(error.code, JSON.stringify(body)).to.equal('INVALID_MOCK_AMOUNT');
        expect(error.statusCode).to.equal(400);
        expect(repositories.registro, JSON.stringify(body)).to.have.length(0);
      }
    });
  });
  describe('registro de eventos', () => {
    it('una vista previa solo deja un registro de nivel debug', () => {
      const logger = crearLoggerEspia();
      crearService(fakeRepositories(), logger).previewOrders('3');

      expect(logger.registros).to.deep.equal([
        { level: 'debug', message: 'Datos de prueba: vista previa de 3 pedidos, sin guardar' },
      ]);
    });

    it('una carga queda como info y avisa con un warning las entregas sin repartidor', async () => {
      const logger = crearLoggerEspia();
      // 10 usuarios traen 3 repartidores: de 5 entregas, 2 quedan sin asignar
      await crearService(fakeRepositories(), logger).generateData({ users: 10, orders: 5, deliveries: 5 });

      expect(logger.registros).to.deep.equal([
        { level: 'warning', message: 'Datos de prueba: 2 de 5 entregas quedaron sin repartidor asignado' },
        { level: 'info', message: 'Datos de prueba cargados: 10 users, 5 orders, 5 deliveries' },
      ]);
    });

    it('una cantidad inválida o una carga fallida no dejan registro: de eso se encarga el middleware', async () => {
      const logger = crearLoggerEspia();

      await capturar(crearService(fakeRepositories(), logger).seedUsers('-5'));
      await capturar(crearService(fakeRepositories({ fallaAlInsertar: true }), logger).seedUsers('3'));

      expect(logger.registros).to.deep.equal([]);
    });
  });
});
