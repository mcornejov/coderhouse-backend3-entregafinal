import bcrypt from 'bcrypt';
import { usersRepository } from '../repositories/users.repository.js';
import { ordersRepository } from '../repositories/orders.repository.js';
import { deliveriesRepository } from '../repositories/deliveries.repository.js';
import { generateMockDriver, generateMockUsers, splitMockUsers } from '../mocks/users.mock.js';
import { generateMockOrder, generateMockOrders } from '../mocks/orders.mock.js';
import { generateMockDelivery } from '../mocks/deliveries.mock.js';
import { generateMockId } from '../mocks/ids.mock.js';
import {
  MOCK_LIMITS,
  MOCK_USER_PASSWORD,
  ORDER_STATUS,
  PASSWORD_SALT_ROUNDS,
  USER_ROLES,
} from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { isPlainObject } from '../utils/validators.js';
import { logger as appLogger } from '../utils/logger.js';

const { DEFAULT_QUANTITY, MAX_QUANTITY } = MOCK_LIMITS;
// Tipos de dato que acepta la carga combinada, en el orden en que se insertan
const DATA_KEYS = Object.freeze(['users', 'orders', 'deliveries']);
const DIGITS_ONLY = /^\d+$/;

const hashWithBcrypt = (password) => bcrypt.hash(password, PASSWORD_SALT_ROUNDS);

/**
 * Datos de prueba de ShipNow: vistas previas que no se guardan y cargas en la base de datos.
 * No conoce Express ni Mongoose: genera los datos con los módulos de src/mocks y los guarda
 * a través de los repositories inyectados.
 */
export class MocksService {
  #users;
  #orders;
  #deliveries;
  #hashPassword;
  #logger;

  /**
   * @param {{ usersRepository: object, ordersRepository: object, deliveriesRepository: object }} repositories
   * @param {{ hashPassword?: (password: string) => Promise<string>, logger?: object }} [opciones]
   *   `logger`: destino del registro de eventos; por defecto, el logger de la aplicación
   */
  constructor(repositories, { hashPassword = hashWithBcrypt, logger = appLogger } = {}) {
    this.#users = repositories.usersRepository;
    this.#orders = repositories.ordersRepository;
    this.#deliveries = repositories.deliveriesRepository;
    this.#hashPassword = hashPassword;
    this.#logger = logger;
  }

  /**
   * Usuarios falsos (clientes y repartidores) que NO se guardan. Sin contraseña.
   * @param {string} [qty] cantidad pedida en la URL; por defecto MOCK_LIMITS.DEFAULT_QUANTITY
   * @returns {object[]}
   */
  previewUsers(qty) {
    const cantidad = this.#parseQuantity(qty, DEFAULT_QUANTITY);
    this.#logPreview(cantidad, 'usuarios');
    return generateMockUsers(cantidad).map(({ password, ...usuario }) => usuario);
  }

  /**
   * Repartidores falsos que NO se guardan. Sin contraseña.
   * @param {string} [qty]
   * @returns {object[]}
   */
  previewDrivers(qty) {
    const cantidad = this.#parseQuantity(qty, DEFAULT_QUANTITY);
    this.#logPreview(cantidad, 'repartidores');
    return Array.from({ length: cantidad }, generateMockDriver).map(
      ({ password, ...repartidor }) => repartidor,
    );
  }

  /**
   * Pedidos falsos que NO se guardan. El cliente de cada uno es un identificador inventado.
   * @param {string} [qty]
   * @returns {object[]}
   */
  previewOrders(qty) {
    const cantidad = this.#parseQuantity(qty, DEFAULT_QUANTITY);
    this.#logPreview(cantidad, 'pedidos');
    return Array.from({ length: cantidad }, () => generateMockOrder(generateMockId()));
  }

  /**
   * Entregas falsas que NO se guardan, cada una para un pedido inventado. Las primeras quedan
   * asignadas a un repartidor inventado (en la misma proporción en que se generan repartidores)
   * y el resto, pendientes.
   * @param {string} [qty]
   * @returns {object[]}
   */
  previewDeliveries(qty) {
    const cantidad = this.#parseQuantity(qty, DEFAULT_QUANTITY);
    const { drivers: asignadas } = splitMockUsers(cantidad);
    this.#logPreview(cantidad, 'entregas');

    return Array.from({ length: cantidad }, (_, indice) => {
      const pedido = { _id: generateMockId(), ...generateMockOrder(generateMockId()) };
      return generateMockDelivery(pedido, indice < asignadas ? generateMockId() : null);
    });
  }

  /**
   * Inserta usuarios falsos (clientes y repartidores) en la base de datos.
   * @param {string} qty cantidad pedida en la URL; obligatoria, porque la operación escribe
   * @returns {Promise<{ insertados: number, coleccion: string }>}
   * @throws {AppError} INVALID_MOCK_AMOUNT o MOCK_GENERATION_ERROR
   */
  async seedUsers(qty) {
    const cantidad = this.#parseQuantity(qty);

    return this.#guardar(async () => {
      const usuarios = await this.#insertUsers(cantidad);
      const resumen = this.#summary(usuarios.length, this.#users);
      this.#logLoad([resumen]);
      return resumen;
    });
  }

  /**
   * Inserta usuarios, pedidos y entregas relacionados entre sí, en ese orden:
   * los pedidos pertenecen a clientes que existen y cada entrega a un pedido de esta carga.
   *
   * @param {unknown} body `{ users, orders, deliveries }` con la cantidad de cada tipo
   * @returns {Promise<Array<{ insertados: number, coleccion: string }>>} un resumen por colección
   * @throws {AppError} INVALID_MOCK_AMOUNT o MOCK_GENERATION_ERROR
   */
  async generateData(body) {
    const cantidades = this.#parseAmounts(body);

    // Los pedidos necesitan clientes: los de esta carga o, si no trae, los que ya existan
    const { customers: clientesNuevos } = splitMockUsers(cantidades.users);
    const necesitaClientesExistentes = cantidades.orders > 0 && clientesNuevos === 0;

    // La consulta previa también va dentro: una falla de la base en cualquier paso de la carga
    // se informa como MOCK_GENERATION_ERROR
    return this.#guardar(async () => {
      const clientesExistentes = necesitaClientesExistentes
        ? await this.#users.getAll({ role: USER_ROLES.USER })
        : [];
      if (necesitaClientesExistentes && clientesExistentes.length === 0) {
        throw new AppError(
          ERRORS.INVALID_MOCK_AMOUNT,
          'No hay clientes a quienes asociar los pedidos: aumenta users en la petición o carga usuarios antes',
        );
      }

      const usuarios = await this.#insertUsers(cantidades.users);

      const clientes = usuarios.filter((usuario) => usuario.role === USER_ROLES.USER);
      const idsClientes = (clientes.length > 0 ? clientes : clientesExistentes).map((c) => c._id);
      const pedidos =
        cantidades.orders > 0
          ? await this.#orders.insertMany(generateMockOrders(cantidades.orders, idsClientes))
          : [];

      const entregas = await this.#insertDeliveries(pedidos.slice(0, cantidades.deliveries));

      const resumen = [
        this.#summary(usuarios.length, this.#users),
        this.#summary(pedidos.length, this.#orders),
        this.#summary(entregas.length, this.#deliveries),
      ];
      this.#logLoad(resumen);
      return resumen;
    });
  }

  /** Guarda usuarios falsos con la contraseña de prueba ya hasheada. */
  async #insertUsers(cantidad) {
    if (cantidad === 0) return [];
    // Todos los usuarios de prueba comparten contraseña, así que el hash se calcula una sola vez
    const password = await this.#hashPassword(MOCK_USER_PASSWORD);
    return this.#users.insertMany(
      generateMockUsers(cantidad).map((usuario) => ({ ...usuario, password })),
    );
  }

  /**
   * Crea la entrega de cada pedido recibido. Mientras haya repartidores disponibles, la entrega
   * queda asignada: el repartidor pasa a no disponible y el pedido a `assigned`. Las entregas
   * que no alcanzan repartidor quedan pendientes y su pedido sigue en `created`.
   */
  async #insertDeliveries(pedidos) {
    if (pedidos.length === 0) return [];

    // Los repartidores se reservan antes de crear las entregas: si dos cargas corren a la vez,
    // cada repartidor queda en una sola.
    const repartidores = await this.#users.reserveAvailableByRole(USER_ROLES.DRIVER, pedidos.length);
    const idsRepartidores = repartidores.map((repartidor) => repartidor._id);

    let entregas;
    try {
      entregas = await this.#deliveries.insertMany(
        pedidos.map((pedido, indice) => generateMockDelivery(pedido, idsRepartidores[indice])),
      );
    } catch (error) {
      // Sin entregas, los repartidores reservados vuelven a quedar disponibles
      if (idsRepartidores.length > 0) await this.#users.setAvailability(idsRepartidores, true);
      throw error;
    }

    if (repartidores.length > 0) {
      const pedidosAsignados = pedidos.slice(0, repartidores.length).map((pedido) => pedido._id);
      // Solo los que siguen recién creados: uno cancelado durante la carga no vuelve a asignarse
      await this.#orders.setStatus(pedidosAsignados, {
        from: ORDER_STATUS.CREATED,
        to: ORDER_STATUS.ASSIGNED,
      });
    }

    const sinRepartidor = pedidos.length - repartidores.length;
    if (sinRepartidor > 0) {
      this.#logger.warning(
        `Datos de prueba: ${sinRepartidor} de ${pedidos.length} entregas quedaron sin repartidor asignado`,
      );
    }
    return entregas;
  }

  /** Ejecuta una carga y convierte cualquier falla de la base en MOCK_GENERATION_ERROR. */
  async #guardar(operacion) {
    try {
      return await operacion();
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(ERRORS.MOCK_GENERATION_ERROR, undefined, { cause: error });
    }
  }

  #summary(insertados, repository) {
    return { insertados, coleccion: repository.collectionName };
  }

  /** Una vista previa no cambia nada: solo interesa mientras se desarrolla (nivel debug). */
  #logPreview(cantidad, tipo) {
    this.#logger.debug(`Datos de prueba: vista previa de ${cantidad} ${tipo}, sin guardar`);
  }

  /** Una carga sí modifica la base: queda como evento normal del sistema (nivel info). */
  #logLoad(resumen) {
    const detalle = resumen.map(({ insertados, coleccion }) => `${insertados} ${coleccion}`).join(', ');
    this.#logger.info(`Datos de prueba cargados: ${detalle}`);
  }

  /**
   * Convierte el ?qty= de la URL en una cantidad válida.
   * @param {unknown} qty texto recibido en la URL
   * @param {number} [porDefecto] cantidad a usar si no se envió; sin él, qty es obligatoria
   * @returns {number} entero entre 1 y MOCK_LIMITS.MAX_QUANTITY
   */
  #parseQuantity(qty, porDefecto) {
    if (qty === undefined && porDefecto !== undefined) return porDefecto;

    const cantidad = typeof qty === 'string' && DIGITS_ONLY.test(qty) ? Number(qty) : NaN;
    if (!(cantidad >= 1 && cantidad <= MAX_QUANTITY)) {
      throw new AppError(
        ERRORS.INVALID_MOCK_AMOUNT,
        `qty debe ser un número entero entre 1 y ${MAX_QUANTITY}`,
      );
    }
    return cantidad;
  }

  /**
   * Valida el cuerpo de la carga combinada.
   * @returns {{ users: number, orders: number, deliveries: number }}
   */
  #parseAmounts(body) {
    if (!isPlainObject(body)) {
      throw new AppError(
        ERRORS.INVALID_MOCK_AMOUNT,
        `El cuerpo debe ser un objeto JSON con las cantidades: ${DATA_KEYS.join(', ')}`,
      );
    }

    // Un tipo que no viene en el cuerpo equivale a 0; uno que viene con otro valor debe ser un entero
    const cantidades = Object.fromEntries(
      DATA_KEYS.map((clave) => [clave, body[clave] === undefined ? 0 : body[clave]]),
    );
    const invalidas = DATA_KEYS.filter(
      (clave) => !(Number.isInteger(cantidades[clave]) && cantidades[clave] >= 0 && cantidades[clave] <= MAX_QUANTITY),
    );
    if (invalidas.length > 0) {
      throw new AppError(
        ERRORS.INVALID_MOCK_AMOUNT,
        `${invalidas.join(', ')} debe ser un número entero entre 0 y ${MAX_QUANTITY}`,
      );
    }
    if (DATA_KEYS.every((clave) => cantidades[clave] === 0)) {
      throw new AppError(
        ERRORS.INVALID_MOCK_AMOUNT,
        `Debes pedir al menos un dato: indica una cantidad mayor que 0 en ${DATA_KEYS.join(', ')}`,
      );
    }
    if (cantidades.deliveries > cantidades.orders) {
      throw new AppError(
        ERRORS.INVALID_MOCK_AMOUNT,
        'deliveries no puede superar a orders: cada entrega se crea para un pedido de la misma carga',
      );
    }
    return cantidades;
  }
}

export const mocksService = new MocksService({
  usersRepository,
  ordersRepository,
  deliveriesRepository,
});
