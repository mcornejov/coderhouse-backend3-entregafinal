import UserModel from '../models/user.model.js';
import { LIST_MAX_RESULTS } from '../constants/index.js';
import { isObjectId } from './objectId.js';
import { AppError, ERRORS } from '../errors/index.js';

// El hash de la contraseña queda fuera por el `select: false` del modelo; aquí se quita además __v
const PUBLIC_PROJECTION = '-__v';
const DEFAULT_SORT = { createdAt: -1, _id: -1 };
// Código con que MongoDB rechaza un valor repetido en un índice único
const DUPLICATE_KEY_CODE = 11000;

/**
 * Acceso a datos de usuarios. Es la única capa de usuarios que conoce Mongoose.
 * Ningún método devuelve el hash de la contraseña.
 */
export class UsersRepository {
  #model;

  /** @param {import('mongoose').Model} model modelo de Mongoose de usuarios */
  constructor(model) {
    this.#model = model;
  }

  /** Nombre de la colección de MongoDB donde se guardan los documentos. */
  get collectionName() {
    return this.#model.collection.name;
  }

  /**
   * @param {unknown} id
   * @returns {boolean} true si el texto puede ser un identificador de usuario
   */
  isValidId(id) {
    return isObjectId(id);
  }

  /**
   * Lista usuarios, del más nuevo al más antiguo, hasta el tope de una consulta interna.
   * @param {{ role?: string }} [criterios] sin `role` devuelve los de cualquier rol
   * @returns {Promise<object[]>}
   */
  async getAll({ role } = {}) {
    const filtro = role === undefined ? {} : { role };

    return this.#model
      .find(filtro)
      .select(PUBLIC_PROJECTION)
      .sort(DEFAULT_SORT)
      .limit(LIST_MAX_RESULTS)
      .lean();
  }

  /**
   * Entrega una página de usuarios, del más nuevo al más antiguo, y cuántos cumplen el filtro.
   * @param {{ role?: string }} criterios sin `role` cuenta los de cualquier rol
   * @param {{ skip: number, limit: number }} pagina documentos que se saltan y tamaño de la página
   * @returns {Promise<{ items: object[], total: number }>}
   */
  async getPage({ role } = {}, { skip, limit }) {
    const sinFiltro = role === undefined;
    const filtro = sinFiltro ? {} : { role };

    const [items, total] = await Promise.all([
      this.#model.find(filtro).select(PUBLIC_PROJECTION).sort(DEFAULT_SORT).skip(skip).limit(limit).lean(),
      // Sin filtro, el total sale de los datos de la colección, sin recorrerla
      sinFiltro ? this.#model.estimatedDocumentCount() : this.#model.countDocuments(filtro),
    ]);
    return { items, total };
  }

  /**
   * @param {string} id
   * @returns {Promise<object|null>}
   */
  async getById(id) {
    return this.#model.findById(id).select(PUBLIC_PROJECTION).lean();
  }

  /**
   * @param {string} email email ya normalizado (minúsculas, sin espacios)
   * @returns {Promise<object|null>}
   */
  async getByEmail(email) {
    return this.#model.findOne({ email }).select(PUBLIC_PROJECTION).lean();
  }

  /**
   * @param {object} datos datos ya validados, con la contraseña hasheada
   * @returns {Promise<object>} el usuario creado, sin contraseña
   * @throws {AppError} USER_ALREADY_EXISTS si otro registro ganó la carrera por el mismo email
   */
  async create(datos) {
    try {
      const documento = await this.#model.create(datos);
      return await this.getById(documento._id);
    } catch (error) {
      // El índice único es la garantía final: dos altas simultáneas con el mismo email pasan
      // la verificación previa del service, pero solo una llega a guardarse.
      if (error?.code === DUPLICATE_KEY_CODE) throw new AppError(ERRORS.USER_ALREADY_EXISTS);
      throw error;
    }
  }

  /**
   * Inserta varios usuarios de una vez.
   * @param {object[]} usuarios datos ya validados, con la contraseña hasheada
   * @returns {Promise<object[]>} los usuarios creados, sin contraseña
   */
  async insertMany(usuarios) {
    const documentos = await this.#model.insertMany(usuarios);
    const ids = documentos.map((documento) => documento._id);
    return this.#model.find({ _id: { $in: ids } }).select(PUBLIC_PROJECTION).sort(DEFAULT_SORT).lean();
  }

  /**
   * Reserva usuarios disponibles de un rol: cada uno pasa a no disponible en la misma operación
   * en que se lo elige, así dos peticiones simultáneas nunca reciben al mismo usuario.
   * @param {string} role
   * @param {number} limit cantidad máxima a reservar
   * @returns {Promise<object[]>} los usuarios reservados (pueden ser menos que `limit`)
   */
  async reserveAvailableByRole(role, limit) {
    const reservados = [];
    while (reservados.length < limit) {
      const usuario = await this.#model
        .findOneAndUpdate(
          { role, isAvailable: true },
          { $set: { isAvailable: false } },
          { returnDocument: 'after', sort: { createdAt: 1, _id: 1 } },
        )
        .select(PUBLIC_PROJECTION)
        .lean();
      if (!usuario) break;
      reservados.push(usuario);
    }
    return reservados;
  }

  /**
   * Reserva a un usuario concreto si tiene el rol indicado y está disponible, en una sola operación.
   * @param {string|object} id
   * @param {string} role
   * @returns {Promise<object|null>} el usuario reservado, o null si no estaba disponible
   */
  async reserveById(id, role) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, role, isAvailable: true },
        { $set: { isAvailable: false } },
        { returnDocument: 'after' },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Marca a varios usuarios como disponibles o no disponibles.
   * @param {Array<string|object>} ids
   * @param {boolean} isAvailable
   * @returns {Promise<number>} cantidad de usuarios modificados
   */
  async setAvailability(ids, isAvailable) {
    const resultado = await this.#model.updateMany({ _id: { $in: ids } }, { $set: { isAvailable } });
    return resultado.modifiedCount;
  }

  /**
   * @param {string} id
   * @param {object} cambios
   * @returns {Promise<object|null>} el usuario actualizado o null si no existe
   */
  async updateById(id, cambios) {
    return this.#model
      .findByIdAndUpdate(id, { $set: cambios }, { returnDocument: 'after', runValidators: true })
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Actualiza a un usuario solo si no está reservado para una entrega (`isAvailable: true`).
   * La condición va en la misma operación, igual que en la reserva: si las dos ocurren a la vez,
   * solo una se aplica.
   * @param {string} id
   * @param {object} cambios
   * @returns {Promise<object|null>} el usuario actualizado, o null si no existe o está reservado
   */
  async updateIfAvailable(id, cambios) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, isAvailable: true },
        { $set: cambios },
        { returnDocument: 'after', runValidators: true },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Agrega los metadatos de un documento al usuario, solo si todavía no llegó al máximo. La
   * condición va en la misma operación: dos cargas simultáneas no pueden superar el tope.
   * @param {string} id
   * @param {object} documento metadatos del archivo ya guardado
   * @param {number} maxDocuments cantidad máxima de documentos por usuario
   * @returns {Promise<object|null>} el usuario actualizado, o null si no existe o ya tiene el máximo
   */
  async addDocument(id, documento, maxDocuments) {
    return this.#model
      .findOneAndUpdate(
        { _id: id, [`documents.${maxDocuments - 1}`]: { $exists: false } },
        { $push: { documents: documento } },
        { returnDocument: 'after', runValidators: true },
      )
      .select(PUBLIC_PROJECTION)
      .lean();
  }

  /**
   * Elimina a un usuario solo si no está reservado para una entrega (`isAvailable: true`).
   * @param {string} id
   * @returns {Promise<object|null>} el usuario eliminado, o null si no existe o está reservado
   */
  async deleteIfAvailable(id) {
    return this.#model
      .findOneAndDelete({ _id: id, isAvailable: true })
      .select(PUBLIC_PROJECTION)
      .lean();
  }
}

export const usersRepository = new UsersRepository(UserModel);
