import { expect } from 'chai';
import { UsersService } from '../../src/services/users.service.js';
import { USER_ROLES } from '../../src/constants/index.js';
import { UNKNOWN_ID, validUser } from '../helpers/data.js';

function fakeRepository(respuestas = {}) {
  const llamadas = [];
  const metodo = (nombre, porDefecto) => async (...args) => {
    llamadas.push({ nombre, args });
    return nombre in respuestas ? respuestas[nombre] : porDefecto(...args);
  };

  return {
    llamadas,
    isValidId: (id) => typeof id === 'string' && id.length === 24,
    getPage: metodo('getPage', () => ({ items: [], total: 0 })),
    getById: metodo('getById', (id) => ({ _id: id, role: USER_ROLES.USER, isAvailable: true })),
    getByEmail: metodo('getByEmail', () => null),
    create: metodo('create', (datos) => ({ _id: UNKNOWN_ID, ...datos })),
    updateById: metodo('updateById', (id, cambios) => ({ _id: id, ...cambios })),
    updateIfAvailable: metodo('updateIfAvailable', (id, cambios) => ({ _id: id, ...cambios })),
    deleteIfAvailable: metodo('deleteIfAvailable', (id) => ({ _id: id })),
  };
}

// Hash simulado: evita el costo de bcrypt y deja ver qué se guardó
const hashPassword = async (password) => `hash(${password})`;
// Por defecto el usuario no tiene pedidos ni entregas asociados
const sinDatosAsociados = {
  ordersRepository: { existsByCustomer: async () => false },
  deliveriesRepository: { existsByDriver: async () => false },
};
const crearService = (repository, dependencias = sinDatosAsociados) =>
  new UsersService(repository, { ...dependencias, hashPassword });

async function capturar(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  throw new Error('Se esperaba un error y la operación terminó bien');
}

describe('UsersService (sin base de datos)', () => {
  describe('create', () => {
    it('guarda el hash de la contraseña, nunca el texto original', async () => {
      const repository = fakeRepository();
      await crearService(repository).create(validUser());

      const guardado = repository.llamadas.find((llamada) => llamada.nombre === 'create').args[0];
      expect(guardado.password).to.equal('hash(clave-segura-123)');
    });

    it('asigna el rol user cuando no se indica otro', async () => {
      const creado = await crearService(fakeRepository()).create(validUser());
      expect(creado.role).to.equal(USER_ROLES.USER);
    });

    it('acepta un rol definido en las constantes', async () => {
      const creado = await crearService(fakeRepository()).create(
        validUser({ role: USER_ROLES.DRIVER }),
      );
      expect(creado.role).to.equal(USER_ROLES.DRIVER);
    });

    it('normaliza el email antes de buscar duplicados y de guardar', async () => {
      const repository = fakeRepository();
      await crearService(repository).create(validUser({ email: '  Camila.Torres@Test.COM ' }));

      expect(repository.llamadas[0]).to.deep.equal({
        nombre: 'getByEmail',
        args: ['camila.torres@test.com'],
      });
      expect(repository.llamadas[1].args[0].email).to.equal('camila.torres@test.com');
    });

    it('responde USER_ALREADY_EXISTS si el email ya está registrado', async () => {
      const repository = fakeRepository({ getByEmail: { _id: UNKNOWN_ID } });
      const error = await capturar(crearService(repository).create(validUser()));

      expect(error.code).to.equal('USER_ALREADY_EXISTS');
      expect(error.statusCode).to.equal(409);
      expect(repository.llamadas.map((llamada) => llamada.nombre)).to.not.include('create');
    });

    it('nombra los campos obligatorios que faltan', async () => {
      const error = await capturar(crearService(fakeRepository()).create({ firstName: 'Ana' }));

      expect(error.code).to.equal('VALIDATION_ERROR');
      expect(error.message).to.include('lastName').and.include('email').and.include('password');
    });

    it('rechaza valores inválidos', async () => {
      const service = crearService(fakeRepository());
      const invalidos = [
        { firstName: '' },
        { lastName: 42 },
        { email: 'sin-arroba' },
        { email: 123 },
        { email: 'a@b..cl' },
        { email: `${'a'.repeat(250)}@b.cl` },
        { password: 'corta' },
        { password: 12345678 },
        { password: 'ñ'.repeat(40) },
      ];

      for (const cambio of invalidos) {
        const error = await capturar(service.create(validUser(cambio)));
        expect(error.code, JSON.stringify(cambio)).to.equal('VALIDATION_ERROR');
      }
      for (const role of ['superadmin', 'ADMIN', 7]) {
        const error = await capturar(service.create(validUser({ role })));
        expect(error.code, String(role)).to.equal('INVALID_USER_ROLE');
      }
    });

    it('ignora los campos desconocidos que envíe el cliente', async () => {
      const repository = fakeRepository();
      await crearService(repository).create(validUser({ _id: 'x', createdAt: 'ayer' }));

      const guardado = repository.llamadas.find((llamada) => llamada.nombre === 'create').args[0];
      expect(guardado).to.have.all.keys('firstName', 'lastName', 'email', 'password', 'role');
    });
  });

  describe('list', () => {
    it('sin parámetros pide la primera página, de 10 usuarios y sin filtro', async () => {
      const repository = fakeRepository();
      const pagina = await crearService(repository).list();

      expect(repository.llamadas[0].args).to.deep.equal([{ role: undefined }, { page: 1, limit: 10, skip: 0 }]);
      expect(pagina).to.deep.equal({ items: [], page: 1, limit: 10, total: 0, totalPages: 0 });
    });

    it('pide al repository solo la página solicitada y calcula el total de páginas', async () => {
      const usuarios = [{ _id: 'a' }, { _id: 'b' }];
      const repository = fakeRepository({ getPage: { items: usuarios, total: 12 } });

      const pagina = await crearService(repository).list({ page: '3', limit: '5' });

      expect(repository.llamadas[0].args[1]).to.deep.equal({ page: 3, limit: 5, skip: 10 });
      expect(pagina).to.deep.equal({ items: usuarios, page: 3, limit: 5, total: 12, totalPages: 3 });
    });

    it('filtra por un rol válido y rechaza uno desconocido', async () => {
      const repository = fakeRepository();
      const service = crearService(repository);

      await service.list({ role: USER_ROLES.ADMIN });
      expect(repository.llamadas[0].args[0]).to.deep.equal({ role: USER_ROLES.ADMIN });
      expect((await capturar(service.list({ role: 'jefe' }))).code).to.equal('INVALID_USER_ROLE');
    });

    it('rechaza una paginación inválida sin consultar el repository', async () => {
      const repository = fakeRepository();

      expect((await capturar(crearService(repository).list({ limit: '500' }))).code).to.equal('INVALID_PAGINATION');
      expect(repository.llamadas).to.have.length(0);
    });
  });

  describe('update', () => {
    it('no permite cambiar el email ni la contraseña', async () => {
      const repository = fakeRepository();
      await crearService(repository).update(UNKNOWN_ID, {
        firstName: 'Ana',
        email: 'otro@test.com',
        password: 'otra-clave-123',
      });

      const actualizacion = repository.llamadas.find((llamada) => llamada.nombre === 'updateById');
      expect(actualizacion.args[1]).to.deep.equal({ firstName: 'Ana' });
    });

    it('rechaza una actualización sin campos editables', async () => {
      const error = await capturar(
        crearService(fakeRepository()).update(UNKNOWN_ID, { email: 'otro@test.com' }),
      );
      expect(error.code).to.equal('VALIDATION_ERROR');
    });

    it('responde USER_NOT_FOUND si el usuario no existe', async () => {
      const service = crearService(fakeRepository({ getById: null }));
      expect((await capturar(service.update(UNKNOWN_ID, { firstName: 'Ana' }))).code).to.equal(
        'USER_NOT_FOUND',
      );
    });

    it('no cambia el rol de un usuario con pedidos o entregas, ni el de un repartidor reservado', async () => {
      const conPedidos = crearService(fakeRepository(), {
        ordersRepository: { existsByCustomer: async () => true },
        deliveriesRepository: { existsByDriver: async () => false },
      });
      // La actualización condicionada no se aplica: otra petición acaba de reservar al repartidor
      const reservado = crearService(fakeRepository({ updateIfAvailable: null }));
      const cambio = { role: USER_ROLES.ADMIN };

      expect((await capturar(conPedidos.update(UNKNOWN_ID, cambio))).code).to.equal('USER_HAS_RELATED_DATA');
      expect((await capturar(reservado.update(UNKNOWN_ID, cambio))).code).to.equal('USER_HAS_RELATED_DATA');
    });

    it('enviar el mismo rol que ya tiene no se trata como cambio de rol', async () => {
      const repository = fakeRepository();
      const service = crearService(repository, {
        ordersRepository: { existsByCustomer: async () => true },
        deliveriesRepository: { existsByDriver: async () => false },
      });

      await service.update(UNKNOWN_ID, { role: USER_ROLES.USER, firstName: 'Ana' });
      expect(repository.llamadas.map((llamada) => llamada.nombre)).to.include('updateById');
    });
  });

  describe('identificadores', () => {
    it('rechaza un id con formato inválido antes de consultar', async () => {
      const repository = fakeRepository();
      const service = crearService(repository);

      for (const operacion of [
        service.getById('abc'),
        service.update('abc', { firstName: 'Ana' }),
        service.remove('abc'),
      ]) {
        expect((await capturar(operacion)).code).to.equal('INVALID_ID');
      }
      expect(repository.llamadas).to.have.length(0);
    });

    it('getById y remove responden USER_NOT_FOUND si no existe', async () => {
      const service = crearService(fakeRepository({ getById: null, deleteIfAvailable: null }));

      expect((await capturar(service.getById(UNKNOWN_ID))).code).to.equal('USER_NOT_FOUND');
      expect((await capturar(service.remove(UNKNOWN_ID))).code).to.equal('USER_NOT_FOUND');
    });

    it('remove responde USER_HAS_RELATED_DATA si el usuario existe pero está reservado para una entrega', async () => {
      const service = crearService(fakeRepository({ deleteIfAvailable: null }));
      expect((await capturar(service.remove(UNKNOWN_ID))).code).to.equal('USER_HAS_RELATED_DATA');
    });
  });
});
