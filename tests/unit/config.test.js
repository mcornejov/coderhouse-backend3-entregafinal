import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../src/config/index.js';

const VALID_ENV = Object.freeze({
  PORT: '8080',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/shipnow',
  NODE_ENV: 'development',
  JWT_SECRET: 'un-secreto-de-prueba',
});
const REQUIRED = Object.freeze(['PORT', 'MONGODB_URI', 'NODE_ENV', 'JWT_SECRET']);

describe('Configuración de entorno', () => {
  it('devuelve la configuración cuando las variables obligatorias son válidas', () => {
    const config = loadConfig(VALID_ENV);

    expect(config).to.deep.equal({
      port: 8080,
      mongoUri: 'mongodb://127.0.0.1:27017/shipnow',
      nodeEnv: 'development',
      jwtSecret: 'un-secreto-de-prueba',
      logLevel: 'debug',
      corsOrigins: ['http://localhost:5173'],
      uploadsDir: 'uploads',
    });
  });

  it('LOG_LEVEL es opcional: por defecto, debug en development, info en production y fatal en test', () => {
    const nivel = (env) => loadConfig({ ...VALID_ENV, ...env }).logLevel;

    expect(nivel({ NODE_ENV: 'development' })).to.equal('debug');
    expect(nivel({ NODE_ENV: 'production' })).to.equal('info');
    expect(nivel({ NODE_ENV: 'test' })).to.equal('fatal');
    expect(nivel({ NODE_ENV: 'production', LOG_LEVEL: 'warning' })).to.equal('warning');
    expect(nivel({ NODE_ENV: 'production', LOG_LEVEL: '  ' })).to.equal('info');
  });

  it('rechaza un LOG_LEVEL que no es un nivel del logger', () => {
    for (const nivel of ['verbose', 'warn', 'INFO', '3']) {
      expect(() => loadConfig({ ...VALID_ENV, LOG_LEVEL: nivel }), nivel).to.throw('LOG_LEVEL debe ser uno de');
    }
  });

  it('CLIENT_URL es opcional y admite varios orígenes separados por comas', () => {
    const origenes = (valor) => loadConfig({ ...VALID_ENV, CLIENT_URL: valor }).corsOrigins;

    expect(origenes(undefined)).to.deep.equal(['http://localhost:5173']);
    expect(origenes('https://app.shipnow.cl')).to.deep.equal(['https://app.shipnow.cl']);
    // De cada dirección se conserva el origen: sin ruta ni barra final
    expect(origenes('https://app.shipnow.cl/ , http://localhost:3000/panel')).to.deep.equal([
      'https://app.shipnow.cl',
      'http://localhost:3000',
    ]);
    expect(origenes('http://127.0.0.1:5173,http://[::1]:5173')).to.deep.equal(['http://127.0.0.1:5173', 'http://[::1]:5173']);
    expect(Object.isFrozen(origenes('https://app.shipnow.cl'))).to.equal(true);
  });

  it('rechaza un CLIENT_URL que no es una dirección web', () => {
    const invalidos = [
      'app.shipnow.cl',
      'ftp://shipnow.cl',
      '*',
      'https://app.shipnow.cl, panel',
      // Valores que dejarían CORS cerrado o con un origen que nunca coincide, sin avisar
      ',',
      'https://app.shipnow.cl,',
      'https://a.cl;https://b.cl',
      'https://*.shipnow.cl',
      'http:a.cl',
    ];
    for (const valor of invalidos) {
      expect(() => loadConfig({ ...VALID_ENV, CLIENT_URL: valor }), valor).to.throw('CLIENT_URL debe ser');
    }
  });

  it('los mensajes de error no repiten los valores recibidos, que pueden ser secretos', () => {
    const env = { ...VALID_ENV, MONGODB_URI: 'http://usuario:clave-secreta@host', LOG_LEVEL: 'clave-secreta' };

    expect(() => loadConfig(env))
      .to.throw(Error)
      .with.property('message')
      .that.does.not.include('clave-secreta');
  });

  it('UPLOADS_DIR es opcional: por defecto la carpeta de cargas es uploads', () => {
    expect(loadConfig(VALID_ENV).uploadsDir).to.equal('uploads');
    expect(loadConfig({ ...VALID_ENV, UPLOADS_DIR: '   ' }).uploadsDir).to.equal('uploads');
    expect(loadConfig({ ...VALID_ENV, UPLOADS_DIR: '/var/shipnow/archivos' }).uploadsDir).to.equal(
      '/var/shipnow/archivos',
    );
  });

  it('entrega el puerto como número', () => {
    expect(loadConfig({ ...VALID_ENV, PORT: '3000' }).port).to.equal(3000);
  });

  it('acepta una URI de MongoDB Atlas', () => {
    const uri = 'mongodb+srv://usuario:clave@cluster.mongodb.net/shipnow';
    expect(loadConfig({ ...VALID_ENV, MONGODB_URI: uri }).mongoUri).to.equal(uri);
  });

  it('la configuración no se puede modificar', () => {
    const config = loadConfig(VALID_ENV);
    expect(() => {
      config.port = 1;
    }).to.throw(TypeError);
  });

  for (const variable of REQUIRED) {
    it(`falla con un mensaje que nombra ${variable} cuando falta`, () => {
      const env = { ...VALID_ENV };
      delete env[variable];

      expect(() => loadConfig(env)).to.throw(Error, `Falta ${variable}`);
    });

    it(`trata ${variable} vacía o con solo espacios como faltante`, () => {
      expect(() => loadConfig({ ...VALID_ENV, [variable]: '   ' })).to.throw(`Falta ${variable}`);
    });
  }

  it('informa todas las variables faltantes en un solo error', () => {
    expect(() => loadConfig({}))
      .to.throw(Error)
      .with.property('message')
      .that.includes('Falta PORT')
      .and.includes('Falta MONGODB_URI')
      .and.includes('Falta NODE_ENV')
      .and.includes('Falta JWT_SECRET');
  });

  it('rechaza un PORT que no es un entero entre 1 y 65535', () => {
    for (const port of ['abc', '0', '65536', '80.5', '-1', '8080x']) {
      expect(() => loadConfig({ ...VALID_ENV, PORT: port }), port).to.throw('PORT debe ser');
    }
  });

  it('rechaza una MONGODB_URI que no es de MongoDB', () => {
    expect(() => loadConfig({ ...VALID_ENV, MONGODB_URI: 'http://localhost' })).to.throw(
      'MONGODB_URI debe comenzar',
    );
  });

  it('rechaza un NODE_ENV desconocido', () => {
    expect(() => loadConfig({ ...VALID_ENV, NODE_ENV: 'staging' })).to.throw('NODE_ENV debe ser');
  });

  it('el servidor no arranca si falta MONGODB_URI: lo registra como fatal y termina con código 1', () => {
    // Se ejecuta el servidor real en otro proceso, desde una carpeta temporal sin archivo .env
    const servidor = fileURLToPath(new URL('../../src/server.js', import.meta.url));
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'shipnow-config-'));
    const { MONGODB_URI, ...envSinUri } = process.env;

    try {
      const resultado = spawnSync(process.execPath, [servidor], {
        cwd: carpeta,
        env: { ...envSinUri, NODE_ENV: 'development' },
        encoding: 'utf8',
        timeout: 10000,
      });

      expect(resultado.status).to.equal(1);
      // Sin configuración no hay logger de la aplicación: el motivo se escribe tal cual en stderr
      expect(resultado.stderr).to.match(/^Configuración de entorno inválida/);
      expect(resultado.stderr).to.include('Falta MONGODB_URI');
      expect(resultado.stdout).to.not.include('escuchando');
      // Solo el mensaje: sin la traza de Node alrededor
      expect(resultado.stderr).to.not.match(/^\s+at /m);

      // La falla queda además en error.log, aunque el proceso termine de inmediato
      const [archivo] = fs.readdirSync(path.join(carpeta, 'logs')).filter((nombre) => /^error-.*\.log$/.test(nombre));
      const contenido = fs.readFileSync(path.join(carpeta, 'logs', archivo), 'utf8');
      expect(contenido).to.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[fatal\] +Configuración de entorno inválida/);
      expect(contenido).to.include('Falta MONGODB_URI');
    } finally {
      fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
