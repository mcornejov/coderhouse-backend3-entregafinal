# ShipNow API · Pre-entrega 8

**ShipNow** es una API REST para una plataforma de logística, desarrollada desde cero con Node.js,
Express y MongoDB para el curso Programación Backend III de Coderhouse.

Esta entrega la deja **lista para producción y para ejecutarse en un contenedor**: listados
paginados, configuración por entorno que se valida al iniciar, health check, un criterio para los
endpoints internos, cierre ordenado, `Dockerfile` y `.dockerignore`.

Se construye sobre la [pre-entrega 7](https://github.com/mcornejov/coderhouse-backend3-preentrega7)
(carga de archivos), que enlaza las anteriores.

## Contenido

- [Qué evalúa esta entrega](#qué-evalúa-esta-entrega)
- [Cómo correr el proyecto en local](#cómo-correr-el-proyecto-en-local)
  - [Variables de entorno](#variables-de-entorno)
- [Performance y escalabilidad](#performance-y-escalabilidad)
  - [Paginación, límites y filtros](#paginación-límites-y-filtros)
  - [Otras medidas](#otras-medidas)
- [Configuración y health check](#configuración-y-health-check)
  - [Validación al iniciar](#validación-al-iniciar)
  - [Health check](#health-check)
  - [Endpoints internos en producción](#endpoints-internos-en-producción)
  - [Seguridad y cierre ordenado](#seguridad-y-cierre-ordenado)
- [Docker](#docker)
  - [Construir la imagen](#construir-la-imagen)
  - [Ejecutar el contenedor](#ejecutar-el-contenedor)
  - [Variables y puerto del contenedor](#variables-y-puerto-del-contenedor)
  - [Probar el contenedor](#probar-el-contenedor)
  - [Qué hace el Dockerfile](#qué-hace-el-dockerfile)
  - [Logs y archivos subidos en el contenedor](#logs-y-archivos-subidos-en-el-contenedor)
- [Archivos que no se suben](#archivos-que-no-se-suben)
  - [Qué excluye .dockerignore](#qué-excluye-dockerignore)
  - [Qué excluye .gitignore](#qué-excluye-gitignore)
- [Testing](#testing)
- [Documentación con Swagger](#documentación-con-swagger)
- [Entregas anteriores](#entregas-anteriores)

## Qué evalúa esta entrega

| Criterio | Cómo está resuelto | Detalle |
|---|---|---|
| Performance y escalabilidad | Los cuatro listados van paginados (`page`, `limit`, tope de 100) y con filtros; índices, proyecciones y límites de tamaño en cuerpos y archivos | [Performance y escalabilidad](#performance-y-escalabilidad) |
| Configuración y health check | Siete variables documentadas, cuatro obligatorias; si falta una, la aplicación no arranca. `GET /health` informa estado, entorno, uptime y timestamp | [Configuración y health check](#configuración-y-health-check) |
| Dockerfile | Imagen de Node en dos etapas, dependencias de producción, usuario sin privilegios, puerto 8080 y health check | [Docker](#docker) |
| `.dockerignore` y cuidado de archivos | `node_modules`, `.env`, `.git`, `logs`, `uploads`, `coverage`, tests y temporales quedan fuera de la imagen, y un test lo vigila | [Archivos que no se suben](#archivos-que-no-se-suben) |
| README de producción y Docker | Este documento | [Contenido](#contenido) |

## Cómo correr el proyecto en local

Requisitos: Node.js 20.19 o superior y una base MongoDB (local o Atlas). Si no tienes MongoDB
instalado, puedes levantar uno con `docker run -d --name shipnow-mongo -p 27017:27017 mongo:8`.

```bash
git clone https://github.com/mcornejov/coderhouse-backend3-preentrega8.git
cd coderhouse-backend3-preentrega8

pnpm install          # también funciona con: npm install
cp .env.example .env  # y ajusta los valores si hace falta
pnpm start            # o: npm start
```

El servidor queda en `http://localhost:8080` (o el puerto definido en `PORT`) y `pnpm dev` lo
reinicia al guardar cambios. Para ejecutarlo en un contenedor, ver [Docker](#docker).

### Variables de entorno

[`.env.example`](.env.example) las trae todas, con valores de uso local y sin credenciales. Sirve
para los tres entornos: cambia `NODE_ENV` y los valores que correspondan.

| Variable | | Descripción | Ejemplo |
|---|---|---|---|
| `PORT` | Obligatoria | Puerto del servidor HTTP (entero entre 1 y 65535) | `8080` |
| `MONGODB_URI` | Obligatoria | Cadena de conexión a MongoDB (`mongodb://` o `mongodb+srv://`) | `mongodb://127.0.0.1:27017/shipnow` |
| `NODE_ENV` | Obligatoria | `development`, `test` o `production` | `development` |
| `JWT_SECRET` | Obligatoria | Secreto para firmar tokens. La API todavía no tiene autenticación: la variable queda validada desde ya para que ningún despliegue parta sin ella | un texto largo y aleatorio |
| `LOG_LEVEL` | Opcional | Nivel mínimo de los registros: `debug`, `http`, `info`, `warning`, `error` o `fatal` | por defecto, `debug` en desarrollo e `info` en producción |
| `CLIENT_URL` | Opcional | Origen (o varios, separados por comas) que puede llamar a la API desde un navegador (CORS) | por defecto, `http://localhost:5173` |
| `UPLOADS_DIR` | Opcional | Carpeta donde se guardan los archivos subidos | por defecto, `uploads` |

## Performance y escalabilidad

### Paginación, límites y filtros

Ningún listado devuelve la colección completa. `GET /api/users`, `/api/orders`, `/api/deliveries`
y `/api/products` reciben `page` (desde 1) y `limit` (10 por defecto, **100 como máximo**), además
de sus filtros: `role` en usuarios y `status` en pedidos, entregas y productos.

```bash
curl "http://localhost:8080/api/orders?status=created&page=2&limit=5"
```

```json
{ "status": "success", "page": 2, "limit": 5, "total": 12, "totalPages": 3, "payload": [ ... ] }
```

Ese ejemplo corresponde a una base con 12 pedidos en estado `created`. `payload` sigue siendo el
arreglo de resultados; `total` y `totalPages` cuentan los que cumplen el filtro. Una página posterior a la última responde `200` con `payload` vacío. Un valor inválido
(`page=0`, `limit=500`, `limit=abc`) responde `400 INVALID_PAGINATION`: se rechaza en vez de
corregirlo en silencio, para que quien llama sepa que no recibió lo que pidió.

`page` y `limit` se leen en [`src/utils/pagination.js`](src/utils/pagination.js), que
usan los cuatro services; cada repository pide a MongoDB solo la página (`skip` + `limit`) y
cuenta el total en paralelo (sin filtro, lo toma de los datos de la colección, sin recorrerla).

### Otras medidas

| Medida | Dónde |
|---|---|
| Índices que entregan cada página ya ordenada, con y sin filtro: `{ createdAt, _id }` y `{ role \| status, createdAt, _id }` en usuarios, pedidos y entregas, y sus equivalentes con `deletedAt` en productos. Un test revisa el plan de cada consulta: usa un índice y no recorre ni ordena la colección | [`src/models/`](src/models) |
| Proyecciones: las consultas excluyen lo que no se responde (la contraseña, `__v`) y de las relaciones traen solo un resumen | [`src/repositories/`](src/repositories) |
| Lecturas con `lean()`: objetos planos, sin el costo de los documentos de Mongoose | [`src/repositories/`](src/repositories) |
| Carga de archivos acotada: un archivo por petición, de hasta 5 MB y solo PDF, JPEG, PNG o WebP; lo demás responde `413 FILE_TOO_LARGE` o `415 INVALID_FILE_TYPE`. Los archivos quedan en `uploads/`, fuera del repositorio y de la imagen. Ese disco es almacenamiento de trabajo: para conservarlos se monta un volumen ([más abajo](#logs-y-archivos-subidos-en-el-contenedor)) y en un despliegue con varias instancias irían a un almacenamiento de objetos | [`src/middlewares/upload.middleware.js`](src/middlewares/upload.middleware.js) |
| Otros límites de entrada: cuerpo JSON de hasta 100 KB, cargas de mocks de hasta 100 elementos, pedidos de hasta 50 items | [`src/constants/index.js`](src/constants/index.js) |
| Sin operaciones que bloqueen: el hash de contraseñas y el manejo de archivos son asíncronos; lo único sincrónico ocurre una vez, al iniciar (crear las carpetas de cargas y limpiar sus restos temporales) | [`src/utils/fileStorage.js`](src/utils/fileStorage.js) |
| Registros acotados: en producción no se registra cada petición (nivel `http`), solo desde `info`; nunca cuerpos, contraseñas ni secretos; el archivo de errores rota por día y por tamaño | [`src/config/logger.config.js`](src/config/logger.config.js) |
| El health check no consulta la base: lee el estado de la conexión, así que se puede llamar cada pocos segundos | [`src/services/health.service.js`](src/services/health.service.js) |

## Configuración y health check

### Validación al iniciar

[`src/config/env.config.js`](src/config/env.config.js) es el único archivo que lee `process.env`.
Las variables obligatorias no tienen valor por defecto: si falta una o tiene un valor inválido, la
aplicación informa todos los problemas juntos, no abre el puerto y termina con código 1. Los
mensajes no repiten el valor recibido. Esta es la salida del contenedor ejecutado sin variables
(la imagen ya define `NODE_ENV` y `PORT`; en local, sin `.env`, se listan las cuatro):

```text
2026-12-07 10:51:11 [fatal]   Configuración de entorno inválida. La aplicación no puede iniciar:
  - Falta MONGODB_URI: cadena de conexión a MongoDB.
  - Falta JWT_SECRET: secreto para firmar tokens (un texto largo y aleatorio).
Revisa el archivo .env (puedes partir de .env.example) o las variables que recibe el contenedor.
```

Tampoco arranca si no logra conectarse a MongoDB o no puede preparar la carpeta de cargas.

### Health check

`GET /health` (en la raíz, como lo consultan Docker y los balanceadores):

```json
{ "status": "success", "payload": { "environment": "production", "uptime": 4, "timestamp": "2026-12-07T10:51:38.032Z", "database": "connected" } }
```

`uptime` va en segundos. Sin conexión con MongoDB responde `503 SERVICE_UNAVAILABLE`, con el
formato de error común, para que el orquestador sepa que la instancia no puede atender. No expone
variables de entorno, la cadena de conexión, versiones ni rutas del servidor.

### Endpoints internos en producción

| Endpoint | Con `NODE_ENV=production` | Por qué |
|---|---|---|
| `/api/mocks/*` | **No existe** (`404 ROUTE_NOT_FOUND`) | Crea usuarios, pedidos y entregas ficticios a pedido de cualquiera |
| `/loggerTest` | **No existe** (`404 ROUTE_NOT_FOUND`) | Escribe errores ficticios en el archivo de errores, que en producción se usa para investigar fallas reales |
| `/api/docs` y `/api/docs.json` | **Disponibles** | La documentación describe la API pública y no entrega datos; publicarla permite probar el contenedor. En producción no muestra los dos grupos anteriores |
| `/health` | **Disponible** | Lo necesitan Docker y el monitoreo |

Las rutas internas no se montan ([`src/app.js`](src/app.js)): no hay un `if` dentro de cada
controller, y la especificación de Swagger de producción se arma sin ellas. Para validar el logger
en producción basta con el arranque (`info`) y una ruta inexistente (`warning`).

### Seguridad y cierre ordenado

- **Cabeceras y CORS.** `helmet` agrega las cabeceras de seguridad y `cors` solo acepta los
  orígenes de `CLIENT_URL`. CORS aplica a páginas web: curl, Postman y Swagger UI (que se sirve
  desde la misma API) no dependen de esa variable. La API se publica por HTTP, así que no envía
  HSTS: forzar HTTPS le corresponde al proxy que termine TLS.
- **Cierre ordenado.** Con `SIGTERM` (`docker stop`) o `SIGINT` (Ctrl+C) el servidor deja de
  aceptar conexiones, termina las peticiones en curso, cierra las conexiones que quedan sin
  peticiones, cierra MongoDB y sale con código 0. Si una petición no termina en 8 segundos corta
  su conexión y sale con código 1, antes de los 10 que espera `docker stop`. Un error que nadie
  capturó se registra como `fatal`, con su traza, y el proceso termina con código 1
  ([`src/utils/shutdown.js`](src/utils/shutdown.js)).

## Docker

### Construir la imagen

```bash
docker build -t shipnow-api .
```

La imagen no contiene ningún `.env`: la configuración llega al contenedor desde fuera.

### Ejecutar el contenedor

Dentro del contenedor, `127.0.0.1` es el contenedor mismo: la `MONGODB_URI` de `.env.example`
no llega a un MongoDB instalado en tu equipo. Hay dos caminos.

**Con MongoDB Atlas** (u otro servidor accesible por red): pon esa cadena en `MONGODB_URI` de tu `.env`.

```bash
docker run --rm --name shipnow-api -p 8080:8080 --env-file .env shipnow-api
```

**Con MongoDB en otro contenedor**, en la misma red:

```bash
docker network create shipnow-net
docker run -d --name shipnow-db --network shipnow-net mongo:8
docker run --rm --name shipnow-api --network shipnow-net -p 8080:8080 --env-file .env \
  -e MONGODB_URI=mongodb://shipnow-db:27017/shipnow shipnow-api
```

Al terminar, `docker rm -f shipnow-db` y `docker network rm shipnow-net` eliminan la base y la red.

### Variables y puerto del contenedor

- **Variables.** `--env-file` entrega al contenedor las variables de un archivo externo y `-e`
  define o reemplaza una. El archivo no admite comillas ni comentarios al final de una línea
  (`.env.example` ya cumple). Las cuatro obligatorias deben llegar por alguna de las dos vías;
  la imagen solo trae por defecto `NODE_ENV=production` y `PORT=8080`.
- **Entorno.** Con el `.env` de desarrollo el contenedor corre en `development`. Para probarlo
  como en producción agrega `-e NODE_ENV=production`.
- **Puerto.** La API escucha en el **8080** dentro del contenedor (`PORT`). `-p 8080:8080` lo
  publica en el mismo puerto de tu equipo; con `-p 3000:8080` quedaría en `http://localhost:3000`.
  Si cambias `PORT`, el número de la derecha de `-p` debe ser el mismo.

### Probar el contenedor

Con el contenedor en marcha, desde otra terminal:

```bash
curl http://localhost:8080/health                    # estado, entorno, uptime y timestamp
curl "http://localhost:8080/api/users?limit=5"       # un endpoint principal, paginado
docker inspect --format '{{.State.Health.Status}}' shipnow-api   # healthy (starting los primeros 30 s)
docker stop shipnow-api                              # cierre ordenado: termina en menos de un segundo
```

Swagger UI queda en <http://localhost:8080/api/docs>, y *Try it out* llama a la misma dirección
con que se abrió la página, cualquiera sea el puerto publicado. Si el contenedor no logra conectarse a
MongoDB, lo dice en un registro `fatal` y termina con código 1 a los pocos segundos.

### Qué hace el Dockerfile

[`Dockerfile`](Dockerfile), paso a paso:

| Paso | Instrucción | Para qué |
|---|---|---|
| Imagen base | `FROM node:22-alpine` | Node 22 sobre una imagen pequeña |
| Dependencias | Etapa aparte: `COPY package.json pnpm-lock.yaml pnpm-workspace.yaml` y `pnpm install --frozen-lockfile --prod` | Versiones exactas del lockfile, sin dependencias de desarrollo; la capa se reutiliza mientras no cambien esos archivos, y pnpm no queda en la imagen final |
| Código | `COPY . .` | Copia el proyecto, menos lo que excluye `.dockerignore` |
| Usuario | `USER node` | La aplicación no corre como root y solo puede escribir en `logs/` y `uploads/` |
| Puerto | `EXPOSE 8080` | Puerto en que escucha la API |
| Estado | `HEALTHCHECK` con `wget` a `/health` | Docker marca el contenedor como `healthy` o `unhealthy` |
| Arranque | `CMD ["node", "src/server.js"]` | Lo mismo que `npm start`, sin npm de por medio: `docker stop` entrega la señal directamente a la aplicación |

La imagen pesa unos 220 MB (170 son la base). Con Podman, `podman build --format docker` conserva el `HEALTHCHECK`.

### Logs y archivos subidos en el contenedor

- **Logs.** La aplicación escribe sus registros en la salida del contenedor: se leen con
  `docker logs shipnow-api`, con las horas en UTC (`-e TZ=America/Santiago` las cambia). Los niveles `error` y `fatal` quedan además en
  `/app/logs`.
- **Archivos subidos.** Se guardan en `/app/uploads`, dentro del contenedor, y **se pierden al
  eliminarlo**. Para conservarlos (y los archivos de errores), monta volúmenes:

  ```bash
  docker run --rm --name shipnow-api -p 8080:8080 --env-file .env \
    -v shipnow_uploads:/app/uploads -v shipnow_logs:/app/logs shipnow-api
  ```

- Ni los registros ni los archivos subidos forman parte de la imagen: las dos carpetas se crean
  vacías al construirla, y la aplicación crea las subcarpetas de `uploads/` al iniciar.

## Archivos que no se suben

| Archivo o carpeta | A GitHub | A la imagen | Por qué |
|---|---|---|---|
| `node_modules/` | No | No se copia: se instala dentro | Se regenera con el lockfile, para el sistema donde corre |
| `.env` y sus variantes (`.env.test`, `.env.production`...), `*.pem`, `*.key` | No | No | Credenciales y configuración de cada equipo |
| `.env.example`, `.env.test.example` | Sí | No | Plantillas sin valores reales; el contenedor recibe sus variables desde fuera |
| `.git/` | — | No | El historial no se necesita para ejecutar |
| `logs/` y `*.log` | Solo `logs/.gitkeep` | No | Registros que genera cada ejecución |
| `uploads/` | Solo las carpetas, con `.gitkeep` | No | Documentos personales que suben los usuarios |
| `coverage/` | No | No | Informe que genera `pnpm coverage` |
| `tests/`, `.mocharc.json` | Sí | No | En producción no se instalan las dependencias de desarrollo |
| Temporales y archivos del editor (`tmp/`, `*.tmp`, `.vscode/`, `.DS_Store`) | No | No | No son parte del proyecto |
| `README.md`, `Dockerfile`, `.dockerignore` | Sí | No | No se usan dentro del contenedor |

### Qué excluye .dockerignore

[`.dockerignore`](.dockerignore) agrupa sus entradas con un comentario por grupo. Importa porque
el `Dockerfile` usa `COPY . .`: lo que no esté excluido termina en la imagen. Los patrones de
archivos sensibles o generados (`.env*`, llaves, `logs`, `uploads`, `coverage`, temporales) valen
en cualquier carpeta, no solo en la raíz. Para comprobar qué quedó dentro:

```bash
docker run --rm shipnow-api ls -A /app
# logs  node_modules  package.json  pnpm-lock.yaml  pnpm-workspace.yaml  src  uploads
```

`logs` y `uploads` aparecen vacías, y `node_modules` trae solo las dependencias de producción.
[`tests/unit/docker.test.js`](tests/unit/docker.test.js) falla si alguna de esas exclusiones
desaparece, si `.dockerignore` deja fuera algo que la aplicación necesita o si el `Dockerfile`
copia un `.env` o declara un secreto.

### Qué excluye .gitignore

[`.gitignore`](.gitignore) deja fuera del repositorio lo que la tabla marca con "No": de los
archivos de entorno solo se versionan las plantillas `.env.example` y `.env.test.example`, y las
carpetas `logs/` y `uploads/{documents,licenses,proofs,tmp}` se conservan vacías con un `.gitkeep`.
El mismo test vigila estas entradas.

## Testing

La suite usa **Mocha**, **Chai** y **Supertest** y corre sin configuración: no necesita MongoDB
instalado, archivo `.env`, Docker ni el servidor levantado (la primera instalación descarga el
MongoDB en memoria que usan los tests).

```bash
pnpm install   # o: npm install
pnpm test      # o: npm test
```

Termina con `458 passing` y recorre el 99 % de las líneas de `src/` (`pnpm coverage`).
[`tests/setup.js`](tests/setup.js) fija el entorno (`NODE_ENV=test`, `PORT`, `MONGODB_URI`,
`JWT_SECRET`, `LOG_LEVEL`, `CLIENT_URL` y `UPLOADS_DIR`) antes de que se cargue la configuración,
así que el `.env` de desarrollo no influye. La base es un MongoDB en memoria
(`mongodb-memory-server`) o uno propio con `MONGODB_URI_TEST` ([`.env.test.example`](.env.test.example)).

Lo nuevo de esta entrega:

| Archivo | Qué prueba |
|---|---|
| [`tests/pagination.test.js`](tests/pagination.test.js) | Los cuatro listados: página por defecto, `page` y `limit`, recorrido completo sin repetidos, página fuera de rango, valores inválidos, paginación con filtros y uso de los índices |
| [`tests/health.test.js`](tests/health.test.js) | Estructura del health check, que no exponga datos sensibles y el `503` sin base de datos |
| [`tests/shutdown.test.js`](tests/shutdown.test.js) | Con el servidor real: `SIGTERM` y `SIGINT`, una petición en curso y una conexión ociosa durante el cierre, una señal durante el arranque y un error no controlado |
| [`tests/logger.test.js`](tests/logger.test.js), [`tests/mocks.test.js`](tests/mocks.test.js), [`tests/docs.test.js`](tests/docs.test.js) | Con el servidor real en producción: `/loggerTest` y los mocks responden 404, la documentación no los muestra y los errores no llevan `details` |
| [`tests/app.test.js`](tests/app.test.js) | Cabeceras de seguridad y CORS |
| [`tests/unit/`](tests/unit) | Configuración (`config`), paginación, cierre ordenado y archivos de Docker (`docker`) |

El entorno de pruebas se detalla en el [README de la pre-entrega 6](https://github.com/mcornejov/coderhouse-backend3-preentrega6#testing).

## Documentación con Swagger

Con el servidor levantado (en local o en el contenedor), <http://localhost:8080/api/docs> muestra
Swagger UI, con *Try it out* para ejecutar cada endpoint, y <http://localhost:8080/api/docs.json>
entrega la especificación OpenAPI 3. Documenta los 30 endpoints (21 en producción, sin Mocks ni
Logger) en los tags **Users**, **Orders**, **Deliveries**, **Products**, **Mocks**, **Logger** y
**General**. En esta entrega se sumaron el health check y los parámetros `page` y `limit`, con el
schema `Pagination` y el error `INVALID_PAGINATION`. Un test compara la documentación con las
rutas reales y provoca cada error documentado. El detalle está en el
[README de la pre-entrega 5](https://github.com/mcornejov/coderhouse-backend3-preentrega5#documentación-con-swagger).

## Entregas anteriores

- **Carga de archivos** (Multer, `POST /api/users/:uid/documents` y `POST /api/orders/:oid/proof`):
  [README de la pre-entrega 7](https://github.com/mcornejov/coderhouse-backend3-preentrega7#carga-de-archivos).
- **Logging** (Winston; `error` y `fatal` también en `logs/error-AAAA-MM-DD.log`):
  [README de la pre-entrega 4](https://github.com/mcornejov/coderhouse-backend3-preentrega4#logging).
- **Manejo de errores:** toda falla responde `{ "status": "error", "error": "CODIGO", "message": "..." }`,
  con los códigos de [`src/errors/dictionary.js`](src/errors/dictionary.js); solo el middleware global arma la respuesta.
- **Arquitectura por capas:** `Router → Controller → Service → Repository → Model`, vigilada por
  [`tests/unit/architecture.test.js`](tests/unit/architecture.test.js), que lee el código fuente.
