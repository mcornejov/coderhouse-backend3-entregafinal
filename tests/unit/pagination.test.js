import { expect } from 'chai';
import { parsePagination, toPage } from '../../src/utils/pagination.js';
import { AppError } from '../../src/errors/index.js';
import { PAGINATION } from '../../src/constants/index.js';

describe('Paginación de los listados (utils/pagination.js)', () => {
  describe('parsePagination', () => {
    it('sin parámetros entrega la primera página con el tamaño por defecto', () => {
      expect(parsePagination()).to.deep.equal({ page: 1, limit: 10, skip: 0 });
      expect(parsePagination({})).to.deep.equal({ page: 1, limit: 10, skip: 0 });
      expect(PAGINATION).to.deep.equal({ DEFAULT_PAGE: 1, DEFAULT_LIMIT: 10, MAX_LIMIT: 100, MAX_PAGE: 999999999 });
    });

    it('convierte los textos de la URL en números y calcula cuántos documentos se saltan', () => {
      expect(parsePagination({ page: '3', limit: '25' })).to.deep.equal({ page: 3, limit: 25, skip: 50 });
      expect(parsePagination({ page: '2' })).to.deep.equal({ page: 2, limit: 10, skip: 10 });
      expect(parsePagination({ limit: '100' })).to.deep.equal({ page: 1, limit: 100, skip: 0 });
      expect(parsePagination({ page: '999999999', limit: '100' }).skip).to.equal(99999999800);
    });

    it('rechaza una página que no es un entero entre 1 y 999999999', () => {
      for (const page of ['0', '-1', '1.5', 'abc', '', ' 2', '+1', '01', '1e3', '0x10', '1000000000', '9999999999', ['1', '2'], { a: '1' }, 2, null]) {
        expect(() => parsePagination({ page }), JSON.stringify(page))
          .to.throw(AppError, 'El parámetro page debe ser un número entero entre 1 y 999999999')
          .that.includes({ code: 'INVALID_PAGINATION', statusCode: 400 });
      }
    });

    it('rechaza un tamaño de página que no es un entero entre 1 y 100', () => {
      for (const limit of ['0', '-5', '101', '1000', '10.5', 'todos', '', ['10', '20'], 10, null]) {
        expect(() => parsePagination({ limit }), JSON.stringify(limit))
          .to.throw(AppError, 'limit')
          .that.includes({ code: 'INVALID_PAGINATION' });
      }
    });
  });

  describe('toPage', () => {
    it('agrega a los resultados la posición de la página y el total de páginas', () => {
      const items = [{ _id: 'a' }];

      expect(toPage({ items, total: 21 }, { page: 3, limit: 10 })).to.deep.equal({
        items,
        page: 3,
        limit: 10,
        total: 21,
        totalPages: 3,
      });
      expect(toPage({ items: [], total: 0 }, { page: 1, limit: 10 }).totalPages).to.equal(0);
      expect(toPage({ items, total: 10 }, { page: 1, limit: 10 }).totalPages).to.equal(1);
    });
  });
});
