import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Espera hasta que la condición se cumpla o venza el plazo; devuelve si se cumplió. */
export async function waitFor(condicion, plazoMs = 2000) {
  const limite = Date.now() + plazoMs;
  while (!condicion()) {
    if (Date.now() > limite) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

/** Pide al sistema un puerto libre. */
export function getFreePort() {
  return new Promise((resolve, reject) => {
    const sonda = net.createServer();
    sonda.once('error', reject);
    sonda.listen(0, () => {
      const { port } = sonda.address();
      sonda.close(() => resolve(port));
    });
  });
}

/**
 * Lee un archivo de log del servidor de prueba, por ejemplo `combined` o `error`. Junta los
 * archivos con fecha (`combined-2026-08-01.log`) en vez de seguir el enlace `combined.log`, que
 * en Windows puede no crearse.
 * @returns {string} el contenido, o un texto vacío si el archivo todavía no existe
 */
export function readLogFile(logsDir, nombre) {
  if (!fs.existsSync(logsDir)) return '';
  const patron = new RegExp(`^${nombre}-\\d{4}-\\d{2}-\\d{2}\\.log$`);
  return fs
    .readdirSync(logsDir)
    .filter((archivo) => patron.test(archivo))
    .sort()
    .map((archivo) => fs.readFileSync(path.join(logsDir, archivo), 'utf8'))
    .join('');
}

const SERVER_PATH = fileURLToPath(new URL('../../src/server.js', import.meta.url));
const START_ATTEMPTS = 3;
const STOP_TIMEOUT_MS = 3000;

/**
 * Levanta el servidor real (src/server.js) en otro proceso, desde una carpeta temporal: así no
 * lee el archivo .env del proyecto y sus archivos de log quedan fuera del repositorio.
 *
 * @param {Record<string, string>} env variables que se agregan o reemplazan (por ejemplo, NODE_ENV)
 * @param {{ mustListen?: boolean, nodeArgs?: string[], startedWhen?: string }} [opciones] con
 *   `mustListen: false` el test espera que el arranque falle; si no, un servidor que no llega a
 *   escuchar es un error. `nodeArgs`: opciones de Node que van antes del archivo (por ejemplo,
 *   `--import`). `startedWhen`: texto del registro que da por iniciado el proceso (por defecto,
 *   el aviso de que está escuchando)
 * @returns {Promise<{ base: string, port: number, logsDir: string, stdout: () => string,
 *   stderr: () => string, combinedLog: () => string, errorLog: () => string,
 *   exited: Promise<number|null>, signal: (nombre: string) => boolean,
 *   stop: () => Promise<void> }>} se resuelve cuando el servidor escucha o cuando el proceso
 *   termina. `combinedLog` y `errorLog` leen los archivos de log: fuera de desarrollo la
 *   aplicación no escribe su registro en la consola
 */
export async function startServer(env = {}, { mustListen = true, nodeArgs = [], startedWhen = 'escuchando' } = {}) {
  let cwd;
  let port;
  let proceso;
  let stdout;
  let stderr;
  let exited;
  let escuchando;

  for (let intento = 1; ; intento += 1) {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'shipnow-server-'));
    port = await getFreePort();
    proceso = spawn(process.execPath, [...nodeArgs, SERVER_PATH], {
      cwd,
      env: { ...process.env, PORT: String(port), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    stdout = '';
    stderr = '';
    proceso.stdout.on('data', (chunk) => { stdout += chunk; });
    proceso.stderr.on('data', (chunk) => { stderr += chunk; });
    exited = new Promise((resolve) => proceso.once('exit', resolve));

    // El aviso se busca en el archivo de actividad: lo escribe en todos los entornos que registran
    const logsDir = path.join(cwd, 'logs');
    escuchando = await Promise.race([
      exited.then(() => false),
      waitFor(() => readLogFile(logsDir, 'combined').includes(startedWhen), 15000),
    ]);

    // Entre pedir un puerto libre y abrirlo, otro proceso pudo tomarlo: se intenta con otro.
    // Si el test eligió el puerto, la falla es justo lo que quiere observar.
    const puertoTomado = !escuchando && !('PORT' in env) && stderr.includes('EADDRINUSE');
    if (!puertoTomado || intento === START_ATTEMPTS) break;
    fs.rmSync(cwd, { recursive: true, force: true });
  }

  const stop = async () => {
    // SIGTERM inicia el cierre ordenado; si una conexión de la prueba lo retiene, se termina sin esperar
    proceso.kill();
    const forzar = setTimeout(() => proceso.kill('SIGKILL'), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(forzar);
    // En Windows la carpeta puede seguir tomada un instante después de terminar el proceso
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };

  if (mustListen && !escuchando) {
    await stop();
    throw new Error(`El servidor de prueba no llegó a escuchar peticiones.\n${stderr || stdout}`);
  }

  return {
    base: `http://127.0.0.1:${port}`,
    port,
    logsDir: path.join(cwd, 'logs'),
    stdout: () => stdout,
    stderr: () => stderr,
    combinedLog: () => readLogFile(path.join(cwd, 'logs'), 'combined'),
    errorLog: () => readLogFile(path.join(cwd, 'logs'), 'error'),
    exited,
    signal: (nombre) => proceso.kill(nombre),
    stop,
  };
}
