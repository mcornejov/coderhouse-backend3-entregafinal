import { ENVIRONMENTS } from './constants/index.js';

// Punto de entrada: carga la configuración, conecta la base de datos y abre el puerto.
// Si algo de eso falla, la aplicación no puede funcionar: se registra como `fatal` y el proceso
// termina con código 1. No se usa process.exit(): así el registro alcanza a escribirse en los
// archivos de log antes de que el proceso termine.
// Con el servidor en marcha, SIGTERM (`docker stop`) y SIGINT (Ctrl+C) inician un cierre ordenado.

const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'];

/** Logger con los valores por defecto, para cuando no se pudo crear el de la aplicación. */
async function createFallbackLogger() {
  const { createLogger } = await import('./config/logger.config.js');
  return createLogger();
}

/**
 * Registra por qué la aplicación no puede seguir en marcha. El logger escribe en la consola solo
 * en desarrollo; en los demás entornos el motivo se escribe además en stderr, para que quien
 * inició el proceso (una terminal, `docker compose up`) vea por qué terminó sin abrir los archivos.
 * Es lo único que la aplicación escribe en la consola fuera de desarrollo.
 *
 * @param {object} logger
 * @param {string} [environment] entorno de la aplicación; desconocido si la configuración no cargó
 * @param {string} message
 * @param {string} [stack]
 */
function reportFatal(logger, environment, message, stack) {
  logger.fatal(stack ? { message, stack } : message);
  if (environment !== ENVIRONMENTS.DEVELOPMENT) {
    process.stderr.write(stack ? `${message}\n${stack}\n` : `${message}\n`);
  }
}

async function start() {
  let config;
  let connectDB;
  let disconnectDB;
  let logger;
  let app;
  let createShutdown;

  // La configuración se valida al importarla. Se importa aquí, y no al inicio del archivo,
  // para registrar solo el mensaje cuando falta una variable, sin la traza de Node.
  try {
    ({ config, connectDB, disconnectDB } = await import('./config/index.js'));
    ({ logger } = await import('./utils/logger.js'));
    ({ default: app } = await import('./app.js'));
    ({ createShutdown } = await import('./utils/shutdown.js'));
  } catch (error) {
    if (error?.name !== 'ConfigError') throw error;
    reportFatal(await createFallbackLogger(), undefined, error.message);
    process.exitCode = 1;
    return;
  }

  // Las señales se atienden desde ya. Si llega una antes de que exista un servidor que cerrar
  // (por ejemplo, `docker stop` mientras se conecta a MongoDB), el arranque se detiene en su
  // siguiente paso. Sin esto, un proceso con PID 1, como en el contenedor, la ignoraría
  let shutdown;
  let stopRequested = false;
  let startFailed = false;
  for (const signal of SHUTDOWN_SIGNALS) {
    process.on(signal, () => {
      if (shutdown) {
        shutdown(`Señal ${signal} recibida`);
        return;
      }
      stopRequested = true;
      logger.info(`Señal ${signal} recibida durante el arranque: la aplicación no se inicia`);
    });
  }

  // Un error que nadie capturó deja a la aplicación en un estado desconocido: se registra con
  // su traza y la aplicación termina con código 1, para que quien administra el proceso lo
  // reinicie. Se atiende desde antes de conectar: el driver de MongoDB puede lanzar uno fuera
  // de la promesa de conexión (por ejemplo, con una lista de servidores mal escrita)
  const onFatal = (error) => {
    const message = `Error no controlado: ${error?.message ?? error}`;
    if (startFailed) {
      // El arranque ya falló y ya se informó por qué: lo que llegue después queda en el registro
      logger.error({ message, stack: error?.stack });
      return;
    }
    reportFatal(logger, config.nodeEnv, message, error?.stack);
    process.exitCode = 1;
    if (shutdown) shutdown('Error no controlado', 1);
    else stopRequested = true;
  };
  process.on('uncaughtException', onFatal);
  process.on('unhandledRejection', onFatal);

  try {
    await connectDB();
  } catch (error) {
    startFailed = true;
    reportFatal(
      logger,
      config.nodeEnv,
      `No fue posible conectar a MongoDB: ${error.message}. Revisa que MONGODB_URI apunte a una base de datos accesible`,
    );
    await disconnectDB();
    process.exitCode = 1;
    return;
  }

  if (stopRequested) {
    await disconnectDB();
    return;
  }

  // Express 5 llama a este callback también cuando listen falla (por ejemplo, puerto ocupado)
  const server = app.listen(config.port, async (error) => {
    if (error) {
      reportFatal(logger, config.nodeEnv, `No fue posible escuchar en el puerto ${config.port}: ${error.message}`);
      await disconnectDB();
      process.exitCode = 1;
      return;
    }
    logger.info(`Servidor ShipNow escuchando en el puerto ${config.port} (${config.nodeEnv})`);
  });

  shutdown = createShutdown({ server, disconnectDB, logger });
}

start().catch(async (error) => {
  // Cualquier otra falla de arranque (por ejemplo, un módulo que no carga) también queda registrada
  reportFatal(
    await createFallbackLogger(),
    undefined,
    `No fue posible iniciar la aplicación: ${error?.message}`,
    error?.stack,
  );
  process.exitCode = 1;
});
