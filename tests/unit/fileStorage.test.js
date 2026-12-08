import { expect } from 'chai';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanOriginalName, createFileStorage } from '../../src/utils/fileStorage.js';
import { DOCUMENT_TYPES, UPLOAD_LIMITS, UPLOAD_TEMP_MAX_AGE_MS } from '../../src/constants/index.js';

describe('Almacenamiento de archivos (utils/fileStorage.js)', () => {
  let carpeta;
  let root;
  let storage;

  /** Deja un archivo en la carpeta temporal, como lo haría Multer, y devuelve su descripción. */
  function recibir(contenido = 'contenido', cambios = {}) {
    const filename = `${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`;
    const ruta = path.join(storage.tempDirectory, filename);
    fs.writeFileSync(ruta, contenido);
    return {
      path: ruta,
      filename,
      originalname: 'cedula.pdf',
      mimetype: 'application/pdf',
      size: Buffer.byteLength(contenido),
      ...cambios,
    };
  }

  beforeEach(() => {
    carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'shipnow-storage-'));
    root = path.join(carpeta, 'cargas');
    storage = createFileStorage({ root });
  });

  afterEach(() => fs.rmSync(carpeta, { recursive: true, force: true }));

  /** Ubicación real de un archivo guardado: `path` empieza en la carpeta de cargas. */
  const ubicacion = (documento) => path.join(carpeta, documento.path);

  it('crea la carpeta temporal y una carpeta por tipo de documento', () => {
    expect(fs.readdirSync(root).sort()).to.deep.equal(['documents', 'licenses', 'proofs', 'tmp']);
    expect(storage.tempDirectory).to.equal(path.join(root, 'tmp'));
    // Crearlo de nuevo sobre una carpeta que ya existe no falla ni borra nada
    fs.writeFileSync(path.join(root, 'documents', 'previo.pdf'), 'x');
    createFileStorage({ root });
    expect(fs.existsSync(path.join(root, 'documents', 'previo.pdf'))).to.equal(true);
  });

  it('resuelve una carpeta relativa una sola vez, al crearse', () => {
    const relativa = path.relative(process.cwd(), root);

    expect(createFileStorage({ root: relativa }).tempDirectory).to.equal(path.join(root, 'tmp'));
  });

  /** Deja un archivo en la carpeta de cargas como si se hubiera escrito hace `antiguedadMs`. */
  function escribirAntiguo(relativa, antiguedadMs) {
    const ruta = path.join(root, relativa);
    fs.writeFileSync(ruta, 'x');
    const fecha = new Date(Date.now() - antiguedadMs);
    fs.utimesSync(ruta, fecha, fecha);
  }

  it('al crearse, borra lo que una carga interrumpida dejó hace tiempo en la carpeta temporal', () => {
    const antiguo = 2 * UPLOAD_TEMP_MAX_AGE_MS;
    escribirAntiguo('tmp/1796613342261-9888f468cc6ed883.pdf', antiguo);
    // Solo borra archivos con la forma de los nombres que genera el servidor
    escribirAntiguo('tmp/.gitkeep', antiguo);
    escribirAntiguo('tmp/notas.txt', antiguo);
    escribirAntiguo('proofs/1796613342324-f152822518dc94d3.png', antiguo);

    createFileStorage({ root });

    expect(fs.readdirSync(path.join(root, 'tmp')).sort()).to.deep.equal(['.gitkeep', 'notas.txt']);
    expect(fs.readdirSync(path.join(root, 'proofs'))).to.deep.equal(['1796613342324-f152822518dc94d3.png']);
  });

  it('al crearse, no toca un archivo temporal reciente: puede ser la carga en curso de otra instancia', () => {
    const enCurso = '1796613342261-9888f468cc6ed883.pdf';
    escribirAntiguo(`tmp/${enCurso}`, UPLOAD_TEMP_MAX_AGE_MS / 2);

    createFileStorage({ root });

    expect(fs.readdirSync(path.join(root, 'tmp'))).to.deep.equal([enCurso]);
  });

  it('si la carpeta no se puede preparar, falla con un error de configuración que nombra UPLOADS_DIR', () => {
    const ocupada = path.join(carpeta, 'archivo.txt');
    fs.writeFileSync(ocupada, 'no es una carpeta');

    expect(() => createFileStorage({ root: ocupada }))
      .to.throw(/carpeta de cargas .*UPLOADS_DIR/)
      .with.property('name', 'ConfigError');
  });

  it('keep pasa el archivo a la carpeta de su tipo y devuelve sus metadatos', async () => {
    const casos = [
      [DOCUMENT_TYPES.USER_DOCUMENT, 'documents'],
      [DOCUMENT_TYPES.DRIVER_LICENSE, 'licenses'],
      [DOCUMENT_TYPES.DELIVERY_PROOF, 'proofs'],
    ];

    for (const [type, esperada] of casos) {
      const file = recibir('contenido del archivo');
      const antes = Date.now();
      const documento = await storage.keep(file, type);

      expect(documento).to.have.all.keys('originalName', 'fileName', 'path', 'mimeType', 'size', 'type', 'uploadedAt');
      expect(documento).to.include({
        originalName: 'cedula.pdf',
        fileName: file.filename,
        mimeType: 'application/pdf',
        size: 21,
        type,
      });
      expect(documento.uploadedAt.getTime()).to.be.within(antes, Date.now());
      // La ruta parte en la carpeta de cargas: no dice dónde está esa carpeta en el servidor
      expect(documento.path).to.equal(`cargas/${esperada}/${file.filename}`);
      expect(fs.readFileSync(path.join(root, esperada, file.filename), 'utf8')).to.equal('contenido del archivo');
      expect(fs.existsSync(file.path), 'copia en la carpeta temporal').to.equal(false);
    }
  });

  it('keep falla si el archivo recibido ya no está, sin crear nada', async () => {
    const file = recibir();
    fs.rmSync(file.path);

    let error;
    await storage.keep(file, DOCUMENT_TYPES.USER_DOCUMENT).catch((falla) => {
      error = falla;
    });

    expect(error?.code).to.equal('ENOENT');
    expect(fs.readdirSync(path.join(root, 'documents'))).to.deep.equal([]);
  });

  it('discard borra el archivo de la carpeta temporal y tolera que ya no exista', async () => {
    const file = recibir();

    await storage.discard(file);
    expect(fs.existsSync(file.path)).to.equal(false);

    await storage.discard(file);
    await storage.discard(undefined);
    await storage.discard({});
  });

  it('discard no toca un archivo que ya pasó a su carpeta', async () => {
    const file = recibir();
    const documento = await storage.keep(file, DOCUMENT_TYPES.USER_DOCUMENT);

    await storage.discard(file);

    expect(fs.existsSync(ubicacion(documento))).to.equal(true);
  });

  it('remove borra un archivo guardado y trata como borrado uno que ya no existe', async () => {
    const documento = await storage.keep(recibir(), DOCUMENT_TYPES.DELIVERY_PROOF);

    expect(await storage.remove(documento)).to.equal(true);
    expect(fs.existsSync(ubicacion(documento))).to.equal(false);
    expect(await storage.remove(documento)).to.equal(true);
  });

  it('remove ubica el archivo por su tipo y su nombre: nunca borra fuera de la carpeta de cargas', async () => {
    const ajeno = path.join(carpeta, 'ajeno.txt');
    fs.writeFileSync(ajeno, 'no se toca');
    const type = DOCUMENT_TYPES.USER_DOCUMENT;

    expect(await storage.remove({ type, fileName: '../../ajeno.txt' })).to.equal(false);
    expect(await storage.remove({ type, fileName: ajeno })).to.equal(false);
    expect(await storage.remove({ type, fileName: '' })).to.equal(false);
    expect(await storage.remove({ type: 'tmp', fileName: 'ajeno.txt' })).to.equal(false);
    expect(await storage.remove({ type: '__proto__', fileName: 'ajeno.txt' })).to.equal(false);
    expect(await storage.remove({ fileName: 'ajeno.txt' })).to.equal(false);
    expect(await storage.remove(undefined)).to.equal(false);
    // La ruta escrita en los metadatos no se usa para borrar
    expect(await storage.remove({ type, fileName: 'ajeno.txt', path: ajeno })).to.equal(true);
    expect(fs.readFileSync(ajeno, 'utf8')).to.equal('no se toca');
  });

  it('remove informa false si el archivo existe y no se puede borrar', async () => {
    // Una carpeta no se puede borrar como si fuera un archivo
    fs.mkdirSync(path.join(root, 'documents', 'carpeta.pdf'));

    expect(await storage.remove({ type: DOCUMENT_TYPES.USER_DOCUMENT, fileName: 'carpeta.pdf' })).to.equal(false);
  });

  describe('cleanOriginalName', () => {
    it('conserva un nombre común, con espacios, tildes y eñes', () => {
      expect(cleanOriginalName('Licencia de conducir - Iñaki Núñez.pdf')).to.equal(
        'Licencia de conducir - Iñaki Núñez.pdf',
      );
    });

    it('descarta las carpetas, con cualquiera de los dos separadores', () => {
      expect(cleanOriginalName('../../etc/passwd')).to.equal('passwd');
      expect(cleanOriginalName('C:\\Users\\camila\\cedula.pdf')).to.equal('cedula.pdf');
    });

    it('quita los caracteres de control y acota el largo', () => {
      expect(cleanOriginalName('ce\u0000du\nla\r.pdf')).to.equal('cedula.pdf');
      expect(cleanOriginalName('a'.repeat(1000))).to.have.length(UPLOAD_LIMITS.ORIGINAL_NAME_MAX_LENGTH);
    });

    it('si el corte cae en medio de un emoji, no deja su mitad', () => {
      const casiLleno = 'a'.repeat(UPLOAD_LIMITS.ORIGINAL_NAME_MAX_LENGTH - 1);

      expect(cleanOriginalName(`${casiLleno}😀.pdf`)).to.equal(casiLleno);
      // Un emoji que cabe completo se conserva
      expect(cleanOriginalName('foto 😀.png')).to.equal('foto 😀.png');
    });

    it('quita los saltos de línea Unicode y las marcas que invierten el sentido del texto', () => {
      expect(cleanOriginalName('fac\u202Efdp.exe\u2028x\u2029\u2066y')).to.equal('facfdp.exexy');
    });

    it('usa un nombre genérico cuando no queda nada', () => {
      for (const nombre of ['', '   ', '/', undefined, null, '\u0000']) {
        expect(cleanOriginalName(nombre), JSON.stringify(nombre)).to.equal('archivo');
      }
    });
  });
});
