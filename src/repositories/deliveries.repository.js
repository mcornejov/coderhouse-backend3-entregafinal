import DeliveryModel from '../models/delivery.model.js';
import { isObjectId } from './objectId.js';
import { AppError, ERRORS } from '../errors/index.js';

const PUBLIC_PROJECTION = '-__v';
const DEFAULT_SORT = { createdAt: -1, _id: -1 };
// Resumen del pedido y del repartidor que acompañan a cada entrega
const ORDER_SUMMARY = { path: 'order', select: 'deliveryAddress total status priority customer' };
const DRIVER_SUMMARY = { path: 'driver', select: 'firstName lastName email' };
// Código con que MongoDB rechaza un valor repetido en un índice único
const DUPLICATE_KEY_CODE = 11000;

/**
 * Acceso a datos de entregas. Es la única capa de entregas que conoce Mongoose.
 */
export class DeliveriesRepository {
  #model;

  /** @param {import('mongoose').Model} model modelo de Mongoose de entregas */
  constructor(model) {
    this.#model = model;
  }

  /** Nombre de la colección de MongoDB donde se guardan los documentos. */
  get collectionName() {
    return this.#model.collection.name;
  }

  /**
   * @param {unknown} id
   * @returns {boolean} true si el valor puede ser un identificador de entrega
   */
  isValidId(id) {
    return isObjectId(id);
  }

  /**
   * Entrega una página de entregas, de la más nueva a la más antigua y con el resumen de su
   * pedido y de su repartidor, y cuántas cumplen el filtro.
   * @param {{ status?: string }} criterios sin `status` cuenta las de cualquier estado
   * @param {{ skip: number, limit: number }} pagina documentos que se saltan y tamaño de la página
   * @returns {Promise<{ items: object[], total: number }>}
   */
  async getPage({ status } = {}, { skip, limit }) {
    const sinFiltro = status === undefined;
    const filtro = sinFiltro ? {} : { status };

    const [items, total] = await Promise.all([
      this.#model
        .find(filtro)
        .select(PUBLIC_PROJECTION)
        .populate(ORDER_SUMMARY)
        .populate(DRIVER_SUMMARY)
        .sort(DEFAULT_SORT)
        .skip(skip)
        .limit(limit)
        .lean(),
      // Sin filtro, el total sale de los datos de la colección, sin recorrerla
      sinFiltro ? this.#model.estimatedDocumentCount() : this.#model.countDocuments(filtro),
    ]);
    return { items, total };
  }

  /**
   * @param {string} id
   * @returns {Promise<object|null>} la entrega con sus resúmenes, o null
   */
  async getById(id) {
    return this.#model
      .findById(id)
      .select(PUBLIC_PROJECTION)
      .populate(ORDER_SUMMARY)
      .populate(DRIVER_SUMMARY)
      .lean();
  }

  /**
   * @param {string|object} orderId
   * @returns {Promise<object|null>} la entrega del pedido, sin poblar, o null si no tiene
   */
  async getByOrder(orderId) {
    return this.#model.findOne({ order: orderId }).select(PUBLIC_PROJECTION).lean();
  }

  /**
   * @param {string|object} orderId
   * @returns {Promise<object|null>} estado de la entrega del pedido y resumen de su repartidor
   *   (null si todavía no tiene), o null si el pedido no tiene entrega
   */
  async getTrackingByOrder(orderId) {
    return this.#model.findOne({ order: orderId }).select('status driver').populate(DRIVER_SUMMARY).lean();
  }

  /**
   * @param {object} datos datos ya validados por el service
   * @returns {Promise<object>} la entrega creada, sin poblar
   * @throws {AppError} DELIVERY_ALREADY_ASSIGNED si el pedido ya tenía una entrega
   */
  async create(datos) {
    try {
      const documento = await this.#model.create(datos);
      return { _id: documento._id };
    } catch (error) {
      // El índice único por pedido es la garantía final ante dos asignaciones simultáneas
      if (error?.code === DUPLICATE_KEY_CODE) throw new AppError(ERRORS.DELIVERY_ALREADY_ASSIGNED);
      throw error;
    }
  }

  /**
   * Asigna un repartidor a una entrega solo si sigue en el estado esperado y sin repartidor.
   * @param {string|object} id
   * @param {string|object} driverId
   * @param {{ from: string, to: string }} estados estado en que debe estar y estado en que queda
   * @returns {Promise<object|null>} la entrega actualizada, sin poblar, o null si no se pudo asignar
   */
  async assignDriver(id, driverId, { from, to }) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, driver: null, status: from },
        { $set: { driver: driverId, status: to } },
        { returnDocument: 'after' },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Quita al repartidor de una entrega y la deja en el estado indicado.
   * @param {string|object} id
   * @param {string|object} driverId repartidor que se le había asignado
   * @param {{ from: string, to: string }} estados estado en que debe seguir y estado en que queda
   * @returns {Promise<boolean>} true si la entrega seguía activa con ese repartidor; false si otra
   *   petición ya la había cerrado o eliminado (en ese caso solo se le quita el repartidor)
   */
  async unassignDriver(id, driverId, { from, to }) {
    const activa = await this.#model.updateOne(
      { _id: id, driver: driverId, status: from },
      { $set: { driver: null, status: to } },
    );
    if (activa.modifiedCount === 1) return true;
    await this.#model.updateOne({ _id: id, driver: driverId }, { $set: { driver: null } });
    return false;
  }

  /**
   * Elimina una entrega.
   * @param {string|object} id
   * @returns {Promise<{ _id: unknown, status: string, driver: unknown }|null>} la entrega tal
   *   como estaba al eliminarla, o null si ya no existía
   */
  async deleteById(id) {
    return this.#model.findOneAndDelete({ _id: id }).select('status driver').lean();
  }

  /**
   * Cambia el estado de la entrega de un pedido.
   * @param {string|object} orderId
   * @param {string} status
   * @returns {Promise<object|null>} la entrega actualizada, sin poblar, o null si el pedido no tiene
   */
  async setStatusByOrder(orderId, status) {
    return this.#model
      .findOneAndUpdate({ order: orderId }, { $set: { status } }, { returnDocument: 'after' })
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Deja la entrega de un pedido con la prioridad indicada.
   * @param {string|object} orderId
   * @param {string} priority
   * @returns {Promise<void>} no hace nada si el pedido no tiene entrega
   */
  async setPriorityByOrder(orderId, priority) {
    await this.#model.updateOne({ order: orderId }, { $set: { priority } });
  }

  /**
   * Elimina la entrega de un pedido.
   * @param {string|object} orderId
   * @returns {Promise<{ _id: unknown, status: string, driver: unknown }|null>} la entrega
   *   eliminada, o null si el pedido no tenía entrega
   */
  async deleteByOrder(orderId) {
    return this.#model.findOneAndDelete({ order: orderId }).select('status driver').lean();
  }

  /**
   * @param {string|object} driverId
   * @returns {Promise<boolean>} true si el usuario figura como repartidor de alguna entrega
   */
  async existsByDriver(driverId) {
    return (await this.#model.exists({ driver: driverId })) !== null;
  }

  /**
   * Inserta varias entregas de una vez.
   * @param {object[]} entregas datos ya validados
   * @returns {Promise<object[]>} las entregas creadas, en el mismo orden, sin poblar
   */
  async insertMany(entregas) {
    const documentos = await this.#model.insertMany(entregas);
    return documentos.map((documento) => {
      const { __v, ...entrega } = documento.toObject();
      return entrega;
    });
  }
}

export const deliveriesRepository = new DeliveriesRepository(DeliveryModel);
