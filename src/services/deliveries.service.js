import { deliveriesRepository } from '../repositories/deliveries.repository.js';
import { ordersRepository } from '../repositories/orders.repository.js';
import { usersRepository } from '../repositories/users.repository.js';
import {
  DELIVERY_FINAL_STATUSES,
  DELIVERY_STATUS,
  DELIVERY_STATUS_FOR_ORDER,
  ORDER_STATUS,
  USER_ROLES,
} from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { parsePagination, toPage } from '../utils/pagination.js';
import { isPlainObject } from '../utils/validators.js';
import { logger as appLogger } from '../utils/logger.js';

const STATUSES = Object.values(DELIVERY_STATUS);
// Error con que se responde al intentar asignar un pedido que ya no está recién creado
const NOT_ASSIGNABLE_ERRORS = Object.freeze({
  [ORDER_STATUS.DELIVERED]: ERRORS.ORDER_ALREADY_DELIVERED,
  [ORDER_STATUS.CANCELLED]: ERRORS.ORDER_ALREADY_CANCELLED,
});

/**
 * Reglas de negocio de entregas. No conoce Express ni Mongoose.
 */
export class DeliveriesService {
  #repository;
  #orders;
  #users;
  #logger;

  /**
   * @param {object} repository objeto con la interfaz de DeliveriesRepository
   * @param {{ ordersRepository: object, usersRepository: object, logger?: object }} dependencias
   *   `logger`: destino del registro de eventos; por defecto, el logger de la aplicación
   */
  constructor(repository, { ordersRepository: orders, usersRepository: users, logger = appLogger }) {
    this.#repository = repository;
    this.#orders = orders;
    this.#users = users;
    this.#logger = logger;
  }

  /**
   * @param {{ status?: string, page?: string, limit?: string }} [query] estado por el que filtrar
   *   (sin él cuentan todas) y página pedida
   * @returns {Promise<{ items: object[], page: number, limit: number, total: number,
   *   totalPages: number }>}
   * @throws {AppError} INVALID_PAGINATION, o INVALID_DELIVERY_STATUS si el estado no existe
   */
  async list(query = {}) {
    const { status } = query;
    const pagina = parsePagination(query);
    if (status !== undefined && !STATUSES.includes(status)) {
      throw new AppError(
        ERRORS.INVALID_DELIVERY_STATUS,
        `El estado indicado no es válido para una entrega. Estados válidos: ${STATUSES.join(', ')}`,
      );
    }
    return toPage(await this.#repository.getPage({ status }, pagina), pagina);
  }

  /**
   * @param {string} id
   * @returns {Promise<object>}
   * @throws {AppError} INVALID_ID o DELIVERY_NOT_FOUND
   */
  async getById(id) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
    const entrega = await this.#repository.getById(id);
    if (!entrega) throw new AppError(ERRORS.DELIVERY_NOT_FOUND);
    return entrega;
  }

  /**
   * Asigna un repartidor a un pedido recién creado: crea su entrega (o completa la que estaba
   * pendiente), deja al repartidor no disponible y pasa el pedido a `assigned`.
   *
   * @param {unknown} body `{ order, driver }`
   * @returns {Promise<object>} la entrega asignada
   * @throws {AppError} VALIDATION_ERROR, ORDER_NOT_FOUND, ORDER_ALREADY_DELIVERED,
   *   ORDER_ALREADY_CANCELLED, DELIVERY_ALREADY_ASSIGNED, USER_NOT_FOUND, INVALID_USER_ROLE
   *   o DRIVER_NOT_AVAILABLE
   */
  async assign(body) {
    const { order: orderId, driver: driverId } = isPlainObject(body) ? body : {};
    if (!this.#orders.isValidId(orderId) || !this.#users.isValidId(driverId)) {
      throw new AppError(
        ERRORS.VALIDATION_ERROR,
        'order y driver son obligatorios y deben ser identificadores válidos',
      );
    }

    const pedido = await this.#orders.getById(orderId);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    if (NOT_ASSIGNABLE_ERRORS[pedido.status]) throw new AppError(NOT_ASSIGNABLE_ERRORS[pedido.status]);
    if (pedido.status !== ORDER_STATUS.CREATED) throw new AppError(ERRORS.DELIVERY_ALREADY_ASSIGNED);

    this.#assertIsDriver(await this.#users.getById(driverId));

    const pendiente = await this.#repository.getByOrder(orderId);
    if (pendiente?.driver) throw new AppError(ERRORS.DELIVERY_ALREADY_ASSIGNED);

    // La reserva es atómica: si dos peticiones piden al mismo repartidor, solo una lo obtiene
    const reservado = await this.#users.reserveById(driverId, USER_ROLES.DRIVER);
    if (!reservado) {
      // Si entre la lectura y la reserva fue eliminado o cambió de rol, se responde eso
      this.#assertIsDriver(await this.#users.getById(driverId));
      throw new AppError(ERRORS.DRIVER_NOT_AVAILABLE);
    }

    // Primero existe la entrega y después el pedido pasa a `assigned`: así, quien cancele el
    // pedido en cualquier momento encuentra la entrega y puede liberar al repartidor
    let entrega;
    try {
      entrega = pendiente
        ? await this.#repository.assignDriver(pendiente._id, driverId, {
            from: DELIVERY_STATUS.PENDING,
            to: DELIVERY_STATUS.ASSIGNED,
          })
        : await this.#repository.create({
            order: orderId,
            driver: driverId,
            status: DELIVERY_STATUS.ASSIGNED,
            priority: pedido.priority,
          });
      if (!entrega) {
        // La entrega pendiente ya tiene repartidor, o desapareció porque su pedido fue eliminado
        const vigente = await this.#orders.getById(orderId);
        if (!vigente) throw new AppError(ERRORS.ORDER_NOT_FOUND);
        throw new AppError(NOT_ASSIGNABLE_ERRORS[vigente.status] ?? ERRORS.DELIVERY_ALREADY_ASSIGNED);
      }
    } catch (error) {
      // Sin entrega, el repartidor reservado vuelve a quedar disponible
      await this.#users.setAvailability([driverId], true);
      throw error;
    }

    // El paso a `assigned` solo ocurre si el pedido sigue en `created`: si otra petición lo
    // canceló entre la lectura y este punto, la asignación se deshace
    const asignacion = { driverId, entrega, eraPendiente: Boolean(pendiente) };
    let asignado;
    try {
      asignado = await this.#orders.updateStatus(orderId, ORDER_STATUS.CREATED, ORDER_STATUS.ASSIGNED);
    } catch (error) {
      // El pedido sigue en `created`: sin deshacer la entrega y la reserva, no se podría reintentar
      await this.#releaseAssignment(asignacion, DELIVERY_STATUS.PENDING);
      throw error;
    }
    if (!asignado) await this.#undoAssignment(orderId, asignacion);

    // La prioridad del pedido pudo modificarse mientras se asignaba; desde `assigned` ya no
    // cambia, así que la entrega queda con la definitiva
    const prioridadEntrega = pendiente ? entrega.priority : pedido.priority;
    if (asignado.priority !== prioridadEntrega) {
      await this.#repository.setPriorityByOrder(orderId, asignado.priority);
    }

    this.#logger.info(`Entrega ${entrega._id} asignada: pedido ${orderId}, repartidor ${driverId}`);
    return this.#repository.getById(entrega._id);
  }

  /** Lanza el error que corresponde si el usuario no existe o no es un repartidor. */
  #assertIsDriver(usuario) {
    if (!usuario) throw new AppError(ERRORS.USER_NOT_FOUND, 'No se encontró el repartidor indicado');
    if (usuario.role !== USER_ROLES.DRIVER) {
      throw new AppError(
        ERRORS.INVALID_USER_ROLE,
        `Solo un usuario con rol ${USER_ROLES.DRIVER} puede tomar una entrega`,
      );
    }
  }

  /** Deshace una asignación cuyo pedido dejó de estar en `created` y lanza el error que corresponde. */
  async #undoAssignment(orderId, asignacion) {
    const pedido = await this.#orders.getById(orderId);
    // Una entrega que ya existía queda en el estado que le corresponde a su pedido
    const estado = DELIVERY_STATUS_FOR_ORDER[pedido?.status] ?? DELIVERY_STATUS.PENDING;
    await this.#releaseAssignment({ ...asignacion, eraPendiente: asignacion.eraPendiente && Boolean(pedido) }, estado);

    const motivo = pedido ? 'cambió de estado' : 'fue eliminado';
    this.#logger.warning(
      `Asignación deshecha: el pedido ${orderId} ${motivo} mientras se le asignaba el repartidor ${asignacion.driverId}`,
    );
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    throw new AppError(NOT_ASSIGNABLE_ERRORS[pedido.status] ?? ERRORS.DELIVERY_ALREADY_ASSIGNED);
  }

  /**
   * Quita la entrega recién asignada (o le quita el repartidor, si la entrega ya existía) y
   * libera al repartidor. Solo lo libera si la entrega seguía activa: si la cancelación o la
   * eliminación del pedido llegaron antes, ya lo liberaron ellas y puede estar en otro pedido.
   */
  async #releaseAssignment({ driverId, entrega, eraPendiente }, estado) {
    let seguiaActiva;
    if (eraPendiente) {
      seguiaActiva = await this.#repository.unassignDriver(entrega._id, driverId, {
        from: DELIVERY_STATUS.ASSIGNED,
        to: estado,
      });
    } else {
      const eliminada = await this.#repository.deleteById(entrega._id);
      seguiaActiva = Boolean(eliminada) && !DELIVERY_FINAL_STATUSES.includes(eliminada.status);
    }
    if (seguiaActiva) await this.#users.setAvailability([driverId], true);
  }
}

export const deliveriesService = new DeliveriesService(deliveriesRepository, {
  ordersRepository,
  usersRepository,
});
