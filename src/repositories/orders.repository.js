import OrderModel from '../models/order.model.js';
import { isObjectId } from './objectId.js';

// El historial de estados no acompaña al pedido en cada respuesta: se consulta en su seguimiento
const PUBLIC_PROJECTION = '-__v -statusHistory';
const TRACKING_PROJECTION = 'status priority deliveryAddress statusHistory proof createdAt updatedAt';
const DEFAULT_SORT = { createdAt: -1, _id: -1 };
// Datos del cliente que acompañan a cada pedido; nunca su contraseña
const CUSTOMER_SUMMARY = { path: 'customer', select: 'firstName lastName email' };

/**
 * Acceso a datos de pedidos. Es la única capa de pedidos que conoce Mongoose.
 */
export class OrdersRepository {
  #model;

  /** @param {import('mongoose').Model} model modelo de Mongoose de pedidos */
  constructor(model) {
    this.#model = model;
  }

  /** Nombre de la colección de MongoDB donde se guardan los documentos. */
  get collectionName() {
    return this.#model.collection.name;
  }

  /**
   * @param {unknown} id
   * @returns {boolean} true si el valor puede ser un identificador de pedido
   */
  isValidId(id) {
    return isObjectId(id);
  }

  /**
   * Entrega una página de pedidos, del más nuevo al más antiguo y con el resumen de su cliente,
   * y cuántos cumplen el filtro.
   * @param {{ status?: string }} criterios sin `status` cuenta los de cualquier estado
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
        .populate(CUSTOMER_SUMMARY)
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
   * @returns {Promise<object|null>} el pedido con el resumen de su cliente, o null
   */
  async getById(id) {
    return this.#model.findById(id).select(PUBLIC_PROJECTION).populate(CUSTOMER_SUMMARY).lean();
  }

  /**
   * @param {string} id
   * @returns {Promise<object|null>} los datos de seguimiento del pedido (estado, historial de
   *   estados, dirección, prioridad, comprobante y fechas), o null
   */
  async getTracking(id) {
    return this.#model.findById(id).select(TRACKING_PROJECTION).lean();
  }

  /**
   * @param {object} datos datos ya validados por el service
   * @returns {Promise<object>} el pedido creado, con el resumen de su cliente
   */
  async create(datos) {
    const documento = await this.#model.create(datos);
    return this.getById(documento._id);
  }

  /**
   * Modifica los datos de un pedido solo si sigue en el estado esperado, en una sola operación.
   * @param {string} id
   * @param {string} status estado en que debe estar el pedido
   * @param {object} cambios campos ya validados por el service
   * @returns {Promise<object|null>} el pedido actualizado, o null si no existe o no está en `status`
   */
  async updateIfStatus(id, status, cambios) {
    return this.#model
      .findOneAndUpdate({ _id: id, status }, { $set: cambios }, { returnDocument: 'after', runValidators: true })
      .select(PUBLIC_PROJECTION)
      .populate(CUSTOMER_SUMMARY)
      .lean();
  }

  /**
   * Cambia el estado de un pedido solo si sigue en el estado esperado, en una sola operación:
   * si otra petición lo cambió antes, no se modifica nada. El paso queda en el historial.
   * @param {string|object} id
   * @param {string} from estado en que debe estar el pedido
   * @param {string} to estado nuevo
   * @returns {Promise<object|null>} el pedido actualizado, o null si no estaba en `from`
   */
  async updateStatus(id, from, to) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, status: from },
        { $set: { status: to }, $push: { statusHistory: { status: to, changedAt: new Date() } } },
        { returnDocument: 'after' },
      )
      .select(PUBLIC_PROJECTION)
      .populate(CUSTOMER_SUMMARY)
      .lean();
  }

  /**
   * Deshace el último cambio de estado: el pedido vuelve al estado anterior y el paso sale del
   * historial, como si no hubiera ocurrido. Solo se aplica si el pedido sigue en `from`.
   * @param {string|object} id
   * @param {string} from estado que se deshace
   * @param {string} to estado al que vuelve
   * @returns {Promise<boolean>} true si el pedido volvió a `to`
   */
  async revertStatus(id, from, to) {
    const resultado = await this.#model.updateOne(
      { _id: id, status: from },
      { $set: { status: to }, $pop: { statusHistory: 1 } },
    );
    return resultado.modifiedCount === 1;
  }

  /**
   * Registra el comprobante de un pedido y devuelve el que tenía antes: se obtiene en la misma
   * operación, así quien llama sabe exactamente qué archivo quedó reemplazado. Es una sola
   * escritura: si responde, el comprobante quedó registrado.
   * @param {string} id
   * @param {object} proof metadatos del archivo ya guardado
   * @param {string} excludedStatus estado en que el pedido no admite un comprobante
   * @returns {Promise<{ previous: object|null }|null>} null si el pedido no existe o está en
   *   ese estado
   */
  async replaceProof(id, proof, excludedStatus) {
    const anterior = await this.#model
      .findOneAndUpdate(
        { _id: id, status: { $ne: excludedStatus } },
        { $set: { proof } },
        { returnDocument: 'before', runValidators: true },
      )
      .select('proof')
      .lean();
    if (!anterior) return null;

    return { previous: anterior.proof ?? null };
  }

  /**
   * @param {string|object} id
   * @returns {Promise<void>}
   */
  async deleteById(id) {
    await this.#model.deleteOne({ _id: id });
  }

  /**
   * Elimina un pedido solo si está en uno de los estados indicados, en una sola operación.
   * @param {string} id
   * @param {readonly string[]} statuses estados en que se permite eliminarlo
   * @returns {Promise<object|null>} el documento eliminado, completo (sirve para `restore`), o
   *   null si no existe o está en otro estado
   */
  async deleteIfStatus(id, statuses) {
    return this.#model.findOneAndDelete({ _id: id, status: { $in: statuses } }).lean();
  }

  /**
   * Vuelve a guardar, tal como estaba, un pedido que `deleteIfStatus` eliminó.
   * @param {object} documento el documento que devolvió `deleteIfStatus`
   * @returns {Promise<void>}
   */
  async restore(documento) {
    // Se inserta sin pasar por el modelo: conserva su identificador, sus fechas y su historial
    await this.#model.collection.insertOne(documento);
  }

  /**
   * @param {string|object} customerId
   * @returns {Promise<boolean>} true si el usuario tiene al menos un pedido
   */
  async existsByCustomer(customerId) {
    return (await this.#model.exists({ customer: customerId })) !== null;
  }

  /**
   * Inserta varios pedidos de una vez.
   * @param {object[]} pedidos datos ya validados
   * @returns {Promise<object[]>} los pedidos creados, en el mismo orden, sin poblar
   */
  async insertMany(pedidos) {
    const documentos = await this.#model.insertMany(pedidos);
    return documentos.map((documento) => {
      const { __v, statusHistory, ...pedido } = documento.toObject();
      return pedido;
    });
  }

  /**
   * Cambia el estado de varios pedidos y deja el paso en el historial de cada uno. Solo cambia
   * los que siguen en el estado esperado.
   * @param {Array<string|object>} ids
   * @param {{ from: string, to: string }} estados estado en que deben estar y estado en que quedan
   * @returns {Promise<number>} cantidad de pedidos modificados
   */
  async setStatus(ids, { from, to: status }) {
    const resultado = await this.#model.updateMany(
      { _id: { $in: ids }, status: from },
      { $set: { status }, $push: { statusHistory: { status, changedAt: new Date() } } },
    );
    return resultado.modifiedCount;
  }
}

export const ordersRepository = new OrdersRepository(OrderModel);
