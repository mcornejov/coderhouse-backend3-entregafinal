import { ordersRepository } from '../repositories/orders.repository.js';
import { usersRepository } from '../repositories/users.repository.js';
import { deliveriesRepository } from '../repositories/deliveries.repository.js';
import { documentsService } from './documents.service.js';
import {
  DEFAULT_ORDER_STATUS,
  DELIVERY_FINAL_STATUSES,
  DELIVERY_PRIORITY,
  DELIVERY_STATUS_FOR_ORDER,
  DOCUMENT_TYPES,
  ORDER_DELETABLE_STATUSES,
  ORDER_EDITABLE_STATUS,
  ORDER_LIMITS,
  ORDER_STATUS,
  ORDER_TRANSITIONS,
  UPLOAD_FIELDS,
  USER_ROLES,
} from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { parsePagination, toPage } from '../utils/pagination.js';
import { calculateOrderTotal } from '../utils/orders.js';
import { logger as appLogger } from '../utils/logger.js';
import {
  hasLetterOrDigit,
  isNonNegativeNumber,
  isPlainObject,
  isTextBetween,
  pickDefined,
} from '../utils/validators.js';

const STATUSES = Object.values(ORDER_STATUS);
const PRIORITIES = Object.values(DELIVERY_PRIORITY);
const ITEM_FIELDS = Object.freeze(['name', 'quantity', 'price']);
// Campos que se pueden modificar en un pedido; el cliente no cambia y el estado tiene su endpoint
const UPDATE_FIELDS = Object.freeze(['items', 'deliveryAddress', 'priority']);
// Intentos de eliminar un pedido que cambia de estado mientras se elimina
const DELETE_ATTEMPTS = 3;
// Error con que se responde al intentar modificar un pedido que ya terminó
const FINAL_STATUS_ERRORS = Object.freeze({
  [ORDER_STATUS.DELIVERED]: ERRORS.ORDER_ALREADY_DELIVERED,
  [ORDER_STATUS.CANCELLED]: ERRORS.ORDER_ALREADY_CANCELLED,
});

/**
 * Reglas de negocio de pedidos. No conoce Express ni Mongoose: comunica los problemas
 * lanzando un AppError con la entrada del diccionario que corresponde.
 */
export class OrdersService {
  #repository;
  #users;
  #deliveries;
  #logger;
  #documents;

  /**
   * @param {object} repository objeto con la interfaz de OrdersRepository
   * @param {{ usersRepository: object, deliveriesRepository: object, logger?: object,
   *   documents?: object }} dependencias
   *   `logger`: destino del registro de eventos; por defecto, el logger de la aplicación.
   *   `documents`: service que guarda los archivos subidos; por defecto, el de la aplicación.
   */
  constructor(
    repository,
    {
      usersRepository: users,
      deliveriesRepository: deliveries,
      logger = appLogger,
      documents = documentsService,
    },
  ) {
    this.#repository = repository;
    this.#users = users;
    this.#deliveries = deliveries;
    this.#logger = logger;
    this.#documents = documents;
  }

  /**
   * @param {{ status?: string, page?: string, limit?: string }} [query] estado por el que filtrar
   *   (sin él cuentan todos) y página pedida
   * @returns {Promise<{ items: object[], page: number, limit: number, total: number,
   *   totalPages: number }>}
   * @throws {AppError} INVALID_PAGINATION, o INVALID_ORDER_STATUS si el estado no existe
   */
  async list(query = {}) {
    const { status } = query;
    const pagina = parsePagination(query);
    if (status !== undefined) this.#assertKnownStatus(status);
    return toPage(await this.#repository.getPage({ status }, pagina), pagina);
  }

  /**
   * @param {string} id
   * @returns {Promise<object>}
   * @throws {AppError} INVALID_ID u ORDER_NOT_FOUND
   */
  async getById(id) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
    const pedido = await this.#repository.getById(id);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    return pedido;
  }

  /**
   * Crea un pedido para un cliente existente. El total se calcula a partir de los items y el
   * pedido nace en estado `created`; ninguno de los dos se recibe del cliente.
   *
   * @param {unknown} body `{ customer, items, deliveryAddress, priority? }`
   * @returns {Promise<object>} el pedido creado
   * @throws {AppError} VALIDATION_ERROR, ORDER_ITEMS_REQUIRED, USER_NOT_FOUND o INVALID_USER_ROLE
   */
  async create(body) {
    if (!isPlainObject(body)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, 'El cuerpo de la petición debe ser un objeto JSON');
    }
    const { customer, items, deliveryAddress, priority } = body;

    this.#assertHasItems(items);
    this.#assertValidOrderData({ customer, items, deliveryAddress, priority }, ['customer', 'deliveryAddress']);

    const cliente = await this.#users.getById(customer);
    if (!cliente) {
      throw new AppError(
        ERRORS.USER_NOT_FOUND,
        'No se encontró el usuario indicado para crear el pedido',
      );
    }
    if (cliente.role !== USER_ROLES.USER) {
      throw new AppError(
        ERRORS.INVALID_USER_ROLE,
        `Solo un usuario con rol ${USER_ROLES.USER} puede ser el cliente de un pedido`,
      );
    }

    const pedido = await this.#repository.create({
      customer,
      ...this.#toStoredData({ items, deliveryAddress }),
      priority: priority ?? DELIVERY_PRIORITY.NORMAL,
      status: DEFAULT_ORDER_STATUS,
    });

    // Si el cliente fue eliminado o cambió de rol mientras se guardaba el pedido, el pedido no
    // debe quedar
    const vigente = await this.#users.getById(customer);
    if (vigente?.role !== USER_ROLES.USER) {
      await this.#repository.deleteById(pedido._id);
      this.#logger.warning(
        `Pedido ${pedido._id} descartado: su cliente ${customer} fue eliminado o cambió de rol mientras se creaba`,
      );
      if (!vigente) {
        throw new AppError(
          ERRORS.USER_NOT_FOUND,
          'No se encontró el usuario indicado para crear el pedido',
        );
      }
      throw new AppError(
        ERRORS.INVALID_USER_ROLE,
        `Solo un usuario con rol ${USER_ROLES.USER} puede ser el cliente de un pedido`,
      );
    }

    this.#logger.info(`Pedido creado: ${pedido._id} (cliente ${customer}, total ${pedido.total})`);
    return pedido;
  }

  /**
   * Modifica los items, la dirección o la prioridad de un pedido que todavía no tiene
   * repartidor. Si cambian los items, el total se vuelve a calcular. El cliente no se cambia y
   * el estado tiene su propio endpoint: esos campos se ignoran.
   *
   * @param {string} id
   * @param {unknown} body uno o más de `{ items, deliveryAddress, priority }`
   * @returns {Promise<object>} el pedido actualizado
   * @throws {AppError} INVALID_ID, VALIDATION_ERROR, ORDER_ITEMS_REQUIRED, ORDER_NOT_FOUND,
   *   ORDER_NOT_EDITABLE, ORDER_ALREADY_DELIVERED u ORDER_ALREADY_CANCELLED
   */
  async update(id, body) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
    if (!isPlainObject(body)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, 'El cuerpo de la petición debe ser un objeto JSON');
    }

    const cambios = pickDefined(body, UPDATE_FIELDS);
    if (Object.keys(cambios).length === 0) {
      throw new AppError(
        ERRORS.VALIDATION_ERROR,
        `Debes enviar al menos un campo para actualizar: ${UPDATE_FIELDS.join(', ')}`,
      );
    }
    if (cambios.items !== undefined) this.#assertHasItems(cambios.items);
    this.#assertValidOrderData(cambios);

    // La condición va en la misma operación: si justo se le asigna un repartidor, no se modifica
    const actualizado = await this.#repository.updateIfStatus(
      id,
      ORDER_EDITABLE_STATUS,
      this.#toStoredData(cambios),
    );
    if (!actualizado) await this.#throwMissingOrLocked(id);

    // Un pedido sin repartidor puede tener una entrega pendiente: hereda la prioridad nueva
    if (cambios.priority !== undefined) {
      await this.#deliveries.setPriorityByOrder(id, cambios.priority);
    }

    this.#logger.info(`Pedido ${id} modificado: ${Object.keys(cambios).join(', ')}`);
    return actualizado;
  }

  /**
   * Elimina un pedido que no llegó a despacharse: recién creado (sin repartidor) o cancelado.
   * Con él se eliminan su entrega, si tenía una, y el archivo de su comprobante.
   *
   * @param {string} id
   * @returns {Promise<object>} el pedido eliminado
   * @throws {AppError} INVALID_ID, ORDER_NOT_FOUND, ORDER_NOT_EDITABLE u ORDER_ALREADY_DELIVERED
   */
  async remove(id) {
    const pedido = await this.getById(id);

    const eliminado = await this.#deleteIfAllowed(id);

    let entrega;
    try {
      entrega = await this.#deliveries.deleteByOrder(id);
    } catch (error) {
      // Una entrega no puede quedar apuntando a un pedido que no existe: el pedido vuelve a
      // guardarse tal como estaba y la operación se puede reintentar
      await this.#repository.restore(eliminado);
      this.#logger.warning(`Pedido ${id}: no se pudo eliminar su entrega y el pedido fue restaurado`);
      throw error;
    }

    // Si el pedido se eliminó mientras todavía se estaba cancelando, su entrega seguía activa:
    // la cancelación ya no la encontrará, así que el repartidor se libera aquí
    if (entrega?.driver && !DELIVERY_FINAL_STATUSES.includes(entrega.status)) {
      await this.#users.setAvailability([entrega.driver], true);
    }

    // El archivo del comprobante ya no pertenece a nadie
    if (eliminado.proof) await this.#documents.remove([eliminado.proof]);

    this.#logger.info(`Pedido eliminado: ${id} (estaba en estado ${eliminado.status})`);
    // Los datos son los del documento eliminado; el resumen del cliente, el que se leyó al inicio
    return { ...pedido, ...this.#toStoredView(eliminado), customer: pedido.customer };
  }

  /**
   * Seguimiento de un pedido: en qué estado está, por cuáles pasó y cuándo, quién lo reparte y
   * si ya tiene comprobante de entrega.
   *
   * @param {string} id
   * @returns {Promise<{ order: unknown, status: string, priority: string, deliveryAddress: string,
   *   history: Array<{ status: string, changedAt: Date }>, delivery: object|null,
   *   proofUploaded: boolean, createdAt: Date, updatedAt: Date }>}
   * @throws {AppError} INVALID_ID u ORDER_NOT_FOUND
   */
  async getTracking(id) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
    const pedido = await this.#repository.getTracking(id);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    const entrega = await this.#deliveries.getTrackingByOrder(id);

    return {
      order: pedido._id,
      status: pedido.status,
      priority: pedido.priority,
      deliveryAddress: pedido.deliveryAddress,
      // Del primer estado al actual. Un pedido guardado antes de existir el historial no lo tiene
      history: pedido.statusHistory ?? [],
      delivery: entrega && { _id: entrega._id, status: entrega.status, driver: entrega.driver ?? null },
      proofUploaded: Boolean(pedido.proof),
      createdAt: pedido.createdAt,
      updatedAt: pedido.updatedAt,
    };
  }

  /**
   * Cambia el estado de un pedido respetando ORDER_TRANSITIONS. Mantiene coherente la entrega
   * del pedido y, cuando el pedido termina, deja libre a su repartidor.
   *
   * @param {string} id
   * @param {unknown} body `{ status }`
   * @returns {Promise<object>} el pedido actualizado
   * @throws {AppError} INVALID_ID, INVALID_ORDER_STATUS, ORDER_NOT_FOUND, ORDER_ALREADY_DELIVERED,
   *   ORDER_ALREADY_CANCELLED o INVALID_STATUS_TRANSITION
   */
  async changeStatus(id, body) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
    const nuevo = isPlainObject(body) ? body.status : undefined;
    this.#assertKnownStatus(nuevo);

    const pedido = await this.#repository.getById(id);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);

    const actual = pedido.status;
    if (FINAL_STATUS_ERRORS[actual]) throw new AppError(FINAL_STATUS_ERRORS[actual]);

    const permitidos = ORDER_TRANSITIONS[actual];
    if (!permitidos.includes(nuevo)) {
      throw new AppError(
        ERRORS.INVALID_STATUS_TRANSITION,
        `Un pedido en estado ${actual} solo puede pasar a: ${permitidos.join(', ')}`,
      );
    }

    // El cambio solo se aplica si el pedido sigue en el estado que se leyó
    const actualizado = await this.#repository.updateStatus(id, actual, nuevo);
    if (!actualizado) {
      // Entre la lectura y el cambio, otra petición lo eliminó o lo cambió de estado
      const vigente = await this.#repository.getById(id);
      if (!vigente) throw new AppError(ERRORS.ORDER_NOT_FOUND);
      if (FINAL_STATUS_ERRORS[vigente.status]) throw new AppError(FINAL_STATUS_ERRORS[vigente.status]);
      throw new AppError(
        ERRORS.INVALID_STATUS_TRANSITION,
        'El pedido cambió de estado mientras se procesaba la petición',
      );
    }

    try {
      await this.#syncDelivery(id, nuevo);
    } catch (error) {
      // Si la entrega no se pudo actualizar, el pedido vuelve a su estado anterior (y el paso
      // sale de su historial) para que la operación se pueda reintentar
      await this.#repository.revertStatus(id, nuevo, actual);
      this.#logger.warning(
        `Pedido ${id}: no se pudo actualizar su entrega y el estado volvió a ${actual}`,
      );
      throw error;
    }

    this.#logger.info(`Pedido ${id}: estado ${actual} → ${nuevo}`);
    return actualizado;
  }

  /**
   * Asocia un comprobante de entrega a un pedido. El archivo ya fue recibido por el middleware
   * de carga: aquí se valida la petición, el archivo pasa a la carpeta de comprobantes y sus
   * metadatos quedan registrados en el pedido. Un pedido tiene un solo comprobante: una carga
   * nueva reemplaza a la anterior. Subir el comprobante no cambia el estado del pedido.
   *
   * @param {string} id
   * @param {{ file?: object, type?: unknown }} carga archivo recibido; `type` es opcional y,
   *   si viene, debe ser el tipo de documento de un comprobante
   * @returns {Promise<object>} el pedido actualizado, con su comprobante
   * @throws {AppError} INVALID_ID, FILE_REQUIRED, INVALID_DOCUMENT_TYPE, ORDER_NOT_FOUND,
   *   ORDER_ALREADY_CANCELLED o UPLOAD_ERROR
   */
  async addProof(id, { file, type } = {}) {
    try {
      if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
      this.#documents.assertReceived(file, UPLOAD_FIELDS.PROOF);
      // Un formulario HTML envía el campo vacío cuando no se elige un valor: cuenta como ausente
      const sinTipo = type === undefined || type === '';
      if (!sinTipo && type !== DOCUMENT_TYPES.DELIVERY_PROOF) {
        throw new AppError(
          ERRORS.INVALID_DOCUMENT_TYPE,
          `El campo type es opcional en este endpoint; si se envía, debe ser ${DOCUMENT_TYPES.DELIVERY_PROOF}`,
        );
      }

      await this.#assertAcceptsProof(id);

      // La condición se repite en la escritura: si el pedido se cancela o se elimina entre la
      // comprobación y este punto, el comprobante no se registra y el archivo se descarta
      const guardado = await this.#documents.store(file, DOCUMENT_TYPES.DELIVERY_PROOF, (proof) =>
        this.#repository.replaceProof(id, proof, ORDER_STATUS.CANCELLED),
      );
      if (!guardado) {
        await this.#assertAcceptsProof(id);
        throw new AppError(ERRORS.ORDER_NOT_FOUND);
      }

      const { document, result } = guardado;
      const reemplazo = result.previous ? ` (reemplaza a ${result.previous.fileName})` : '';
      if (result.previous) await this.#documents.remove([result.previous]);

      this.#logger.info(
        `Comprobante asociado al pedido ${id}: archivo ${document.fileName} (${document.size} bytes)${reemplazo}`,
      );
      // El comprobante ya quedó registrado y el archivo anterior, borrado: si esta lectura
      // falla, la respuesta es un error, pero el archivo y su registro siguen coincidiendo
      const actualizado = await this.#repository.getById(id);
      // Si el pedido se eliminó justo después de la carga, su comprobante se fue con él
      if (!actualizado) throw new AppError(ERRORS.ORDER_NOT_FOUND);
      return actualizado;
    } catch (error) {
      await this.#documents.discard(file);
      throw error;
    }
  }

  /** Lanza el error que corresponde si el pedido no existe o ya no admite un comprobante. */
  async #assertAcceptsProof(id) {
    const pedido = await this.#repository.getById(id);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    if (pedido.status === ORDER_STATUS.CANCELLED) {
      throw new AppError(
        ERRORS.ORDER_ALREADY_CANCELLED,
        'El pedido fue cancelado y no admite un comprobante de entrega',
      );
    }
  }

  /** Lleva la entrega del pedido al estado que corresponde y libera al repartidor si terminó. */
  async #syncDelivery(orderId, orderStatus) {
    const deliveryStatus = DELIVERY_STATUS_FOR_ORDER[orderStatus];
    if (!deliveryStatus) return;

    const entrega = await this.#deliveries.setStatusByOrder(orderId, deliveryStatus);
    if (entrega?.driver && DELIVERY_FINAL_STATUSES.includes(deliveryStatus)) {
      await this.#users.setAvailability([entrega.driver], true);
    }
  }

  /**
   * Elimina el pedido solo si está en un estado que lo permite. La condición va en la misma
   * operación: si justo se le asigna un repartidor, no se elimina.
   */
  async #deleteIfAllowed(id) {
    // Cada vuelta decide con una sola lectura: si el pedido pasó a un estado eliminable después
    // del intento (se canceló), se vuelve a intentar en vez de responder con un estado ya viejo
    for (let intento = 0; intento < DELETE_ATTEMPTS; intento += 1) {
      const eliminado = await this.#repository.deleteIfStatus(id, ORDER_DELETABLE_STATUSES);
      if (eliminado) return eliminado;

      const vigente = await this.#repository.getById(id);
      if (!vigente) throw new AppError(ERRORS.ORDER_NOT_FOUND);
      if (vigente.status === ORDER_STATUS.DELIVERED) {
        throw new AppError(ERRORS.ORDER_ALREADY_DELIVERED, 'Un pedido entregado no se puede eliminar');
      }
      if (!ORDER_DELETABLE_STATUSES.includes(vigente.status)) throw new AppError(ERRORS.ORDER_NOT_EDITABLE);
    }
    throw new AppError(ERRORS.ORDER_NOT_EDITABLE);
  }

  /** Lanza el error que explica por qué un pedido no se pudo modificar. */
  async #throwMissingOrLocked(id) {
    const pedido = await this.#repository.getById(id);
    if (!pedido) throw new AppError(ERRORS.ORDER_NOT_FOUND);
    throw new AppError(FINAL_STATUS_ERRORS[pedido.status] ?? ERRORS.ORDER_NOT_EDITABLE);
  }

  /** Deja los datos recibidos como se guardan: textos sin espacios sobrantes y total calculado. */
  #toStoredData({ items, deliveryAddress, priority }) {
    const datos = {};
    if (items !== undefined) {
      datos.items = items.map((item) => pickDefined(item, ITEM_FIELDS));
      datos.total = calculateOrderTotal(datos.items);
    }
    if (deliveryAddress !== undefined) datos.deliveryAddress = deliveryAddress.trim();
    if (priority !== undefined) datos.priority = priority;
    return datos;
  }

  /** Datos de un pedido que forman parte de sus respuestas, a partir del documento guardado. */
  #toStoredView({ items, deliveryAddress, total, status, priority, proof, createdAt, updatedAt }) {
    return { items, deliveryAddress, total, status, priority, proof, createdAt, updatedAt };
  }

  #assertHasItems(items) {
    if (!Array.isArray(items) || items.length === 0) throw new AppError(ERRORS.ORDER_ITEMS_REQUIRED);
  }

  #assertKnownStatus(status) {
    if (!STATUSES.includes(status)) {
      throw new AppError(
        ERRORS.INVALID_ORDER_STATUS,
        `El estado indicado no es válido para un pedido. Estados válidos: ${STATUSES.join(', ')}`,
      );
    }
  }

  /**
   * Valida los datos de un pedido. Un campo se revisa si viene o si está entre los obligatorios:
   * así sirve para crear (todo lo necesario) y para modificar (solo lo que se envía).
   */
  #assertValidOrderData({ customer, items, deliveryAddress, priority }, required = []) {
    const problemas = [];
    const revisar = (nombre, valor) => valor !== undefined || required.includes(nombre);
    const {
      ADDRESS_MIN_LENGTH,
      ADDRESS_MAX_LENGTH,
      ITEM_NAME_MAX_LENGTH,
      MAX_ITEMS,
      MAX_ITEM_QUANTITY,
      MAX_ITEM_PRICE,
    } = ORDER_LIMITS;

    if (revisar('customer', customer) && !this.#users.isValidId(customer)) {
      problemas.push('customer debe ser el identificador de un usuario');
    }
    if (
      revisar('deliveryAddress', deliveryAddress) &&
      (!isTextBetween(deliveryAddress, ADDRESS_MIN_LENGTH, ADDRESS_MAX_LENGTH) ||
        !hasLetterOrDigit(deliveryAddress))
    ) {
      problemas.push(
        `deliveryAddress debe ser un texto de ${ADDRESS_MIN_LENGTH} a ${ADDRESS_MAX_LENGTH} caracteres`,
      );
    }
    if (priority !== undefined && !PRIORITIES.includes(priority)) {
      problemas.push(`priority debe ser uno de: ${PRIORITIES.join(', ')}`);
    }
    if (items !== undefined && items.length > MAX_ITEMS) {
      problemas.push(`items admite como máximo ${MAX_ITEMS} elementos`);
    }

    const itemsValidos = (items ?? []).every(
      (item) =>
        isPlainObject(item) &&
        isTextBetween(item.name, 1, ITEM_NAME_MAX_LENGTH) &&
        Number.isSafeInteger(item.quantity) &&
        item.quantity >= 1 &&
        item.quantity <= MAX_ITEM_QUANTITY &&
        isNonNegativeNumber(item.price) &&
        item.price <= MAX_ITEM_PRICE,
    );
    if (!itemsValidos) {
      problemas.push(
        `cada item debe tener name (texto), quantity (entero de 1 a ${MAX_ITEM_QUANTITY}) y price (número de 0 a ${MAX_ITEM_PRICE})`,
      );
    }

    if (problemas.length > 0) {
      throw new AppError(ERRORS.VALIDATION_ERROR, `Datos inválidos: ${problemas.join('; ')}`, {
        details: problemas,
      });
    }
  }
}

export const ordersService = new OrdersService(ordersRepository, {
  usersRepository,
  deliveriesRepository,
});
