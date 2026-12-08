// Se carga con `node --import` antes del servidor: al recibir SIGUSR2 lanza un error que nadie
// captura, para comprobar cómo reacciona la aplicación ante una falla inesperada.
process.on('SIGUSR2', () => {
  throw new Error('falla de prueba no controlada');
});
