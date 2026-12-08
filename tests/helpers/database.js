import mongoose from 'mongoose';

/**
 * Estrategia de limpieza de la suite: cada grupo de tests la llama en su `beforeEach`, así
 * ningún test depende de lo que dejó otro ni del orden en que se ejecutan.
 * Vacía todas las colecciones de la base de pruebas (los índices se conservan).
 */
export async function clearDatabase() {
  const colecciones = Object.values(mongoose.connection.collections);
  await Promise.all(colecciones.map((coleccion) => coleccion.deleteMany({})));
}
