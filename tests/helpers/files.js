import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../../src/config/index.js';

// Archivos de prueba y utilidades para mirar la carpeta de cargas del entorno de pruebas
// (una carpeta temporal que define tests/setup.js; nunca la carpeta uploads/ del proyecto).

const fixture = (nombre) => fileURLToPath(new URL(`../fixtures/${nombre}`, import.meta.url));

/** Archivos de tests/fixtures/: un PDF y una imagen válidos, y un texto que la API rechaza. */
export const FIXTURES = Object.freeze({
  PDF: fixture('document.pdf'),
  PNG: fixture('photo.png'),
  TXT: fixture('notes.txt'),
});

/** Tamaño en bytes de un archivo de prueba. */
export const sizeOf = (ruta) => fs.statSync(ruta).size;

/** Carpeta de cargas que usa la aplicación durante los tests. */
export const UPLOADS_DIR = config.uploadsDir;

/**
 * @returns {string[]} los archivos guardados en la carpeta de cargas, como `carpeta/archivo`
 *   (por ejemplo, `documents/1796613342261-9888f468cc6ed883.pdf`), en orden alfabético
 */
export function storedFiles() {
  return fs
    .readdirSync(UPLOADS_DIR, { withFileTypes: true })
    .filter((entrada) => entrada.isDirectory())
    .flatMap((carpeta) =>
      fs.readdirSync(path.join(UPLOADS_DIR, carpeta.name)).map((archivo) => `${carpeta.name}/${archivo}`),
    )
    .filter((ruta) => !ruta.endsWith('.gitkeep'))
    .sort();
}

/** Deja vacías las carpetas de cargas: cada grupo de tests la llama junto con clearDatabase. */
export function clearUploads() {
  for (const ruta of storedFiles()) fs.rmSync(path.join(UPLOADS_DIR, ruta), { force: true });
}
