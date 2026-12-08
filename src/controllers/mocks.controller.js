import { mocksService } from '../services/mocks.service.js';
import { sendSuccess } from '../utils/responses.js';

/**
 * Puerta de entrada HTTP de los datos de prueba: toma los datos de la petición, delega en el
 * service y arma la respuesta. Los errores llegan solos al middleware de errores (Express 5).
 */
export class MocksController {
  #service;

  /** @param {object} service objeto con la interfaz de MocksService */
  constructor(service) {
    this.#service = service;
  }

  previewUsers = (req, res) => {
    sendSuccess(res, this.#service.previewUsers(req.query.qty));
  };

  previewDrivers = (req, res) => {
    sendSuccess(res, this.#service.previewDrivers(req.query.qty));
  };

  previewOrders = (req, res) => {
    sendSuccess(res, this.#service.previewOrders(req.query.qty));
  };

  previewDeliveries = (req, res) => {
    sendSuccess(res, this.#service.previewDeliveries(req.query.qty));
  };

  seedUsers = async (req, res) => {
    sendSuccess(res, await this.#service.seedUsers(req.query.qty), 201);
  };

  generateData = async (req, res) => {
    sendSuccess(res, await this.#service.generateData(req.body), 201);
  };
}

export const mocksController = new MocksController(mocksService);
