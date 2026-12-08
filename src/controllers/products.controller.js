import { productsService } from '../services/products.service.js';
import { sendPage, sendSuccess } from '../utils/responses.js';

/**
 * Puerta de entrada HTTP de productos: toma los datos de la petición, delega en el service
 * y arma la respuesta. No valida reglas de negocio ni sabe dónde se guardan los datos.
 *
 * Los métodos no usan try/catch: en Express 5 una promesa rechazada dentro de un handler
 * llega sola al middleware de errores.
 */
export class ProductsController {
  #service;

  /** @param {object} service objeto con la interfaz de ProductsService */
  constructor(service) {
    this.#service = service;
  }

  list = async (req, res) => {
    const { status, page, limit } = req.query;
    sendPage(res, await this.#service.list({ status, page, limit }));
  };

  getById = async (req, res) => {
    sendSuccess(res, await this.#service.getById(req.params.pid));
  };

  create = async (req, res) => {
    sendSuccess(res, await this.#service.create(req.body), 201);
  };

  update = async (req, res) => {
    sendSuccess(res, await this.#service.update(req.params.pid, req.body));
  };

  remove = async (req, res) => {
    sendSuccess(res, await this.#service.remove(req.params.pid));
  };
}

export const productsController = new ProductsController(productsService);
