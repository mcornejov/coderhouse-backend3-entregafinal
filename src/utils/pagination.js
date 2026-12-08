import { PAGINATION } from '../constants/index.js';
import { AppError, ERRORS } from '../errors/index.js';

// Un entero positivo escrito solo con dígitos. El largo acotado evita números fuera de rango:
// nueve dígitos es justamente PAGINATION.MAX_PAGE
const POSITIVE_INTEGER = /^[1-9]\d{0,8}$/;

/** Lee un parámetro de paginación de la URL; devuelve null si no es un entero positivo. */
function toPositiveInteger(valor) {
  return typeof valor === 'string' && POSITIVE_INTEGER.test(valor) ? Number(valor) : null;
}

/**
 * Interpreta los parámetros `page` y `limit` de un listado. Ningún listado devuelve la colección
 * completa: sin parámetros se entrega la primera página, con el tamaño por defecto.
 *
 * @param {{ page?: unknown, limit?: unknown }} [query] valores tal como llegan en la URL
 * @returns {{ page: number, limit: number, skip: number }} `skip`: documentos que se saltan
 * @throws {AppError} INVALID_PAGINATION si `page` o `limit` no son enteros entre 1 y su máximo
 */
export function parsePagination({ page, limit } = {}) {
  const pagina = page === undefined ? PAGINATION.DEFAULT_PAGE : toPositiveInteger(page);
  const tamano = limit === undefined ? PAGINATION.DEFAULT_LIMIT : toPositiveInteger(limit);

  if (pagina === null) {
    throw new AppError(
      ERRORS.INVALID_PAGINATION,
      `El parámetro page debe ser un número entero entre 1 y ${PAGINATION.MAX_PAGE}`,
    );
  }
  if (tamano === null || tamano > PAGINATION.MAX_LIMIT) {
    throw new AppError(
      ERRORS.INVALID_PAGINATION,
      `El parámetro limit debe ser un número entero entre 1 y ${PAGINATION.MAX_LIMIT}`,
    );
  }
  return { page: pagina, limit: tamano, skip: (pagina - 1) * tamano };
}

/**
 * Arma la página que devuelve un listado.
 * @param {{ items: object[], total: number }} resultado documentos de la página y total de
 *   documentos que cumplen el filtro
 * @param {{ page: number, limit: number }} paginacion
 * @returns {{ items: object[], page: number, limit: number, total: number, totalPages: number }}
 */
export function toPage({ items, total }, { page, limit }) {
  return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
}
