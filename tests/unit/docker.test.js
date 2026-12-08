import { expect } from 'chai';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Los finales de línea se leen siempre como LF, aunque el clon los haya convertido a CRLF
const leer = (nombre) =>
  fs.readFileSync(fileURLToPath(new URL(`../../${nombre}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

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

    it('se construye en dos etapas: la imagen final toma las dependencias ya instaladas de la primera', () => {
      const etapas = instrucciones('FROM');

      expect(etapas).to.have.length(2);
      expect(etapas[0]).to.match(/ AS dependencies$/);
      expect(lineas).to.include('COPY --from=dependencies /app/node_modules ./node_modules');
      // pnpm solo existe en la primera etapa: ninguna instrucción posterior a la segunda lo usa
      const final = lineas.slice(lineas.indexOf(etapas[1]));
      expect(final.filter((linea) => /pnpm|corepack/.test(linea))).to.be.empty;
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

  describe('docker-compose.yml', () => {
    const texto = leer('docker-compose.yml');
    const lineas = entradas('docker-compose.yml');
    /** Líneas de un servicio: desde su nombre hasta el siguiente bloque del mismo nivel. */
    const servicio = (nombre) => {
      const desde = texto.indexOf(`\n  ${nombre}:\n`);
      const resto = texto.slice(desde + 1);
      const hasta = resto.search(/\n {0,2}[a-z#]/);
      return resto.slice(0, hasta === -1 ? undefined : hasta);
    };

    it('levanta dos servicios: la API, construida con el Dockerfile, y MongoDB', () => {
      expect(servicio('api')).to.match(/\n {4}build: \.\n/);
      expect(servicio('mongo')).to.match(/\n {4}image: mongo:\d+\n/);
      expect(servicio('api')).to.match(/MONGODB_URI: mongodb:\/\/mongo:27017\/\w+/);
    });

    it('MongoDB tiene healthcheck y la API no inicia hasta que la base esté lista', () => {
      expect(servicio('mongo')).to.match(/\n {4}healthcheck:\n {6}test: \[.*mongosh.*ping.*\]/);
      expect(servicio('api')).to.match(/\n {4}depends_on:\n {6}mongo:\n {8}condition: service_healthy\n/);
    });

    it('la API tiene su propio healthcheck, que consulta GET /health', () => {
      expect(servicio('api')).to.match(/\n {4}healthcheck:\n {6}test: \[.*wget.*:8080\/health"\]/);
    });

    it('entrega a la API todas las variables obligatorias, y el secreto no está escrito en el archivo', () => {
      for (const variable of ['NODE_ENV', 'PORT', 'MONGODB_URI', 'JWT_SECRET']) {
        expect(servicio('api'), variable).to.match(new RegExp(`\\n {6}${variable}: \\S`));
      }
      expect(lineas.filter((linea) => linea.startsWith('JWT_SECRET:'))).to.have.length(1);
      expect(servicio('api')).to.match(/JWT_SECRET: \$\{JWT_SECRET:\?[^}]+\}/);
      // Ninguna cadena de conexión con usuario y clave
      expect(texto).to.not.match(/:\/\/[^\s/]+:[^\s/]+@/);
    });

    it('guarda en volúmenes los datos de la base, los registros y los archivos subidos', () => {
      expect(servicio('mongo')).to.include('- mongo-data:/data/db');
      expect(servicio('api')).to.include('- api-logs:/app/logs').and.include('- api-uploads:/app/uploads');
      expect(texto).to.match(/\nvolumes:\n {2}mongo-data:\n {2}mongo-config:\n {2}api-logs:\n {2}api-uploads:\n/);
    });

    it('solo la API publica un puerto: la base queda dentro de la red de Compose', () => {
      expect(servicio('api')).to.match(/\n {4}ports:\n(\s+#.*\n)* {6}- "\$\{PORT:-8080\}:8080"/);
      expect(servicio('mongo')).to.not.match(/\n {4}ports:/);
    });

    it('no entra a la imagen: .dockerignore lo excluye', () => {
      expect(entradas('.dockerignore')).to.include('docker-compose*');
    });
  });
});
