import { expect } from 'chai';
import { HealthService } from '../../src/services/health.service.js';
import { AppError } from '../../src/errors/index.js';

describe('HealthService: estado de la API', () => {
  const crear = (cambios = {}) =>
    new HealthService({
      environment: 'production',
      isDatabaseConnected: () => true,
      uptime: () => 3725.918,
      now: () => new Date('2026-12-07T10:45:12.304Z'),
      ...cambios,
    });

  it('informa entorno, segundos en marcha (enteros), fecha de la consulta y estado de la base', () => {
    expect(crear().check()).to.deep.equal({
      environment: 'production',
      uptime: 3725,
      timestamp: '2026-12-07T10:45:12.304Z',
      database: 'connected',
    });
  });

  it('lanza SERVICE_UNAVAILABLE (503) cuando la base de datos no está conectada', () => {
    expect(() => crear({ isDatabaseConnected: () => false }).check())
      .to.throw(AppError)
      .that.includes({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 });
  });

  it('por defecto usa el tiempo real del proceso y la fecha actual', () => {
    const antes = Date.now();
    const estado = new HealthService({ environment: 'test', isDatabaseConnected: () => true }).check();

    expect(estado.uptime).to.be.within(0, Math.ceil(process.uptime()));
    expect(new Date(estado.timestamp).getTime()).to.be.within(antes, Date.now());
  });
});
