import { deliveriesService } from '../services/deliveries.service.js';
import { sendPage, sendSuccess } from '../utils/responses.js';

/**
 * Puerta de entrada HTTP de entregas: toma los datos de la petición, delega en el service
 * y arma la respuesta. Los errores llegan solos al middleware de errores (Express 5).
 */
export class DeliveriesController {
  #service;

  /** @param {object} service objeto con la interfaz de DeliveriesService */
  constructor(service) {
    this.#service = service;
  }

  list = async (req, res) => {
    const { status, page, limit } = req.query;
    sendPage(res, await this.#service.list({ status, page, limit }));
  };

  getById = async (req, res) => {
    sendSuccess(res, await this.#service.getById(req.params.did));
  };

  assign = async (req, res) => {
    sendSuccess(res, await this.#service.assign(req.body), 201);
  };
}

export const deliveriesController = new DeliveriesController(deliveriesService);
