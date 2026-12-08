import ProductModel from '../models/product.model.js';
import { isObjectId } from './objectId.js';

// Campos internos que nunca salen del repository
const PUBLIC_PROJECTION = '-__v -deletedAt';
// Los más nuevos primero; _id desempata para que el orden sea estable
const DEFAULT_SORT = { createdAt: -1, _id: -1 };
// Filtro que se aplica a todas las consultas: los productos eliminados no existen para el resto de la app
const NOT_DELETED = { deletedAt: null };

/**
 * Acceso a datos de productos. Es la única capa de productos que conoce Mongoose:
 * recibe criterios neutros y devuelve objetos planos, nunca documentos de Mongoose.
 */
export class ProductsRepository {
  #model;

  /** @param {import('mongoose').Model} model modelo de Mongoose de productos */
  constructor(model) {
    this.#model = model;
  }

  /**
   * Indica si un texto puede ser un identificador de producto.
   * El formato del id es un detalle de la persistencia, por eso se resuelve aquí.
   * @param {unknown} id
   * @returns {boolean}
   */
  isValidId(id) {
    return isObjectId(id);
  }

  /**
   * Entrega una página de productos no eliminados, del más nuevo al más antiguo, y cuántos
   * cumplen el filtro.
   * @param {{ status?: string }} criterios sin `status` cuenta los de cualquier estado
   * @param {{ skip: number, limit: number }} pagina documentos que se saltan y tamaño de la página
   * @returns {Promise<{ items: object[], total: number }>}
   */
  async getPage({ status } = {}, { skip, limit }) {
    const filtro = { ...NOT_DELETED };
    if (status !== undefined) filtro.status = status;

    const [items, total] = await Promise.all([
      this.#model.find(filtro).select(PUBLIC_PROJECTION).sort(DEFAULT_SORT).skip(skip).limit(limit).lean(),
      this.#model.countDocuments(filtro),
    ]);
    return { items, total };
  }

  /**
   * @param {string} id
   * @returns {Promise<object|null>} el producto o null si no existe o fue eliminado
   */
  async getById(id) {
    return this.#model.findOne({ _id: id, ...NOT_DELETED }).select(PUBLIC_PROJECTION).lean();
  }

  /**
   * @param {object} datos datos ya validados por el service
   * @returns {Promise<object>} el producto creado
   */
  async create(datos) {
    const documento = await this.#model.create(datos);
    return this.getById(documento._id);
  }

  /**
   * Actualiza los campos indicados de un producto no eliminado.
   * @param {string} id
   * @param {object} cambios
   * @returns {Promise<object|null>} el producto actualizado o null si no existe
   */
  async updateById(id, cambios) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, ...NOT_DELETED },
        { $set: cambios },
        { returnDocument: 'after', runValidators: true },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Marca un producto como eliminado sin borrar su documento.
   * @param {string} id
   * @returns {Promise<object|null>} el producto eliminado o null si no existía
   */
  async softDeleteById(id) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, ...NOT_DELETED },
        { $set: { deletedAt: new Date() } },
        { returnDocument: 'after' },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }
}

export const productsRepository = new ProductsRepository(ProductModel);
