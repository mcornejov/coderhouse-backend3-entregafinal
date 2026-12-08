import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import { expectError } from './helpers/api.js';

describe('Aplicación: bienvenida, rutas inexistentes y peticiones mal formadas', () => {
  it('GET / responde con el mensaje de bienvenida', async () => {
    const response = await request(app).get('/');

    expect(response.status).to.equal(200);
    expect(response.body).to.deep.equal({
      status: 'success',
      message: 'Bienvenido a ShipNow API',
    });
  });

  it('una ruta inexistente responde 404 ROUTE_NOT_FOUND con el formato de error común', async () => {
    for (const ruta of ['/api/ruta-que-no-existe', '/otra', '/api/products/1/2/3']) {
      const response = await request(app).get(ruta);

      expect(response.status, ruta).to.equal(404);
      expect(response.body).to.deep.equal({
        status: 'error',
        error: 'ROUTE_NOT_FOUND',
        message: 'La ruta solicitada no existe',
      });
    }
  });

  it('una URL mal codificada responde 400 y no un error interno', async () => {
    const response = await request(app).get('/api/products/%E0%A4%A');

    expectError(response, 400, 'BAD_REQUEST');
  });

  it('un cuerpo con una codificación no soportada responde 415 y no un error interno', async () => {
    const response = await request(app)
      .post('/api/products')
      .set('Content-Type', 'application/json; charset=latin1')
      .send('{"name":"Caja","price":1}');

    expect(response.status).to.equal(415);
    expect(response.body).to.deep.equal({
      status: 'error',
      error: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'La codificación del cuerpo de la petición no está soportada',
    });
  });

  it('un cuerpo marcado como comprimido que no lo está responde 400 y no un error interno', async () => {
    const response = await request(app)
      .post('/api/products')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip')
      .send('{"name":"Caja","price":1}');

    expectError(response, 400, 'BAD_REQUEST');
  });

  it('agrega las cabeceras de seguridad a toda respuesta', async () => {
    for (const ruta of ['/', '/api/users', '/api/ruta-que-no-existe']) {
      const { headers } = await request(app).get(ruta);

      expect(headers['x-content-type-options'], ruta).to.equal('nosniff');
      expect(headers['x-frame-options'], ruta).to.equal('SAMEORIGIN');
      expect(headers['content-security-policy'], ruta)
        .to.include("default-src 'self'")
        .and.not.include('upgrade-insecure-requests');
      // La API se sirve por HTTP: forzar HTTPS le corresponde al proxy que termina TLS
      expect(headers, ruta).to.not.have.property('strict-transport-security');
    }
  });

  describe('CORS', () => {
    const PERMITIDO = 'http://localhost:5173';

    it('autoriza al origen configurado en CLIENT_URL', async () => {
      const response = await request(app).get('/api/users').set('Origin', PERMITIDO);

      expect(response.status).to.equal(200);
      expect(response.headers['access-control-allow-origin']).to.equal(PERMITIDO);
    });

    it('no autoriza a otro origen: el navegador no entrega la respuesta a esa página', async () => {
      const response = await request(app).get('/api/users').set('Origin', 'https://otro-sitio.example');

      expect(response.headers).to.not.have.property('access-control-allow-origin');
    });

    it('responde la consulta previa (OPTIONS) del navegador con los métodos permitidos', async () => {
      const response = await request(app)
        .options('/api/orders')
        .set('Origin', PERMITIDO)
        .set('Access-Control-Request-Method', 'POST');

      expect(response.status).to.equal(204);
      expect(response.headers['access-control-allow-origin']).to.equal(PERMITIDO);
      expect(response.headers['access-control-allow-methods']).to.include('POST').and.include('PATCH');
    });
  });

  it('no anuncia la tecnología del servidor en las cabeceras', async () => {
    const response = await request(app).get('/');
    expect(response.headers).to.not.have.property('x-powered-by');
  });
});
