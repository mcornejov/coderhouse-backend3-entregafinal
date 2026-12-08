import { expect } from 'chai';
import { AppError, ERRORS } from '../../src/errors/index.js';
import { createErrorHandler } from '../../src/middlewares/error.middleware.js';

// Respuesta mínima de Express para probar el middleware sin levantar la aplicación
function crearRes({ headersSent = false } = {}) {
  return {
    headersSent,
    statusCode: undefined,
    body: undefined,
    status(codigo) {
      this.statusCode = codigo;
      return this;
    },
    type() {
      return this;
    },
    removeHeader() {},
    json(cuerpo) {
      this.body = cuerpo;
      return this;
    },
  };
}

const req = { method: 'GET', originalUrl: '/api/prueba' };

/** Logger simulado: guarda cada registro con su nivel para poder revisarlo. */
function crearLoggerEspia() {
  const registros = [];
  const nivel = (level) => (entrada) => {
    // El middleware registra un texto (advertencias) o un objeto `{ message, stack }` (errores)
    const { message, ...meta } = typeof entrada === 'string' ? { message: entrada } : entrada;
    registros.push({ level, message, meta });
  };
  return { registros, warning: nivel('warning'), error: nivel('error') };
}

/** Ejecuta el middleware con un logger simulado y devuelve lo que ocurrió. */
function manejar(error, { exposeDetails = false, res = crearRes() } = {}) {
  const logger = crearLoggerEspia();
  let delegado;
  createErrorHandler({ exposeDetails, logger })(error, req, res, (e) => {
    delegado = e;
  });
  return { res, registros: logger.registros, delegado };
}

describe('Diccionario de errores', () => {
  it('cada entrada tiene código, status HTTP de error y mensaje, y su clave es el código', () => {
    for (const [clave, definicion] of Object.entries(ERRORS)) {
      expect(definicion, clave).to.have.all.keys('code', 'statusCode', 'message');
      expect(definicion.code).to.equal(clave);
      expect(clave).to.match(/^[A-Z]+(_[A-Z]+)*$/);
      expect(definicion.statusCode).to.be.within(400, 599);
      expect(definicion.message).to.be.a('string').that.is.not.empty;
    }
  });

  it('está congelado: no se pueden agregar ni modificar errores en ejecución', () => {
    expect(Object.isFrozen(ERRORS)).to.equal(true);
    for (const definicion of Object.values(ERRORS)) {
      expect(Object.isFrozen(definicion)).to.equal(true);
    }
  });

  it('incluye los errores que pide la consigna con su status', () => {
    const esperados = {
      USER_NOT_FOUND: 404,
      ORDER_NOT_FOUND: 404,
      INVALID_MOCK_AMOUNT: 400,
      MOCK_GENERATION_ERROR: 500,
      INVALID_ORDER_STATUS: 400,
      ROUTE_NOT_FOUND: 404,
      INTERNAL_SERVER_ERROR: 500,
    };
    for (const [codigo, status] of Object.entries(esperados)) {
      expect(ERRORS[codigo]?.statusCode, codigo).to.equal(status);
    }
  });
});

describe('AppError', () => {
  it('toma código, status y mensaje de la entrada del diccionario', () => {
    const error = new AppError(ERRORS.ORDER_NOT_FOUND);

    expect(error).to.be.instanceOf(Error);
    expect(error.name).to.equal('AppError');
    expect(error.code).to.equal('ORDER_NOT_FOUND');
    expect(error.statusCode).to.equal(404);
    expect(error.message).to.equal(ERRORS.ORDER_NOT_FOUND.message);
    expect(error).to.not.have.property('details');
  });

  it('admite un mensaje específico, la causa original y detalles', () => {
    const causa = new Error('fallo del driver');
    const error = new AppError(ERRORS.MOCK_GENERATION_ERROR, 'No se guardaron los pedidos', {
      cause: causa,
      details: { coleccion: 'orders' },
    });

    expect(error.message).to.equal('No se guardaron los pedidos');
    expect(error.code).to.equal('MOCK_GENERATION_ERROR');
    expect(error.cause).to.equal(causa);
    expect(error.details).to.deep.equal({ coleccion: 'orders' });
  });

  it('su traza comienza donde se lanzó, no en el constructor', () => {
    const error = new AppError(ERRORS.VALIDATION_ERROR);
    expect(error.stack.split('\n')[1]).to.not.include('new AppError');
  });
});

describe('Middleware global de errores', () => {
  it('responde un AppError con su status, código y mensaje', () => {
    const { res } = manejar(new AppError(ERRORS.USER_NOT_FOUND));

    expect(res.statusCode).to.equal(404);
    expect(res.body).to.deep.equal({
      status: 'error',
      error: 'USER_NOT_FOUND',
      message: ERRORS.USER_NOT_FOUND.message,
    });
  });

  it('registra un error esperado (4xx) como warning, con el código, la ruta y el mensaje', () => {
    const { registros } = manejar(new AppError(ERRORS.USER_NOT_FOUND));

    expect(registros).to.have.length(1);
    expect(registros[0].level).to.equal('warning');
    expect(registros[0].message).to.equal(
      `404 USER_NOT_FOUND en GET /api/prueba: ${ERRORS.USER_NOT_FOUND.message}`,
    );
    // Un error esperado no necesita traza: no es una falla del código
    expect(registros[0].meta).to.deep.equal({});
  });

  it('una falla inesperada responde 500 con mensaje genérico y queda registrada', () => {
    const { res, registros } = manejar(new TypeError('leyendo la propiedad secreta de undefined'));

    expect(res.statusCode).to.equal(500);
    expect(res.body).to.deep.equal({
      status: 'error',
      error: 'INTERNAL_SERVER_ERROR',
      message: ERRORS.INTERNAL_SERVER_ERROR.message,
    });
    expect(registros).to.have.length(1);
    expect(registros[0].level).to.equal('error');
    // El registro conserva lo que el cliente no ve: el mensaje original y la traza
    expect(registros[0].message).to.equal(
      '500 INTERNAL_SERVER_ERROR en GET /api/prueba: leyendo la propiedad secreta de undefined',
    );
    expect(registros[0].meta.stack).to.match(/^TypeError: leyendo la propiedad secreta de undefined\n\s+at /);
  });

  it('un error del driver de MongoDB responde DATABASE_ERROR sin filtrar su mensaje', () => {
    const error = new Error('connect ECONNREFUSED 10.0.0.5:27017');
    error.name = 'MongoNetworkError';
    const { res, registros } = manejar(error);

    expect(res.statusCode).to.equal(500);
    expect(res.body.error).to.equal('DATABASE_ERROR');
    expect(JSON.stringify(res.body)).to.not.include('10.0.0.5');
    expect(registros.map((registro) => registro.level)).to.deep.equal(['error']);
    expect(registros[0].message).to.include('500 DATABASE_ERROR').and.include('ECONNREFUSED');
  });

  it('registra los AppError de servidor (5xx) como error, con la traza de su causa', () => {
    const causa = new Error('E11000 duplicate key');
    const { res, registros } = manejar(
      new AppError(ERRORS.MOCK_GENERATION_ERROR, undefined, { cause: causa }),
    );

    expect(res.statusCode).to.equal(500);
    expect(res.body.error).to.equal('MOCK_GENERATION_ERROR');
    expect(registros.map((registro) => registro.level)).to.deep.equal(['error']);
    expect(registros[0].meta.stack).to.include('AppError: ').and.include('Causa: Error: E11000 duplicate key');
  });

  it('tolera valores lanzados que no son un Error', () => {
    // Object.create(null) no se puede convertir a texto con String(): también debe tolerarse
    for (const valor of [undefined, null, 'texto', 42, {}, Object.create(null)]) {
      const { res, registros } = manejar(valor);
      expect(res.statusCode).to.equal(500);
      expect(res.body.error).to.equal('INTERNAL_SERVER_ERROR');
      expect(registros.map((registro) => registro.level)).to.deep.equal(['error']);
    }
  });

  it('no usa el status de un error ajeno salvo que venga marcado como problema de la petición', () => {
    const ajeno = Object.assign(new Error('no autorizado'), { status: 401 });
    const delLector = Object.assign(new Error('too large'), { status: 413, expose: true });

    expect(manejar(ajeno).res.statusCode).to.equal(500);
    expect(manejar(delLector).res.body.error).to.equal('PAYLOAD_TOO_LARGE');
  });

  it('un problema de la petición detectado por Express (4xx) también es un warning', () => {
    const jsonRoto = Object.assign(new SyntaxError('Unexpected end of JSON input'), {
      type: 'entity.parse.failed',
      status: 400,
      expose: true,
    });
    const { res, registros } = manejar(jsonRoto);

    expect(res.body.error).to.equal('INVALID_JSON');
    expect(registros.map((registro) => registro.level)).to.deep.equal(['warning']);
  });

  it('si la respuesta ya comenzó a enviarse delega en Express y no responde de nuevo', () => {
    const error = new AppError(ERRORS.USER_NOT_FOUND);
    const { res, delegado } = manejar(error, { res: crearRes({ headersSent: true }) });

    expect(delegado).to.equal(error);
    expect(res.body).to.equal(undefined);
  });

  describe('details', () => {
    it('no se incluye por defecto', () => {
      const error = new AppError(ERRORS.VALIDATION_ERROR, undefined, { details: ['price'] });
      expect(manejar(error).res.body).to.not.have.property('details');
      expect(manejar(new Error('interno')).res.body).to.not.have.property('details');
    });

    it('con exposeDetails agrega los detalles del AppError, su causa o el mensaje original', () => {
      const opciones = { exposeDetails: true };
      const conDetalles = new AppError(ERRORS.VALIDATION_ERROR, undefined, { details: ['price'] });
      const conCausa = new AppError(ERRORS.MOCK_GENERATION_ERROR, undefined, {
        cause: new Error('E11000'),
      });

      expect(manejar(conDetalles, opciones).res.body.details).to.deep.equal(['price']);
      expect(manejar(conCausa, opciones).res.body.details).to.equal('E11000');
      expect(manejar(new Error('interno'), opciones).res.body.details).to.equal('interno');
      expect(manejar(new AppError(ERRORS.USER_NOT_FOUND), opciones).res.body).to.not.have.property(
        'details',
      );
    });
  });
});
