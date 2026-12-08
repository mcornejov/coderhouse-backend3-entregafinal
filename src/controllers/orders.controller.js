import { ordersService } from '../services/orders.service.js';
import { sendPage, sendSuccess } from '../utils/responses.js';

/**
 * Puerta de entrada HTTP de pedidos: toma los datos de la petición, delega en el service
 * y arma la respuesta. Los errores llegan solos al middleware de errores (Express 5).
 */
export class OrdersController {
  #service;

  /** @param {object} service objeto con la interfaz de OrdersService */
  constructor(service) {
    this.#service = service;
  }

  list = async (req, res) => {
    const { status, page, limit } = req.query;
    sendPage(res, await this.#service.list({ status, page, limit }));
  };

  getById = async (req, res) => {
    sendSuccess(res, await this.#service.getById(req.params.oid));
  };

  create = async (req, res) => {
    sendSuccess(res, await this.#service.create(req.body), 201);
  };

  update = async (req, res) => {
    sendSuccess(res, await this.#service.update(req.params.oid, req.body));
  };

  remove = async (req, res) => {
    sendSuccess(res, await this.#service.remove(req.params.oid));
  };

  getTracking = async (req, res) => {
    sendSuccess(res, await this.#service.getTracking(req.params.oid));
  };

  changeStatus = async (req, res) => {
    sendSuccess(res, await this.#service.changeStatus(req.params.oid, req.body));
  };

  // El archivo llega en req.file: lo dejó ahí el middleware de carga que el router pone antes
  uploadProof = async (req, res) => {
    const carga = { file: req.file, type: req.body?.type };
    sendSuccess(res, await this.#service.addProof(req.params.oid, carga));
  };
}

export const ordersController = new OrdersController(ordersService);
