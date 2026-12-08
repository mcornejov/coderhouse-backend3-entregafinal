import { healthService } from '../services/health.service.js';
import { sendSuccess } from '../utils/responses.js';

/** Puerta de entrada HTTP del health check. */
export class HealthController {
  #service;

  /** @param {object} service objeto con la interfaz de HealthService */
  constructor(service) {
    this.#service = service;
  }

  check = (req, res) => {
    sendSuccess(res, this.#service.check());
  };
}

export const healthController = new HealthController(healthService);
