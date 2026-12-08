import { expect } from 'chai';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const leer = (nombre) => fs.readFileSync(fileURLToPath(new URL(`../../${nombre}`, import.meta.url)), 'utf8');

/** Entradas de un archivo de exclusiones, sin comentarios ni líneas en blanco. */
const entradas = (nombre) =>
  leer(nombre)
    .split('\n')
    .map((linea) => linea.trim())
    .filter((linea) => linea && !linea.startsWith('#'));

describe('Archivos de Docker y cuidado del repositorio', () => {
  describe('.dockerignore', () => {
    const ignorados = entradas('.dockerignore');

    it('deja fuera de la imagen dependencias, variables de entorno, Git, registros, cargas, cobertura y temporales', () => {
      expect(ignorados).to.include.members([
        '**/node_modules',
        '.env',
        '**/.env*',
        '**/*.pem',
        '.git',
        '**/logs',
        '**/*.log',
        '**/uploads',
        '**/coverage',
        'tests',
        '**/tmp',
        '**/*.tmp',
      ]);
    });

    it('no excluye nada de lo que la aplicación necesita para instalarse y ejecutarse', () => {
      const necesarios = ['src', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

      expect(ignorados.filter((entrada) => entrada.startsWith('!'))).to.be.empty;
      for (const necesario of necesarios) {
        expect(ignorados, necesario).to.not.include(necesario);
        expect(ignorados, necesario).to.not.include(`**/${necesario}`);
        expect(fs.existsSync(fileURLToPath(new URL(`../../${necesario}`, import.meta.url))), necesario).to.equal(true);
      }
      // Tampoco un comodín que se lleve todo el proyecto o todo el código
      expect(ignorados.filter((entrada) => /^\*+$|^\.$|^(\*\*\/)?\*\.(js|json|yaml)$/.test(entrada))).to.be.empty;
    });
  });

  describe('.gitignore', () => {
    const ignorados = entradas('.gitignore');

    it('mantiene fuera del repositorio dependencias, variables de entorno, registros, cargas, cobertura y temporales', () => {
      expect(ignorados).to.include.members([
        'node_modules/',
        '.env',
        '.env.*',
        '*.pem',
        'logs/*',
        '*.log',
        'uploads/**',
        'coverage/',
        '/tmp/',
        '*.tmp',
      ]);
    });

    it('de los archivos de entorno solo deja versionar las plantillas sin valores reales', () => {
      expect(ignorados.filter((entrada) => entrada.startsWith('!.env'))).to.deep.equal(['!.env.example', '!.env.test.example']);
      for (const plantilla of ['.env.example', '.env.test.example']) {
        // Ninguna línea de una plantilla trae una cadena de conexión con usuario y clave
        expect(leer(plantilla), plantilla).to.not.match(/^[^#\n]*:\/\/[^\s/<]+:[^\s/<]+@/m);
      }
    });

    it('conserva las carpetas de registros y de cargas con un .gitkeep, sin su contenido', () => {
      expect(ignorados).to.include.members(['!logs/.gitkeep', '!uploads/**/.gitkeep']);
      for (const carpeta of ['logs', 'uploads/documents', 'uploads/licenses', 'uploads/proofs', 'uploads/tmp']) {
        expect(fs.existsSync(fileURLToPath(new URL(`../../${carpeta}/.gitkeep`, import.meta.url))), carpeta).to.equal(true);
      }
    });
  });

  describe('Dockerfile', () => {
    const lineas = entradas('Dockerfile');
    const instrucciones = (nombre) => lineas.filter((linea) => linea.startsWith(`${nombre} `));

    it('parte de una imagen de Node, instala con el lockfile, expone el puerto y ejecuta la aplicación', () => {
      expect(instrucciones('FROM').every((linea) => /^FROM node:\d+-alpine/.test(linea))).to.equal(true);
      expect(instrucciones('WORKDIR')).to.include('WORKDIR /app');
      expect(lineas).to.include('RUN pnpm install --frozen-lockfile --prod');
      expect(lineas).to.include('COPY . .');
      expect(lineas).to.include('EXPOSE 8080');
      expect(lineas.at(-1)).to.equal('CMD ["node", "src/server.js"]');
    });

    it('ejecuta el mismo archivo que npm start', () => {
      const { scripts } = JSON.parse(leer('package.json'));
      expect(scripts.start).to.equal('node src/server.js');
    });

    it('no corre como root, consulta el health check y no trae valores de configuración sensibles', () => {
      const texto = lineas.join('\n');

      expect(lineas).to.include('USER node');
      expect(lineas.indexOf('USER node')).to.be.above(lineas.indexOf('COPY . .'));
      expect(texto).to.match(/HEALTHCHECK [^\n]*\n\s*CMD wget [^\n]*\/health/);
      expect(texto).to.not.match(/MONGODB_URI|JWT_SECRET|CLIENT_URL/);
      expect(instrucciones('COPY').join('\n')).to.not.include('.env');
    });
  });
});
