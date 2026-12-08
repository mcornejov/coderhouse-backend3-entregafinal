import { SHUTDOWN } from '../constants/index.js';

/**
 * Lleva la cuenta de las conexiones abiertas del servidor y de las peticiones que atiende cada
 * una. Durante el cierre permite cortar las que no tienen ninguna petición en curso: las que
 * quedan abiertas por keep-alive después de responder y las que nunca enviaron una petición.
 * @param {import('node:http').Server} server
 * @returns {{ closeIdle: () => void }}
 */
function trackConnections(server) {
  /** @type {Map<import('node:net').Socket, number>} peticiones en curso de cada conexión */
  const enCurso = new Map();

  server.on('connection', (socket) => {
    enCurso.set(socket, 0);
    socket.once('close', () => enCurso.delete(socket));
  });
  server.on('request', (req, res) => {
    const { socket } = req;
    enCurso.set(socket, (enCurso.get(socket) ?? 0) + 1);
    res.once('close', () => {
      if (enCurso.has(socket)) enCurso.set(socket, enCurso.get(socket) - 1);
    });
  });

  return {
    closeIdle() {
      for (const [socket, peticiones] of enCurso) {
        if (peticiones === 0) socket.destroy();
      }
    },
  };
}

/**
 * Prepara el cierre ordenado del servidor: deja de aceptar conexiones, espera a que terminen las
 * peticiones en curso y cierra la conexión a MongoDB. El proceso termina por sí solo cuando no
 * queda nada abierto, de modo que el registro alcanza a escribirse.
 *
 * Si las peticiones no terminan dentro del plazo, se cortan sus conexiones; y si aun así el
 * proceso sigue en pie, se termina a la fuerza con `exit`.
 *
 * Debe crearse antes de que el servidor reciba conexiones, porque las cuenta desde ese momento.
 *
 * @param {object} dependencias
 * @param {import('node:http').Server} dependencias.server
 * @param {() => Promise<void>} dependencias.disconnectDB
 * @param {object} dependencias.logger
 * @param {number} [dependencias.timeoutMs] plazo para las peticiones en curso
 * @param {number} [dependencias.forcedExitDelayMs] espera adicional antes de forzar la salida
 * @param {number} [dependencias.sweepIntervalMs] cada cuánto se cierran las conexiones sin peticiones
 * @param {(code: number) => void} [dependencias.exit]
 * @param {(code: number) => void} [dependencias.setExitCode]
 * @returns {(motivo: string, exitCode?: number) => Promise<void>} función de cierre. Solo la
 *   primera llamada inicia el cierre; una posterior puede subir el código de salida (por
 *   ejemplo, un error no controlado mientras se cerraba por una señal)
 */
export function createShutdown({
  server,
  disconnectDB,
  logger,
  timeoutMs = SHUTDOWN.REQUESTS_TIMEOUT_MS,
  forcedExitDelayMs = SHUTDOWN.FORCED_EXIT_DELAY_MS,
  sweepIntervalMs = SHUTDOWN.IDLE_SWEEP_INTERVAL_MS,
  exit = (code) => process.exit(code),
  setExitCode = (code) => {
    process.exitCode = code;
  },
}) {
  const conexiones = trackConnections(server);
  let closing = false;
  let codigo = 0;

  return async function shutdown(motivo, exitCode = 0) {
    codigo = Math.max(codigo, exitCode);
    if (closing) return;
    closing = true;

    logger.info(`${motivo}: cerrando el servidor`);

    // Una conexión keep-alive queda abierta después de responder: se cierran a medida que
    // quedan sin peticiones, para no esperar a que venzan por inactividad
    conexiones.closeIdle();
    const barrido = setInterval(() => conexiones.closeIdle(), sweepIntervalMs);
    barrido.unref();

    // Los temporizadores no retienen al proceso: si todo cierra antes, nunca se ejecutan
    const plazo = setTimeout(() => {
      codigo = 1;
      logger.error(`Las peticiones en curso no terminaron en ${timeoutMs} ms: se cortan sus conexiones`);
      server.closeAllConnections();
      setTimeout(() => exit(1), forcedExitDelayMs).unref();
    }, timeoutMs);
    plazo.unref();

    try {
      // close() deja de aceptar conexiones y avisa cuando se cerró la última
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await disconnectDB();
      logger.info('Servidor cerrado');
    } catch (error) {
      codigo = 1;
      logger.error({ message: `El cierre del servidor falló: ${error?.message}`, stack: error?.stack });
    } finally {
      clearInterval(barrido);
      clearTimeout(plazo);
      setExitCode(codigo);
    }
  };
}
