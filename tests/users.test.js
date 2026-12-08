import { expect } from 'chai';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../src/app.js';
import UserModel from '../src/models/user.model.js';
import { USER_ROLES } from '../src/constants/index.js';
import { usersRepository } from '../src/repositories/users.repository.js';
import { assignDriver, createOrder, createUser, EMPTY_PAGE, PAGE_KEYS, expectError } from './helpers/api.js';
import { UNKNOWN_ID, validUser } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';

const USER_KEYS = [
  '_id',
  'firstName',
  'lastName',
  'email',
  'role',
  'isAvailable',
  'documents',
  'createdAt',
  'updatedAt',
];

describe('API de usuarios (/api/users)', () => {
  // El índice único de email debe existir antes del primer alta
  before(() => UserModel.init());
  // Cada test parte de una base vacía y crea los usuarios que necesita
  beforeEach(clearDatabase);

  describe('POST /api/users', () => {
    it('crea un usuario con rol user y no devuelve la contraseña', async () => {
      const response = await request(app).post('/api/users').send(validUser());

      expect(response.status).to.equal(201);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.all.keys(USER_KEYS);
      expect(response.body.payload).to.include({
        firstName: 'Camila',
        lastName: 'Torres',
        email: 'camila.torres@test.com',
        role: USER_ROLES.USER,
        isAvailable: true,
      });
      expect(response.body.payload).to.not.have.any.keys('password', '__v');
    });

    it('guarda la contraseña como hash de bcrypt', async () => {
      const creado = await createUser();
      const documento = await UserModel.findById(creado._id).select('+password');

      expect(documento.password).to.not.equal('clave-segura-123');
      expect(await bcrypt.compare('clave-segura-123', documento.password)).to.equal(true);
    });

    it('ignora isAvailable: la disponibilidad no se fija desde la API de usuarios', async () => {
      const creado = await createUser({ role: USER_ROLES.DRIVER, isAvailable: false });
      expect(creado.isAvailable).to.equal(true);

      const response = await request(app)
        .put(`/api/users/${creado._id}`)
        .send({ firstName: 'Ana', isAvailable: false });
      expect(response.body.payload.isAvailable).to.equal(true);
    });

    it('permite indicar un rol válido', async () => {
      const creado = await createUser({ role: USER_ROLES.DRIVER });
      expect(creado.role).to.equal(USER_ROLES.DRIVER);
    });

    it('responde 409 USER_ALREADY_EXISTS si el email ya existe, sin importar mayúsculas', async () => {
      await createUser();
      const response = await request(app)
        .post('/api/users')
        .send(validUser({ email: 'CAMILA.TORRES@test.com' }));

      expectError(response, 409, 'USER_ALREADY_EXISTS');
      expect(await UserModel.countDocuments()).to.equal(1);
    });

    it('dos altas simultáneas con el mismo email dejan un solo usuario', async () => {
      const respuestas = await Promise.all([
        request(app).post('/api/users').send(validUser()),
        request(app).post('/api/users').send(validUser()),
      ]);

      expect(respuestas.map((response) => response.status).sort()).to.deep.equal([201, 409]);
      expect(await UserModel.countDocuments()).to.equal(1);
    });

    it('rechaza de inmediato un email enorme armado para hacer lenta la validación', async () => {
      const inicio = Date.now();
      const response = await request(app)
        .post('/api/users')
        .send(validUser({ email: `a@${'.'.repeat(90000)}@` }));

      expectError(response, 400, 'VALIDATION_ERROR');
      expect(Date.now() - inicio).to.be.below(1000);
    });

    it('responde 400 VALIDATION_ERROR con datos incompletos o inválidos', async () => {
      expectError(
        await request(app).post('/api/users').send({ firstName: 'Ana' }),
        400,
        'VALIDATION_ERROR',
      );
      expectError(
        await request(app).post('/api/users').send(validUser({ email: 'sin-arroba' })),
        400,
        'VALIDATION_ERROR',
      );
      expectError(await request(app).post('/api/users'), 400, 'VALIDATION_ERROR');
    });

    it('responde 400 INVALID_USER_ROLE con un rol que no existe', async () => {
      const response = await request(app).post('/api/users').send(validUser({ role: 'superadmin' }));

      expectError(response, 400, 'INVALID_USER_ROLE');
      expect(await UserModel.countDocuments()).to.equal(0);
    });
  });

  describe('GET /api/users', () => {
    it('responde 200 con una lista vacía cuando no hay usuarios', async () => {
      const response = await request(app).get('/api/users');

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal(EMPTY_PAGE);
    });

    it('lista los usuarios con sus datos y sin la contraseña', async () => {
      const cliente = await createUser();
      const repartidor = await createUser({ email: 'diego.perez@test.com', role: USER_ROLES.DRIVER });

      const response = await request(app).get('/api/users');

      expect(response.status).to.equal(200);
      expect(response.body).to.have.all.keys(PAGE_KEYS);
      expect(response.body.status).to.equal('success');
      expect(response.body.payload).to.have.deep.members([cliente, repartidor]);
      for (const usuario of response.body.payload) {
        expect(usuario).to.have.all.keys(USER_KEYS);
        expect(usuario).to.not.have.any.keys('password', '__v');
      }
    });

    it('con ?role= devuelve solo los usuarios de ese rol', async () => {
      await createUser();
      await createUser({ email: 'diego.perez@test.com', role: USER_ROLES.DRIVER });

      const repartidores = await request(app).get(`/api/users?role=${USER_ROLES.DRIVER}`);
      const administradores = await request(app).get(`/api/users?role=${USER_ROLES.ADMIN}`);

      expect(repartidores.status).to.equal(200);
      expect(repartidores.body.payload.map((usuario) => usuario.email)).to.deep.equal([
        'diego.perez@test.com',
      ]);
      expect(administradores.body).to.deep.equal(EMPTY_PAGE);
    });

    it('responde 400 INVALID_USER_ROLE si se filtra por un rol que no existe', async () => {
      expectError(await request(app).get('/api/users?role=jefe'), 400, 'INVALID_USER_ROLE');
    });
  });

  describe('GET /api/users/:uid', () => {
    it('devuelve el usuario solicitado', async () => {
      const creado = await createUser();

      const response = await request(app).get(`/api/users/${creado._id}`);

      expect(response.status).to.equal(200);
      expect(response.body).to.deep.equal({ status: 'success', payload: creado });
      expect(response.body.payload).to.have.all.keys(USER_KEYS);
    });

    it('responde 404 USER_NOT_FOUND si el usuario no existe', async () => {
      expectError(await request(app).get(`/api/users/${UNKNOWN_ID}`), 404, 'USER_NOT_FOUND');
    });

    it('responde 400 INVALID_ID si el identificador no tiene el formato esperado', async () => {
      expectError(await request(app).get('/api/users/no-es-un-id'), 400, 'INVALID_ID');
    });
  });

  describe('PUT /api/users/:uid', () => {
    it('actualiza nombre y rol, pero no el email ni la contraseña', async () => {
      const creado = await createUser();

      const hashAntes = (await UserModel.findById(creado._id).select('+password')).password;

      const response = await request(app).put(`/api/users/${creado._id}`).send({
        firstName: 'Ana',
        role: USER_ROLES.ADMIN,
        email: 'otro@test.com',
        password: 'otra-clave-456',
      });

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.include({
        firstName: 'Ana',
        role: USER_ROLES.ADMIN,
        email: 'camila.torres@test.com',
      });
      const hashDespues = (await UserModel.findById(creado._id).select('+password')).password;
      expect(hashDespues).to.equal(hashAntes);
    });

    it('responde 400 INVALID_USER_ROLE con un rol inválido y 404 si el usuario no existe', async () => {
      const creado = await createUser();

      expectError(
        await request(app).put(`/api/users/${creado._id}`).send({ role: 'jefe' }),
        400,
        'INVALID_USER_ROLE',
      );
      expectError(
        await request(app).put(`/api/users/${UNKNOWN_ID}`).send({ firstName: 'Ana' }),
        404,
        'USER_NOT_FOUND',
      );
    });

    it('enviar el rol que el usuario ya tiene no pisa un cambio de rol simultáneo', async () => {
      const creado = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
      const modificar = (cambios) => request(app).put(`/api/users/${creado._id}`).send(cambios);
      // Entre la lectura y la escritura de esta modificación, otra petición cambia el rol
      const original = usersRepository.updateById;
      usersRepository.updateById = async (...argumentos) => {
        usersRepository.updateById = original;
        expect((await modificar({ role: USER_ROLES.USER })).status).to.equal(200);
        return original.apply(usersRepository, argumentos);
      };

      let response;
      try {
        response = await modificar({ role: USER_ROLES.DRIVER, lastName: 'Rojas' });
      } finally {
        usersRepository.updateById = original;
      }

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.include({ lastName: 'Rojas', role: USER_ROLES.USER });
    });

    it('enviar solo el rol que el usuario ya tiene responde 200 con el usuario sin cambios', async () => {
      const creado = await createUser();

      const response = await request(app).put(`/api/users/${creado._id}`).send({ role: USER_ROLES.USER });

      expect(response.status).to.equal(200);
      expect(response.body.payload).to.have.all.keys(USER_KEYS);
      expect(response.body.payload.updatedAt).to.equal(creado.updatedAt);
    });
  });

  describe('DELETE /api/users/:uid', () => {
    it('elimina el usuario y luego responde 404', async () => {
      const creado = await createUser();

      const response = await request(app).delete(`/api/users/${creado._id}`);
      expect(response.status).to.equal(200);
      expect(response.body.payload).to.not.have.property('password');

      expectError(await request(app).get(`/api/users/${creado._id}`), 404, 'USER_NOT_FOUND');
      expectError(await request(app).delete(`/api/users/${creado._id}`), 404, 'USER_NOT_FOUND');
    });
  });

  describe('usuarios con pedidos o entregas', () => {
    let cliente;
    let repartidor;

    beforeEach(async () => {
      cliente = await createUser();
      repartidor = await createUser({ email: 'repartidor@test.com', role: USER_ROLES.DRIVER });
    });

    const asignar = (orderId) => assignDriver(orderId, repartidor._id);

    it('responde 409 USER_HAS_RELATED_DATA al eliminar un cliente con pedidos', async () => {
      await createOrder(cliente._id);

      expectError(await request(app).delete(`/api/users/${cliente._id}`), 409, 'USER_HAS_RELATED_DATA');
      expect((await request(app).get(`/api/users/${cliente._id}`)).status).to.equal(200);
    });

    it('responde 409 USER_HAS_RELATED_DATA al eliminar o cambiar de rol a un repartidor con entregas', async () => {
      const pedido = await createOrder(cliente._id);
      await asignar(pedido._id);

      expectError(await request(app).delete(`/api/users/${repartidor._id}`), 409, 'USER_HAS_RELATED_DATA');
      expectError(
        await request(app).put(`/api/users/${repartidor._id}`).send({ role: USER_ROLES.USER }),
        409,
        'USER_HAS_RELATED_DATA',
      );
    });

    it('responde 409 USER_HAS_RELATED_DATA al eliminar o cambiar de rol a un repartidor reservado', async () => {
      // Estado intermedio de una asignación: el repartidor ya está reservado y la entrega aún no existe
      await UserModel.updateOne({ _id: repartidor._id }, { isAvailable: false });

      expectError(await request(app).delete(`/api/users/${repartidor._id}`), 409, 'USER_HAS_RELATED_DATA');
      expectError(
        await request(app).put(`/api/users/${repartidor._id}`).send({ role: USER_ROLES.USER }),
        409,
        'USER_HAS_RELATED_DATA',
      );
      expect((await request(app).get(`/api/users/${repartidor._id}`)).body.payload.role).to.equal(
        USER_ROLES.DRIVER,
      );
    });

    it('permite cambiar el nombre de un usuario con pedidos y eliminar a uno sin datos asociados', async () => {
      await createOrder(cliente._id);

      const cambio = await request(app).put(`/api/users/${cliente._id}`).send({ firstName: 'Ana' });
      expect(cambio.status).to.equal(200);
      expect((await request(app).delete(`/api/users/${repartidor._id}`)).status).to.equal(200);
    });
  });
});
