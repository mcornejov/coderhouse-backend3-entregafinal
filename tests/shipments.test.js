import { expect } from 'chai';
import request from 'supertest';
import app from '../src/app.js';
import DeliveryModel from '../src/models/delivery.model.js';
import UserModel from '../src/models/user.model.js';
import { DELIVERY_PRIORITY, DELIVERY_STATUS, ORDER_STATUS, USER_ROLES } from '../src/constants/index.js';
import { expectError } from './helpers/api.js';
import { validOrder, validUser } from './helpers/data.js';
import { clearDatabase } from './helpers/database.js';
import { clearUploads, FIXTURES, storedFiles } from './helpers/files.js';

// Flujo principal de ShipNow, de punta a punta y solo por la API, como lo haría un cliente:
// un envío (un pedido) se crea, se modifica, recibe un repartidor, avanza por sus estados, se
// sigue con el tracking y termina entregado con su comprobante. Cada paso parte del anterior.
describe('Flujo principal de un envío: creación, actualización y seguimiento', () => {
  let cliente;
  let repartidor;
  let envio;
  let entrega;

  const seguimiento = async () => (await request(app).get(`/api/orders/${envio._id}/tracking`)).body.payload;
  const estadoDelRepartidor = async () =>
    (await request(app).get(`/api/users/${repartidor._id}`)).body.payload.isAvailable;

  before(async () => {
    await Promise.all([UserModel.init(), DeliveryModel.init()]);
    await clearDatabase();
    clearUploads();
  });

  it('1. se registran el cliente y el repartidor', async () => {
    const alta = await request(app).post('/api/users').send(validUser());
    const altaRepartidor = await request(app)
      .post('/api/users')
      .send(validUser({ firstName: 'Diego', lastName: 'Rojas', email: 'diego.rojas@test.com', role: USER_ROLES.DRIVER }));

    expect(alta.status).to.equal(201);
    expect(altaRepartidor.status).to.equal(201);
    cliente = alta.body.payload;
    repartidor = altaRepartidor.body.payload;
    expect(cliente.role).to.equal(USER_ROLES.USER);
    expect(repartidor).to.include({ role: USER_ROLES.DRIVER, isAvailable: true });
  });

  it('2. el cliente crea el envío: nace en created, con el total calculado', async () => {
    const response = await request(app).post('/api/orders').send(validOrder(cliente._id));

    expect(response.status).to.equal(201);
    expect(response.body.status).to.equal('success');
    envio = response.body.payload;
    expect(envio).to.include({ status: ORDER_STATUS.CREATED, priority: DELIVERY_PRIORITY.NORMAL, total: 3990 });
    expect(envio.customer._id).to.equal(cliente._id);
    expect(envio.proof).to.equal(null);
  });

  it('3. el envío aparece en el listado y se puede consultar por su identificador', async () => {
    const lista = await request(app).get('/api/orders');
    const detalle = await request(app).get(`/api/orders/${envio._id}`);

    expect(lista.status).to.equal(200);
    expect(lista.body).to.include({ total: 1, page: 1 });
    expect(lista.body.payload.map((pedido) => pedido._id)).to.deep.equal([envio._id]);
    expect(detalle.status).to.equal(200);
    expect(detalle.body.payload).to.deep.equal(envio);
  });

  it('4. mientras no tiene repartidor, se actualiza: cambian los items, la dirección y la prioridad, y el total se recalcula', async () => {
    const response = await request(app)
      .put(`/api/orders/${envio._id}`)
      .send({
        items: [{ name: 'Caja grande', quantity: 3, price: 2500 }],
        deliveryAddress: 'Av. Apoquindo 4500, oficina 12, Las Condes',
        priority: DELIVERY_PRIORITY.HIGH,
      });

    expect(response.status).to.equal(200);
    expect(response.body.payload).to.include({
      _id: envio._id,
      total: 7500,
      deliveryAddress: 'Av. Apoquindo 4500, oficina 12, Las Condes',
      priority: DELIVERY_PRIORITY.HIGH,
      status: ORDER_STATUS.CREATED,
    });
    envio = response.body.payload;
  });

  it('5. se le asigna el repartidor: el envío pasa a assigned y el repartidor queda ocupado', async () => {
    const response = await request(app).post('/api/deliveries').send({ order: envio._id, driver: repartidor._id });

    expect(response.status).to.equal(201);
    entrega = response.body.payload;
    expect(entrega).to.include({ status: DELIVERY_STATUS.ASSIGNED, priority: DELIVERY_PRIORITY.HIGH });
    expect(entrega.order).to.include({ _id: envio._id, status: ORDER_STATUS.ASSIGNED });
    expect(entrega.driver._id).to.equal(repartidor._id);
    expect(await estadoDelRepartidor()).to.equal(false);
  });

  it('6. con repartidor asignado ya no se puede modificar ni eliminar', async () => {
    const edicion = await request(app).put(`/api/orders/${envio._id}`).send({ priority: DELIVERY_PRIORITY.LOW });
    const borrado = await request(app).delete(`/api/orders/${envio._id}`);

    expectError(edicion, 409, 'ORDER_NOT_EDITABLE');
    expectError(borrado, 409, 'ORDER_NOT_EDITABLE');
  });

  it('7. el repartidor lo retira y sale a reparto: el estado avanza paso a paso y no se pueden saltar pasos', async () => {
    const saltado = await request(app).patch(`/api/orders/${envio._id}/status`).send({ status: ORDER_STATUS.DELIVERED });
    const retirado = await request(app).patch(`/api/orders/${envio._id}/status`).send({ status: ORDER_STATUS.PICKED_UP });
    const enCamino = await request(app).patch(`/api/orders/${envio._id}/status`).send({ status: ORDER_STATUS.IN_TRANSIT });

    expectError(saltado, 409, 'INVALID_STATUS_TRANSITION');
    expect(retirado.status).to.equal(200);
    expect(retirado.body.payload.status).to.equal(ORDER_STATUS.PICKED_UP);
    expect(enCamino.status).to.equal(200);
    expect(enCamino.body.payload.status).to.equal(ORDER_STATUS.IN_TRANSIT);
  });

  it('8. el tracking muestra dónde va: estado actual, historial, entrega y repartidor', async () => {
    const response = await request(app).get(`/api/orders/${envio._id}/tracking`);
    const tracking = response.body.payload;

    expect(response.status).to.equal(200);
    expect(tracking).to.include({ order: envio._id, status: ORDER_STATUS.IN_TRANSIT, proofUploaded: false });
    expect(tracking.history.map((paso) => paso.status)).to.deep.equal([
      ORDER_STATUS.CREATED,
      ORDER_STATUS.ASSIGNED,
      ORDER_STATUS.PICKED_UP,
      ORDER_STATUS.IN_TRANSIT,
    ]);
    expect(tracking.delivery).to.include({ _id: entrega._id, status: DELIVERY_STATUS.IN_TRANSIT });
    expect(tracking.delivery.driver).to.include({ _id: repartidor._id, firstName: 'Diego' });
  });

  it('9. se entrega: el envío y su entrega quedan en delivered y el repartidor vuelve a estar disponible', async () => {
    const response = await request(app).patch(`/api/orders/${envio._id}/status`).send({ status: ORDER_STATUS.DELIVERED });
    const entregaFinal = await request(app).get(`/api/deliveries/${entrega._id}`);

    expect(response.status).to.equal(200);
    expect(response.body.payload.status).to.equal(ORDER_STATUS.DELIVERED);
    expect(entregaFinal.body.payload.status).to.equal(DELIVERY_STATUS.DELIVERED);
    expect(await estadoDelRepartidor()).to.equal(true);
  });

  it('10. se sube el comprobante de entrega: queda asociado al envío y el archivo, en la carpeta de comprobantes', async () => {
    const response = await request(app).post(`/api/orders/${envio._id}/proof`).attach('proof', FIXTURES.PDF);

    expect(response.status).to.equal(200);
    expect(response.body.payload.proof).to.include({ mimeType: 'application/pdf', type: 'delivery_proof' });
    expect(storedFiles()).to.deep.equal([`proofs/${response.body.payload.proof.fileName}`]);
    expect((await seguimiento()).proofUploaded).to.equal(true);
  });

  it('11. un envío entregado es definitivo: no cambia de estado, no se modifica y no se elimina', async () => {
    const cancelar = await request(app).patch(`/api/orders/${envio._id}/status`).send({ status: ORDER_STATUS.CANCELLED });
    const edicion = await request(app).put(`/api/orders/${envio._id}`).send({ priority: DELIVERY_PRIORITY.LOW });
    const borrado = await request(app).delete(`/api/orders/${envio._id}`);

    expectError(cancelar, 409, 'ORDER_ALREADY_DELIVERED');
    expectError(edicion, 409, 'ORDER_ALREADY_DELIVERED');
    expectError(borrado, 409, 'ORDER_ALREADY_DELIVERED');
    expect((await seguimiento()).history.at(-1).status).to.equal(ORDER_STATUS.DELIVERED);
  });

  it('12. un segundo envío que se cancela antes de despacharse se puede eliminar, con su rastro completo', async () => {
    const creado = await request(app).post('/api/orders').send(validOrder(cliente._id));
    const otro = creado.body.payload;
    const cancelado = await request(app).patch(`/api/orders/${otro._id}/status`).send({ status: ORDER_STATUS.CANCELLED });
    const borrado = await request(app).delete(`/api/orders/${otro._id}`);
    const lista = await request(app).get('/api/orders');

    expect(creado.status).to.equal(201);
    expect(cancelado.status).to.equal(200);
    expect(borrado.status).to.equal(200);
    expect(borrado.body.payload).to.include({ _id: otro._id, status: ORDER_STATUS.CANCELLED });
    expectError(await request(app).get(`/api/orders/${otro._id}/tracking`), 404, 'ORDER_NOT_FOUND');
    // El primer envío sigue ahí, entregado
    expect(lista.body.payload.map((pedido) => [pedido._id, pedido.status])).to.deep.equal([
      [envio._id, ORDER_STATUS.DELIVERED],
    ]);
  });
});
