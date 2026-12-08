import { productsRepository } from '../repositories/products.repository.js';
import { PRODUCT_LIMITS, PRODUCT_STATUS, PRODUCT_STATUS_FILTER_ALL } from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { parsePagination, toPage } from '../utils/pagination.js';
import {
  isNonNegativeInteger,
  isNonNegativeNumber,
  isPlainObject,
  isTextBetween,
  pickDefined,
} from '../utils/validators.js';

// Campos que el cliente puede enviar. `status` no está: lo decide el service a partir del stock.
const EDITABLE_FIELDS = Object.freeze(['name', 'description', 'price', 'stock']);

/**
 * Regla de negocio: un producto sin unidades está agotado; con al menos una, disponible.
 * @param {number} stock
 * @returns {string} valor de PRODUCT_STATUS
 */
export const statusForStock = (stock) =>
  stock > 0 ? PRODUCT_STATUS.AVAILABLE : PRODUCT_STATUS.OUT_OF_STOCK;

/**
 * Reglas de negocio de productos. No conoce Express ni Mongoose: recibe datos simples,
 * usa el repository inyectado y comunica los problemas lanzando AppError.
 */
export class ProductsService {
  #repository;

  /** @param {object} repository objeto con la interfaz de ProductsRepository */
  constructor(repository) {
    this.#repository = repository;
  }

  /**
   * Lista productos. Por defecto solo los disponibles: quien consulta el catálogo
   * no debería ver productos que no puede pedir.
   * @param {{ status?: string, page?: string, limit?: string }} [query] `status`: `available`,
   *   `out_of_stock` o `all`; y la página pedida
   * @returns {Promise<{ items: object[], page: number, limit: number, total: number,
   *   totalPages: number }>}
   * @throws {AppError} INVALID_PAGINATION, o VALIDATION_ERROR si el estado no existe
   */
  async list(query = {}) {
    const { status = PRODUCT_STATUS.AVAILABLE } = query;
    const pagina = parsePagination(query);

    const admitidos = [...Object.values(PRODUCT_STATUS), PRODUCT_STATUS_FILTER_ALL];
    if (!admitidos.includes(status)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, `El filtro status debe ser uno de: ${admitidos.join(', ')}`);
    }
    const filtro = status === PRODUCT_STATUS_FILTER_ALL ? {} : { status };
    return toPage(await this.#repository.getPage(filtro, pagina), pagina);
  }

  /**
   * @param {string} id
   * @returns {Promise<object>}
   * @throws {AppError} INVALID_ID o PRODUCT_NOT_FOUND
   */
  async getById(id) {
    this.#assertValidId(id);
    const producto = await this.#repository.getById(id);
    if (!producto) throw new AppError(ERRORS.PRODUCT_NOT_FOUND);
    return producto;
  }

  /**
   * @param {unknown} body datos recibidos del cliente
   * @returns {Promise<object>} el producto creado
   * @throws {AppError} VALIDATION_ERROR
   */
  async create(body) {
    if (!isPlainObject(body)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, 'El cuerpo de la petición debe ser un objeto JSON');
    }

    const datos = pickDefined(body, EDITABLE_FIELDS);
    const faltantes = ['name', 'price'].filter((campo) => datos[campo] === undefined);
    if (faltantes.length > 0) {
      throw new AppError(
        ERRORS.VALIDATION_ERROR,
        `Faltan campos obligatorios: ${faltantes.join(', ')}`,
      );
    }
    this.#assertValidFields(datos);

    const stock = datos.stock ?? 0;
    return this.#repository.create({ ...datos, stock, status: statusForStock(stock) });
  }

  /**
   * Actualiza los campos enviados. Si cambia el stock, recalcula el estado.
   * @param {string} id
   * @param {unknown} body
   * @returns {Promise<object>} el producto actualizado
   * @throws {AppError} INVALID_ID, VALIDATION_ERROR o PRODUCT_NOT_FOUND
   */
  async update(id, body) {
    this.#assertValidId(id);
    if (!isPlainObject(body)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, 'El cuerpo de la petición debe ser un objeto JSON');
    }

    const cambios = pickDefined(body, EDITABLE_FIELDS);
    if (Object.keys(cambios).length === 0) {
      throw new AppError(
        ERRORS.VALIDATION_ERROR,
        `Debes enviar al menos un campo para actualizar: ${EDITABLE_FIELDS.join(', ')}`,
      );
    }
    this.#assertValidFields(cambios);
    if (cambios.stock !== undefined) cambios.status = statusForStock(cambios.stock);

    const actualizado = await this.#repository.updateById(id, cambios);
    if (!actualizado) throw new AppError(ERRORS.PRODUCT_NOT_FOUND);
    return actualizado;
  }

  /**
   * @param {string} id
   * @returns {Promise<object>} el producto eliminado
   * @throws {AppError} INVALID_ID o PRODUCT_NOT_FOUND
   */
  async remove(id) {
    this.#assertValidId(id);
    const eliminado = await this.#repository.softDeleteById(id);
    if (!eliminado) throw new AppError(ERRORS.PRODUCT_NOT_FOUND);
    return eliminado;
  }

  #assertValidId(id) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
  }

  /** Valida solo los campos presentes; sirve para crear y para actualizar. */
  #assertValidFields(datos) {
    const problemas = [];
    const { NAME_MIN_LENGTH, NAME_MAX_LENGTH, DESCRIPTION_MAX_LENGTH } = PRODUCT_LIMITS;

    if (datos.name !== undefined && !isTextBetween(datos.name, NAME_MIN_LENGTH, NAME_MAX_LENGTH)) {
      problemas.push(`name debe ser un texto de ${NAME_MIN_LENGTH} a ${NAME_MAX_LENGTH} caracteres`);
    }
    if (
      datos.description !== undefined &&
      !isTextBetween(datos.description, 0, DESCRIPTION_MAX_LENGTH)
    ) {
      problemas.push(`description debe ser un texto de hasta ${DESCRIPTION_MAX_LENGTH} caracteres`);
    }
    if (datos.price !== undefined && !isNonNegativeNumber(datos.price)) {
      problemas.push('price debe ser un número mayor o igual a 0');
    }
    if (datos.stock !== undefined && !isNonNegativeInteger(datos.stock)) {
      problemas.push('stock debe ser un número entero mayor o igual a 0');
    }

    if (problemas.length > 0) {
      throw new AppError(ERRORS.VALIDATION_ERROR, `Datos inválidos: ${problemas.join('; ')}`);
    }
  }
}

export const productsService = new ProductsService(productsRepository);
