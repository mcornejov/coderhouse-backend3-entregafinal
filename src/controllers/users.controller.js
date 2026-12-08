import { usersService } from '../services/users.service.js';
import { sendPage, sendSuccess } from '../utils/responses.js';

/**
 * Puerta de entrada HTTP de usuarios: toma los datos de la petición, delega en el service
 * y arma la respuesta. Los errores llegan solos al middleware de errores (Express 5).
 */
export class UsersController {
  #service;

  /** @param {object} service objeto con la interfaz de UsersService */
  constructor(service) {
    this.#service = service;
  }

  list = async (req, res) => {
    const { role, page, limit } = req.query;
    sendPage(res, await this.#service.list({ role, page, limit }));
  };

  getById = async (req, res) => {
    sendSuccess(res, await this.#service.getById(req.params.uid));
  };

  create = async (req, res) => {
    sendSuccess(res, await this.#service.create(req.body), 201);
  };

  update = async (req, res) => {
    sendSuccess(res, await this.#service.update(req.params.uid, req.body));
  };

  remove = async (req, res) => {
    sendSuccess(res, await this.#service.remove(req.params.uid));
  };

  // El archivo llega en req.file: lo dejó ahí el middleware de carga que el router pone antes
  uploadDocument = async (req, res) => {
    const carga = { file: req.file, type: req.body?.type };
    sendSuccess(res, await this.#service.addDocument(req.params.uid, carga));
  };
}

export const usersController = new UsersController(usersService);
