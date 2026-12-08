import bcrypt from 'bcrypt';
import { usersRepository } from '../repositories/users.repository.js';
import { ordersRepository } from '../repositories/orders.repository.js';
import { deliveriesRepository } from '../repositories/deliveries.repository.js';
import { documentsService } from './documents.service.js';
import {
  DEFAULT_USER_ROLE,
  PASSWORD_SALT_ROUNDS,
  UPLOAD_FIELDS,
  UPLOAD_LIMITS,
  USER_DOCUMENT_TYPES,
  USER_LIMITS,
  USER_ROLES,
} from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';
import { isEmail, isPlainObject, isTextBetween, pickDefined } from '../utils/validators.js';
import { parsePagination, toPage } from '../utils/pagination.js';
import { logger as appLogger } from '../utils/logger.js';

const CREATE_FIELDS = Object.freeze(['firstName', 'lastName', 'email', 'password', 'role']);
// El email identifica al usuario y la contraseña tiene su propio flujo: no se editan por aquí
const UPDATE_FIELDS = Object.freeze(['firstName', 'lastName', 'role']);
const REQUIRED_FIELDS = Object.freeze(['firstName', 'lastName', 'email', 'password']);
const ROLES = Object.values(USER_ROLES);

const hashWithBcrypt = (password) => bcrypt.hash(password, PASSWORD_SALT_ROUNDS);

/**
 * Reglas de negocio de usuarios. No conoce Express ni Mongoose.
 */
export class UsersService {
  #repository;
  #orders;
  #deliveries;
  #hashPassword;
  #logger;
  #documents;

  /**
   * @param {object} repository objeto con la interfaz de UsersRepository
   * @param {{ ordersRepository: object, deliveriesRepository: object,
   *   hashPassword?: (password: string) => Promise<string>, logger?: object,
   *   documents?: object }} dependencias
   *   repositories para saber si un usuario tiene pedidos o entregas, la función de hash
   *   (se puede reemplazar en pruebas para no pagar el costo de bcrypt), el destino del
   *   registro de eventos (por defecto, el logger de la aplicación) y el service que guarda
   *   los archivos subidos (por defecto, el de la aplicación)
   */
  constructor(
    repository,
    {
      ordersRepository: orders,
      deliveriesRepository: deliveries,
      hashPassword = hashWithBcrypt,
      logger = appLogger,
      documents = documentsService,
    },
  ) {
    this.#repository = repository;
    this.#orders = orders;
    this.#deliveries = deliveries;
    this.#hashPassword = hashPassword;
    this.#logger = logger;
    this.#documents = documents;
  }

  /**
   * @param {{ role?: string, page?: string, limit?: string }} [query] rol por el que filtrar (sin
   *   él cuentan todos) y página pedida
   * @returns {Promise<{ items: object[], page: number, limit: number, total: number,
   *   totalPages: number }>}
   * @throws {AppError} INVALID_PAGINATION o INVALID_USER_ROLE
   */
  async list(query = {}) {
    const { role } = query;
    const pagina = parsePagination(query);
    if (role !== undefined && !ROLES.includes(role)) {
      throw new AppError(ERRORS.INVALID_USER_ROLE, `El filtro role debe ser uno de: ${ROLES.join(', ')}`);
    }
    return toPage(await this.#repository.getPage({ role }, pagina), pagina);
  }

  /**
   * @param {string} id
   * @returns {Promise<object>}
   * @throws {AppError} INVALID_ID o USER_NOT_FOUND
   */
  async getById(id) {
    this.#assertValidId(id);
    const usuario = await this.#repository.getById(id);
    if (!usuario) throw new AppError(ERRORS.USER_NOT_FOUND);
    return usuario;
  }

  /**
   * Registra un usuario: normaliza el email, rechaza duplicados y guarda solo el hash
   * de la contraseña.
   * @param {unknown} body
   * @returns {Promise<object>} el usuario creado, sin contraseña
   * @throws {AppError} VALIDATION_ERROR, INVALID_USER_ROLE o USER_ALREADY_EXISTS
   */
  async create(body) {
    if (!isPlainObject(body)) {
      throw new AppError(ERRORS.VALIDATION_ERROR, 'El cuerpo de la petición debe ser un objeto JSON');
    }

    const datos = pickDefined(body, CREATE_FIELDS);
    const faltantes = REQUIRED_FIELDS.filter((campo) => datos[campo] === undefined);
    if (faltantes.length > 0) {
      throw new AppError(
        ERRORS.VALIDATION_ERROR,
        `Faltan campos obligatorios: ${faltantes.join(', ')}`,
      );
    }
    if (typeof datos.email === 'string') datos.email = datos.email.trim().toLowerCase();
    this.#assertValidFields(datos);

    if (await this.#repository.getByEmail(datos.email)) {
      throw new AppError(ERRORS.USER_ALREADY_EXISTS);
    }

    const usuario = await this.#repository.create({
      ...datos,
      role: datos.role ?? DEFAULT_USER_ROLE,
      password: await this.#hashPassword(datos.password),
    });

    // Se registra el identificador y el rol: el email y la contraseña no van al registro
    this.#logger.info(`Usuario registrado: ${usuario._id} (rol ${usuario.role})`);
    return usuario;
  }

  /**
   * @param {string} id
   * @param {unknown} body
   * @returns {Promise<object>} el usuario actualizado
   * @throws {AppError} INVALID_ID, VALIDATION_ERROR, INVALID_USER_ROLE, USER_NOT_FOUND o
   *   USER_HAS_RELATED_DATA
   */
  async update(id, body) {
    this.#assertValidId(id);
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
    this.#assertValidFields(cambios);

    const usuario = await this.#repository.getById(id);
    if (!usuario) throw new AppError(ERRORS.USER_NOT_FOUND);
    const cambiaRol = cambios.role !== undefined && cambios.role !== usuario.role;
    if (!cambiaRol) {
      // El rol no cambia: no se escribe, para no pisar un cambio de rol que ocurra entre la
      // lectura y esta actualización (ese cambio sí revisó los pedidos y las entregas)
      const { role, ...resto } = cambios;
      if (Object.keys(resto).length === 0) return usuario;
      return this.#found(await this.#repository.updateById(id, resto));
    }

    // Un cliente con pedidos o un repartidor con entregas no puede pasar a otro rol
    const mensaje = 'No se puede cambiar el rol de un usuario que tiene pedidos o entregas asociados';
    if (await this.#hasRelatedData(id)) throw new AppError(ERRORS.USER_HAS_RELATED_DATA, mensaje);
    const actualizado = await this.#repository.updateIfAvailable(id, cambios);
    if (!actualizado) await this.#throwMissingOrReserved(id, mensaje);
    return actualizado;
  }

  /**
   * @param {string} id
   * @returns {Promise<object>} el usuario eliminado
   * @throws {AppError} INVALID_ID, USER_NOT_FOUND o USER_HAS_RELATED_DATA
   */
  async remove(id) {
    this.#assertValidId(id);
    // Eliminarlo dejaría pedidos sin cliente o entregas sin repartidor
    const mensaje = 'No se puede eliminar un usuario que tiene pedidos o entregas asociados';
    if (await this.#hasRelatedData(id)) throw new AppError(ERRORS.USER_HAS_RELATED_DATA, mensaje);
    const eliminado = await this.#repository.deleteIfAvailable(id);
    if (!eliminado) await this.#throwMissingOrReserved(id, mensaje);

    // Sus archivos ya no pertenecen a nadie: se borran del servidor junto con el usuario
    await this.#documents.remove(eliminado.documents);
    this.#logger.info(`Usuario eliminado: ${id}`);
    return eliminado;
  }

  /**
   * Asocia un documento a un usuario. El archivo ya fue recibido por el middleware de carga y
   * espera en la carpeta temporal: aquí se valida la petición, el archivo pasa a la carpeta de
   * su tipo y sus metadatos quedan registrados en el usuario. Si la carga se rechaza o falla,
   * el archivo no queda en el servidor.
   *
   * @param {string} id
   * @param {{ file?: object, type?: unknown }} carga archivo recibido y tipo de documento
   * @returns {Promise<object>} el usuario actualizado, con sus documentos
   * @throws {AppError} INVALID_ID, FILE_REQUIRED, INVALID_DOCUMENT_TYPE, USER_NOT_FOUND,
   *   DOCUMENT_LIMIT_REACHED o UPLOAD_ERROR
   */
  async addDocument(id, { file, type } = {}) {
    try {
      this.#assertValidId(id);
      this.#documents.assertReceived(file, UPLOAD_FIELDS.DOCUMENT);
      if (!USER_DOCUMENT_TYPES.includes(type)) {
        throw new AppError(
          ERRORS.INVALID_DOCUMENT_TYPE,
          `El campo type debe ser uno de: ${USER_DOCUMENT_TYPES.join(', ')}`,
        );
      }

      const usuario = await this.#repository.getById(id);
      if (!usuario) throw new AppError(ERRORS.USER_NOT_FOUND);
      this.#assertBelowDocumentLimit(usuario);

      const guardado = await this.#documents.store(file, type, (documento) =>
        this.#repository.addDocument(id, documento, UPLOAD_LIMITS.MAX_USER_DOCUMENTS),
      );
      // El registro no se aplicó: mientras se guardaba el archivo, el usuario fue eliminado u
      // otra carga completó su cupo de documentos
      if (!guardado) {
        this.#found(await this.#repository.getById(id));
        throw this.#documentLimitError();
      }

      const { document, result: actualizado } = guardado;
      // Se registra el nombre generado: el nombre original puede traer datos personales
      this.#logger.info(
        `Documento cargado: usuario ${id}, tipo ${type}, archivo ${document.fileName} (${document.size} bytes)`,
      );
      return actualizado;
    } catch (error) {
      await this.#documents.discard(file);
      throw error;
    }
  }

  #assertBelowDocumentLimit(usuario) {
    const cantidad = usuario.documents?.length ?? 0;
    if (cantidad >= UPLOAD_LIMITS.MAX_USER_DOCUMENTS) throw this.#documentLimitError();
  }

  #documentLimitError() {
    return new AppError(
      ERRORS.DOCUMENT_LIMIT_REACHED,
      `Un usuario puede tener hasta ${UPLOAD_LIMITS.MAX_USER_DOCUMENTS} documentos`,
    );
  }

  #found(usuario) {
    if (!usuario) throw new AppError(ERRORS.USER_NOT_FOUND);
    return usuario;
  }

  /**
   * La operación condicionada no se aplicó: o el usuario no existe, o es un repartidor que
   * otra petición acaba de reservar para una entrega.
   */
  async #throwMissingOrReserved(id, mensaje) {
    if (!(await this.#repository.getById(id))) throw new AppError(ERRORS.USER_NOT_FOUND);
    throw new AppError(ERRORS.USER_HAS_RELATED_DATA, mensaje);
  }

  #assertValidId(id) {
    if (!this.#repository.isValidId(id)) throw new AppError(ERRORS.INVALID_ID);
  }

  /** @returns {Promise<boolean>} true si el usuario es cliente de un pedido o repartidor de una entrega */
  async #hasRelatedData(id) {
    return (await this.#orders.existsByCustomer(id)) || (await this.#deliveries.existsByDriver(id));
  }

  /** Valida solo los campos presentes; sirve para crear y para actualizar. */
  #assertValidFields(datos) {
    const problemas = [];
    const { NAME_MAX_LENGTH, EMAIL_MAX_LENGTH, PASSWORD_MIN_LENGTH, PASSWORD_MAX_BYTES } = USER_LIMITS;

    for (const campo of ['firstName', 'lastName']) {
      if (datos[campo] !== undefined && !isTextBetween(datos[campo], 1, NAME_MAX_LENGTH)) {
        problemas.push(`${campo} debe ser un texto de 1 a ${NAME_MAX_LENGTH} caracteres`);
      }
    }
    if (datos.email !== undefined && !isEmail(datos.email, EMAIL_MAX_LENGTH)) {
      problemas.push('email debe ser una dirección de correo válida');
    }
    if (datos.password !== undefined) {
      const esTexto = typeof datos.password === 'string';
      if (
        !esTexto ||
        datos.password.length < PASSWORD_MIN_LENGTH ||
        Buffer.byteLength(datos.password, 'utf8') > PASSWORD_MAX_BYTES
      ) {
        problemas.push(
          `password debe ser un texto de al menos ${PASSWORD_MIN_LENGTH} caracteres y como máximo ${PASSWORD_MAX_BYTES} bytes`,
        );
      }
    }
    if (problemas.length > 0) {
      throw new AppError(ERRORS.VALIDATION_ERROR, `Datos inválidos: ${problemas.join('; ')}`, {
        details: problemas,
      });
    }
    if (datos.role !== undefined && !ROLES.includes(datos.role)) {
      throw new AppError(ERRORS.INVALID_USER_ROLE, `role debe ser uno de: ${ROLES.join(', ')}`);
    }
  }
}

export const usersService = new UsersService(usersRepository, {
  ordersRepository,
  deliveriesRepository,
});
