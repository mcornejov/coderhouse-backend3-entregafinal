# ShipNow API · Entrega final

**ShipNow** es la API REST de una plataforma de logística: registra clientes y repartidores, recibe
**envíos**, les asigna un repartidor, sigue su recorrido hasta la entrega y guarda el comprobante.
Está desarrollada desde cero con Node.js, Express y MongoDB para el curso Programación Backend III
de Coderhouse, y esta entrega reúne todo lo trabajado en el curso en un solo repositorio que se
puede ejecutar, probar y entender sin más contexto.

> **Envíos, pedidos y entregas.** En el código y en las rutas, un envío es un **pedido**
> (`Order`, `/api/orders`): ahí se crea, se consulta, se modifica, se elimina y se le hace
> seguimiento (*tracking*). La **entrega** (`Delivery`, `/api/deliveries`) es la asignación de
> ese envío a un repartidor.

## Contenido

- [Qué evalúa esta entrega](#qué-evalúa-esta-entrega)
- [Tecnologías](#tecnologías)
- [Puesta en marcha](#puesta-en-marcha)
  - [Con Docker Compose](#con-docker-compose)
  - [Instalación y ejecución local](#instalación-y-ejecución-local)
  - [Variables de entorno](#variables-de-entorno)
- [Arquitectura por capas](#arquitectura-por-capas)
  - [Estructura del proyecto](#estructura-del-proyecto)
  - [Por qué Service y Repository están separados](#por-qué-service-y-repository-están-separados)
  - [Flujo de negocio de un envío](#flujo-de-negocio-de-un-envío)
- [Endpoints principales](#endpoints-principales)
- [Manejo de errores y validaciones](#manejo-de-errores-y-validaciones)
- [Documentación con Swagger](#documentación-con-swagger)
- [Logging](#logging)
- [Testing](#testing)
- [Carga de archivos](#carga-de-archivos)
- [Mocks](#mocks)
- [Performance y producción](#performance-y-producción)
- [Docker](#docker)
  - [Qué levanta docker-compose.yml](#qué-levanta-docker-composeyml)
  - [Solo la imagen](#solo-la-imagen)
  - [Qué hace el Dockerfile](#qué-hace-el-dockerfile)
  - [Logs y uploads en el contenedor](#logs-y-uploads-en-el-contenedor)
- [Archivos que no se suben](#archivos-que-no-se-suben)
- [Decisiones y límites conocidos](#decisiones-y-límites-conocidos)

## Qué evalúa esta entrega

| Criterio de la rúbrica | Cómo está resuelto | Sección |
|---|---|---|
| Arquitectura por capas e integración del flujo de negocio | `Router → Controller → Service → Repository → Model` en todas las rutas de negocio (usuarios, envíos, entregas, productos y mocks); un test lee el código y falla si una capa se salta a otra | [Arquitectura por capas](#arquitectura-por-capas) |
| Manejo de errores, validaciones y consistencia de respuestas | Un middleware global, `AppError` y un diccionario de 36 códigos; toda respuesta de error tiene la misma forma | [Manejo de errores y validaciones](#manejo-de-errores-y-validaciones) |
| Documentación, observabilidad y logging | Swagger en `/api/docs` con schemas reutilizables; Winston con `combined.log`, `error.log` y consola solo en desarrollo | [Swagger](#documentación-con-swagger) · [Logging](#logging) |
| Testing funcional y confiabilidad | Mocha, Chai y Supertest: 544 tests con `npm test`, sobre una base de pruebas independiente, incluido el flujo completo de un envío | [Testing](#testing) |
| Archivos, Docker y presentación del repositorio | Multer con validación de tipo y tamaño; `Dockerfile` multi-stage, `.dockerignore` y `docker-compose.yml` con API y MongoDB | [Carga de archivos](#carga-de-archivos) · [Docker](#docker) · [Archivos que no se suben](#archivos-que-no-se-suben) |

## Tecnologías

| Para qué | Con qué |
|---|---|
| Servidor | Node.js (20.19 o superior, módulos ES) y Express 5 |
| Base de datos | MongoDB con Mongoose 9 |
| Configuración | dotenv, con validación propia al iniciar |
| Logging | Winston y winston-daily-rotate-file |
| Documentación | swagger-jsdoc y swagger-ui-express (OpenAPI 3) |
| Archivos | Multer 2 |
| Seguridad | bcrypt (contraseñas), helmet (cabeceras) y cors |
| Datos de prueba | @faker-js/faker |
| Tests | Mocha, Chai y Supertest; mongodb-memory-server como base de pruebas; c8 para la cobertura |
| Contenedores | Docker y Docker Compose |

El proyecto se trabaja con pnpm (el lockfile es `pnpm-lock.yaml`), pero todos los comandos
funcionan igual con npm: `npm install`, `npm start`, `npm test`.

## Puesta en marcha

### Con Docker Compose

Es el camino más corto: no necesita Node.js ni MongoDB instalados.

```bash
git clone https://github.com/mcornejov/coderhouse-backend3-entregafinal.git
cd coderhouse-backend3-entregafinal

cp .env.example .env         # Compose toma JWT_SECRET de este archivo
docker compose up --build    # con Compose v1: docker-compose up --build
```

Levanta MongoDB y, cuando la base está lista, la API en <http://localhost:8080>
(documentación en <http://localhost:8080/api/docs>). El contenedor corre en producción, donde la
API no escribe en la consola (su registro va a `logs/`): la terminal muestra solo los mensajes de
MongoDB. Para comprobar que la API está arriba, desde otra terminal:

```bash
curl http://localhost:8080/health
```

El detalle está en [Docker](#docker).

### Instalación y ejecución local

Requisitos: Node.js 20.19 o superior y una base MongoDB (local o Atlas). Si no tienes MongoDB
instalado, puedes levantar uno con `docker run -d --name shipnow-mongo -p 27017:27017 mongo:8`.

```bash
npm install            # o: pnpm install
cp .env.example .env   # y ajusta los valores si hace falta
npm start              # o: pnpm start
```

El servidor queda en `http://localhost:8080` (o el puerto definido en `PORT`). `npm run dev` lo
reinicia al guardar cambios. Con el `.env` del ejemplo corre en `development`: muestra su registro
en la consola y tiene disponibles los [mocks](#mocks) para cargar datos de prueba.

### Variables de entorno

[`.env.example`](.env.example) las trae todas, con valores de uso local y sin credenciales.
[`src/config/env.config.js`](src/config/env.config.js) es el único archivo que lee `process.env`.

| Variable | | Descripción | Ejemplo |
|---|---|---|---|
| `PORT` | Obligatoria | Puerto del servidor HTTP (entero entre 1 y 65535) | `8080` |
| `MONGODB_URI` | Obligatoria | Cadena de conexión a MongoDB (`mongodb://` o `mongodb+srv://`) | `mongodb://127.0.0.1:27017/shipnow` |
| `NODE_ENV` | Obligatoria | `development`, `test` o `production` | `development` |
| `JWT_SECRET` | Obligatoria | Secreto para firmar tokens. La API no tiene autenticación todavía: la variable se valida desde ya para que ningún despliegue parta sin ella | un texto largo y aleatorio |
| `LOG_LEVEL` | Opcional | Nivel mínimo del registro: `debug`, `http`, `info`, `warning`, `error` o `fatal` | por defecto, `debug` en desarrollo e `info` en producción |
| `CLIENT_URL` | Opcional | Origen (o varios, separados por comas) que puede llamar a la API desde un navegador (CORS) | por defecto, `http://localhost:5173` |
| `UPLOADS_DIR` | Opcional | Carpeta donde se guardan los archivos subidos | por defecto, `uploads` |

Las obligatorias no tienen valor por defecto. Si falta una o tiene un valor inválido, la
aplicación informa todos los problemas juntos, no abre el puerto y termina con código 1. Esta es
la salida de `npm start` sin archivo `.env`:

```text
Configuración de entorno inválida. La aplicación no puede iniciar:
  - Falta PORT: puerto donde escucha el servidor (por ejemplo, 8080).
  - Falta MONGODB_URI: cadena de conexión a MongoDB.
  - Falta NODE_ENV: entorno de ejecución (development, test, production).
  - Falta JWT_SECRET: secreto para firmar tokens (un texto largo y aleatorio).
Revisa el archivo .env (puedes partir de .env.example) o las variables que recibe el contenedor.
```

Tampoco arranca si no logra conectarse a MongoDB o no puede preparar la carpeta de cargas.

## Arquitectura por capas

Cada petición de negocio recorre las mismas capas, y cada capa conoce solo a la siguiente (la
bienvenida, el health check y la prueba del logger no consultan colecciones):

```text
Router  →  Controller  →  Service  →  Repository  →  Model  →  MongoDB
rutas      HTTP           negocio     acceso a datos   forma del documento
```

| Capa | Qué hace | Qué no hace |
|---|---|---|
| Router | Asocia cada ruta con un método del controller (y, en las cargas, con el middleware de Multer) | No tiene lógica ni toca la base |
| Controller | Toma los datos de la petición, llama al service y arma la respuesta exitosa | No valida reglas de negocio, no arma respuestas de error y no tiene `try/catch`: Express 5 lleva los errores al middleware |
| Service | Valida los datos, aplica las reglas del negocio y coordina repositories | No conoce Express ni Mongoose: comunica los problemas lanzando un `AppError` |
| Repository | Es el único lugar que consulta MongoDB: filtros, proyecciones, orden, paginación y operaciones atómicas | No decide reglas de negocio |
| Model | Define la forma del documento y sus índices | No calcula totales ni decide estados |

[`tests/unit/architecture.test.js`](tests/unit/architecture.test.js) lee el código fuente y falla
si un router importa un service o un repository, si un controller importa un repository o un
modelo, si Mongoose aparece fuera de `models/` y de la conexión, si `process.env`
se lee fuera de la configuración, si alguien fuera del middleware arma una respuesta de error, o
si un rol o un estado está escrito como texto en vez de venir de
[`src/constants/index.js`](src/constants/index.js).

### Estructura del proyecto

```text
src/
├── app.js            la aplicación Express: middlewares, rutas, Swagger y manejo de errores
├── server.js         punto de entrada: valida la configuración, conecta MongoDB y abre el puerto
├── config/           variables de entorno, conexión a MongoDB y configuración del logger
├── constants/        roles, estados, límites y demás valores fijos, congelados
├── routes/           users, orders, deliveries, products, mocks, logger y health
├── controllers/      uno por router
├── services/         reglas de negocio (más documents: el manejo de los archivos subidos)
├── repositories/     acceso a datos de users, orders, deliveries y products
├── models/           esquemas de Mongoose
├── middlewares/      registro de peticiones, carga de archivos, ruta inexistente y errores
├── errors/           AppError y el diccionario de errores
├── mocks/            generadores de datos de prueba
├── docs/             configuración de Swagger y un YAML por módulo
└── utils/            logger, respuestas, paginación, validadores, archivos y cierre ordenado
tests/                tests funcionales por recurso, tests/unit/ y utilidades en tests/helpers/
```

### Por qué Service y Repository están separados

| Pregunta | La responde | Ejemplo en un envío |
|---|---|---|
| ¿Se puede hacer esto? | Service | Un pedido solo se modifica mientras no tiene repartidor; el total se calcula a partir de los items, nunca se recibe del cliente |
| ¿Cómo se guarda o se busca? | Repository | "Modifícalo solo si sigue en `created`" es una sola operación de MongoDB (`findOneAndUpdate` con el estado en la condición) |

Separados, las reglas se pueden probar sin base de datos (los tests de
`tests/unit/*.service.test.js` lo hacen con repositories simulados para usuarios, productos, mocks
y archivos; las de envíos se prueban por la API) y las consultas se pueden cambiar sin tocar las
reglas. Los
repositories no son un pasamanos: aplican las proyecciones (la contraseña y los campos internos
nunca salen), el orden y la paginación, y ofrecen las operaciones condicionadas con que los
services resuelven las situaciones de concurrencia, como dos asignaciones simultáneas del mismo
repartidor.

### Flujo de negocio de un envío

```text
created ──► assigned ──► picked_up ──► in_transit ──► delivered
   │            │
   └────────────┴──► cancelled
```

1. **Crear.** `POST /api/orders` con un cliente (usuario con rol `user`), los items y la
   dirección. La API calcula el `total` y deja el pedido en `created`.
2. **Modificar.** `PUT /api/orders/:oid` cambia items, dirección o prioridad mientras el pedido
   sigue en `created`.
3. **Asignar.** `POST /api/deliveries` con el pedido y un repartidor (rol `driver`) disponible:
   crea la entrega, deja al repartidor ocupado y pasa el pedido a `assigned`.
4. **Avanzar.** `PATCH /api/orders/:oid/status` lo lleva por `picked_up`, `in_transit` y
   `delivered`, sin saltarse pasos. La entrega sigue al pedido y, al terminar, el repartidor
   vuelve a quedar disponible.
5. **Seguir.** `GET /api/orders/:oid/tracking` responde el estado actual, el historial de estados
   con la fecha de cada cambio, la entrega y su repartidor, y si ya hay comprobante.
6. **Comprobar.** `POST /api/orders/:oid/proof` sube el comprobante de entrega. Se acepta en
   cualquier estado salvo `cancelled` y no cambia el estado del pedido.
7. **Cancelar o eliminar.** Un pedido `created` o `assigned` se puede cancelar. Solo se elimina
   (`DELETE /api/orders/:oid`) un pedido `created` o `cancelled`: uno con repartidor, en camino o
   entregado se conserva.

Estas operaciones tocan más de un documento (pedido, entrega y repartidor) sin transacciones. Por
eso cada paso que depende del estado es una operación condicionada, y si un paso posterior falla
el anterior se deshace: una asignación cuyo pedido se canceló o eliminó en el camino libera al
repartidor, y un pedido cuya entrega no se pudo eliminar se restaura.

## Endpoints principales

La referencia completa, con cuerpos, respuestas y errores de cada uno, está en
[Swagger](#documentación-con-swagger). Los listados van paginados (`?page=&limit=`).

| Método y ruta | Qué hace |
|---|---|
| `GET /api/users` · `GET /api/users/:uid` | Lista usuarios (filtro `role`) o devuelve uno |
| `POST /api/users` · `PUT /api/users/:uid` · `DELETE /api/users/:uid` | Crea, modifica o elimina un usuario |
| `POST /api/users/:uid/documents` | Sube un documento del usuario |
| `GET /api/orders` · `GET /api/orders/:oid` | Lista envíos (filtro `status`) o devuelve uno |
| `POST /api/orders` · `PUT /api/orders/:oid` · `DELETE /api/orders/:oid` | Crea, modifica o elimina un envío |
| `PATCH /api/orders/:oid/status` | Cambia el estado de un envío |
| `GET /api/orders/:oid/tracking` | Seguimiento del envío |
| `POST /api/orders/:oid/proof` | Sube el comprobante de entrega |
| `GET /api/deliveries` · `GET /api/deliveries/:did` | Lista entregas (filtro `status`) o devuelve una |
| `POST /api/deliveries` | Asigna un repartidor a un envío |
| `GET`, `POST`, `PUT`, `DELETE` en `/api/products` | Catálogo de productos |
| `GET /api/mocks/...` · `POST /api/mocks/seed` · `POST /api/mocks/generateData` | Datos de prueba (no existen en producción) |
| `GET /loggerTest` | Prueba del logger (no existe en producción) |
| `GET /health` | Health check |
| `GET /api/docs` · `GET /api/docs.json` | Swagger UI y especificación OpenAPI |

Toda respuesta exitosa tiene la forma `{ "status": "success", "payload": ... }`; los listados
agregan `page`, `limit`, `total` y `totalPages`, y las que solo confirman algo llevan `message`
en lugar de `payload`.

## Manejo de errores y validaciones

Toda respuesta de error, venga de donde venga, tiene esta forma y el status HTTP que corresponde:

```json
{ "status": "error", "error": "ORDER_NOT_FOUND", "message": "No se encontró el pedido solicitado" }
```

- **Errores personalizados.** Los services lanzan `new AppError(ERRORS.CODIGO)`
  ([`src/errors/`](src/errors)). El [diccionario](src/errors/dictionary.js) es el único lugar
  donde se define cada error: código estable, status y mensaje. Tiene 36 códigos y un test exige
  que todos se usen.
- **Middleware global.** [`error.middleware.js`](src/middlewares/error.middleware.js) es el único
  que arma respuestas de error. Traduce también lo que no nace en un service: JSON mal formado,
  cuerpo demasiado grande, errores de Multer, fallas de MongoDB y cualquier excepción inesperada,
  que responde `500 INTERNAL_SERVER_ERROR` sin filtrar el mensaje técnico. Con
  `NODE_ENV=development` agrega `details` cuando hay un detalle que mostrar.
- **Validaciones.** Cada service valida lo que recibe antes de tocar la base, y el mensaje dice
  qué campo corregir y qué valores acepta.

Los casos del dominio que pide la consigna:

| Caso | Respuesta | Cómo provocarlo |
|---|---|---|
| Recurso no encontrado | `404 ORDER_NOT_FOUND` (también `USER_`, `DELIVERY_` y `PRODUCT_NOT_FOUND`) | `GET /api/orders/665f4d0a8f9a1b001234abcd` |
| Datos inválidos | `400 VALIDATION_ERROR`, `400 ORDER_ITEMS_REQUIRED`, `400 INVALID_ID` | `POST /api/orders` sin `deliveryAddress`, o con `items: []` |
| Estado inválido | `400 INVALID_ORDER_STATUS` (no existe) · `409 INVALID_STATUS_TRANSITION` (existe, pero no desde el estado actual) | `PATCH .../status` con `on_the_way`, o con `delivered` sobre un pedido `created` |
| Operación que el estado no permite | `409 ORDER_NOT_EDITABLE`, `ORDER_ALREADY_DELIVERED`, `ORDER_ALREADY_CANCELLED`, `DRIVER_NOT_AVAILABLE` | `PUT` o `DELETE` sobre un pedido con repartidor |
| Archivo requerido | `400 FILE_REQUIRED` | `POST .../proof` sin archivo |
| Tipo de archivo inválido | `415 INVALID_FILE_TYPE` (y `413 FILE_TOO_LARGE`) | Subir un `.txt`, o un archivo de más de 5 MB |
| Cantidad inválida de mocks | `400 INVALID_MOCK_AMOUNT` | `POST /api/mocks/generateData` con `{ "users": -1 }` |
| Ruta inexistente | `404 ROUTE_NOT_FOUND` | `GET /api/noexiste` |

## Documentación con Swagger

Con el servidor levantado (en local o con Docker), <http://localhost:8080/api/docs> muestra
Swagger UI, con *Try it out* para ejecutar cada endpoint, y
<http://localhost:8080/api/docs.json> entrega la especificación OpenAPI 3.

- **Organización.** La configuración está en [`src/docs/swagger.config.js`](src/docs/swagger.config.js),
  separada de las rutas, y los endpoints, en un YAML por módulo dentro de [`src/docs/`](src/docs).
- **Tags.** `Users`, `Orders` (los envíos: alta, consulta, modificación, eliminación, estados,
  tracking y comprobante), `Deliveries`, `Products`, `Mocks`, `Logger` y `General` (bienvenida y
  health check). Son 33 endpoints; con `NODE_ENV=production`, 24, sin Mocks ni Logger.
- **Schemas reutilizables** ([`schemas.yaml`](src/docs/schemas.yaml)): el envío es `Order` (con
  `OrderInput`, `OrderUpdate`, `OrderItem` y `OrderTracking`), el usuario es `User`, el error es
  `ErrorResponse` y la respuesta exitosa, `SuccessResponse`; además `Delivery`, `Document`,
  `Pagination` y los formularios de carga (`multipart/form-data`).
- **Errores.** Cada endpoint documenta sus respuestas de error con el código real y un ejemplo.
- **Coincide con la API.** [`tests/docs.test.js`](tests/docs.test.js) compara las rutas
  documentadas con las de los routers, valida las respuestas reales contra sus schemas, envía
  los cuerpos de ejemplo (cambiando solo los identificadores) y provoca cada error documentado,
  salvo los dos 500 genéricos.

## Logging

Un solo logger ([`src/config/logger.config.js`](src/config/logger.config.js), con Winston), que
todo el proyecto importa desde [`src/utils/logger.js`](src/utils/logger.js). No hay `console.log`
en `src/`. Los niveles, del más grave al más detallado, son `fatal`, `error`, `warning`, `info`,
`http` y `debug`.

| Entorno | Nivel mínimo | Consola | `logs/combined.log` | `logs/error.log` |
|---|---|---|---|---|
| `development` | `debug` | Sí | Toda la actividad | Solo `error` y `fatal` |
| `production` | `info` | **No** | Toda la actividad desde `info` | Solo `error` y `fatal` |
| `test` | — | No | No | No |

- **Consola solo en desarrollo.** En producción la actividad queda en los archivos. Hay una
  única excepción, que no pasa por el logger: si el proceso no puede iniciar o lo detiene un
  error no controlado, `server.js` escribe el motivo también en stderr, para que la terminal o
  `docker logs` muestren por qué terminó. `LOG_LEVEL` cambia cuánto se registra, no dónde.
- **Archivos.** Cada uno rota por día (`combined-2026-12-08.log`), se conserva 14 días y no
  supera los 10 MB; `combined.log` y `error.log` son enlaces al archivo del día (en Windows el
  enlace puede no crearse: se consulta el archivo con fecha). La carpeta es `logs/`, relativa al
  directorio desde el que se inicia la aplicación, y su contenido no se sube al repositorio. Si
  un archivo deja de estar disponible, la aplicación lo avisa y sigue registrando en las demás
  salidas (en la consola, si hace falta).
- **Qué se registra.** El arranque y el cierre, la conexión a MongoDB, los eventos del negocio
  (pedido creado, modificado, eliminado, cambio de estado, entrega asignada, archivo subido,
  carga de mocks) como `info`, los errores 4xx como `warning` y los 5xx como `error`, con su
  traza. Lo que impide funcionar a la aplicación es `fatal`. Cada petición (método, ruta, status
  y duración) es de nivel `http`: se ve en desarrollo o con `LOG_LEVEL=http`. Nunca se registran
  contraseñas, secretos ni cuerpos de peticiones.

Así se ve `logs/combined.log` en producción:

```text
2026-12-08 07:58:45 [info]    Pedido creado: 6b17e2e5ea76f9fbea361e1f (cliente 6b17e2e5ea76f9fbea361e1d, total 3000)
2026-12-08 07:58:45 [info]    Pedido 6b17e2e5ea76f9fbea361e1f modificado: deliveryAddress, priority
2026-12-08 07:58:45 [info]    Entrega 6b17e2e5ea76f9fbea361e20 asignada: pedido 6b17e2e5ea76f9fbea361e1f, repartidor 6b17e2e5ea76f9fbea361e1e
2026-12-08 07:58:45 [warning] 409 ORDER_NOT_EDITABLE en DELETE /api/orders/6b17e2e5ea76f9fbea361e1f: El pedido ya tiene un repartidor asignado: no se puede modificar ni eliminar
2026-12-08 07:58:45 [info]    Pedido 6b17e2e5ea76f9fbea361e1f: estado assigned → picked_up
2026-12-08 07:58:45 [info]    Comprobante asociado al pedido 6b17e2e5ea76f9fbea361e1f: archivo 1796727525794-5a692d44f3ce84e2.pdf (15 bytes)
```

En desarrollo, `GET /loggerTest` emite un mensaje por cada nivel para comprobar la configuración.

## Testing

```bash
npm install
npm test          # o: pnpm test
```

La suite usa **Mocha**, **Chai** y **Supertest**, termina con `544 passing` y recorre el 99 % de
las líneas de `src/` (`npm run coverage`). No necesita MongoDB instalado, archivo `.env`, Docker
ni el servidor levantado, y se puede ejecutar varias veces seguidas: cada grupo de tests limpia
sus datos. En Windows, los tests de señales del sistema y de enlaces simbólicos se omiten y
aparecen como `pending`.

- **Base de pruebas independiente.** [`tests/setup.js`](tests/setup.js) fija el entorno
  (`NODE_ENV=test` y sus propias variables) antes de que se cargue la configuración, así que el
  `.env` de desarrollo no influye. Por defecto la base es un MongoDB en memoria
  (`mongodb-memory-server`, que se descarga en la primera instalación) y se descarta al terminar.
  Para usar un servidor propio se define `MONGODB_URI_TEST` ([`.env.test.example`](.env.test.example));
  la suite se niega a correr si el nombre de esa base no es de pruebas.
- **Archivos.** Los tests de carga escriben en una carpeta temporal, nunca en `uploads/`.

| Archivo | Qué cubre |
|---|---|
| [`tests/shipments.test.js`](tests/shipments.test.js) | **Flujo principal de un envío**, de punta a punta: creación, modificación, asignación, estados, tracking, entrega, comprobante y eliminación |
| [`tests/orders.test.js`](tests/orders.test.js), [`deliveries`](tests/deliveries.test.js), [`users`](tests/users.test.js), [`products`](tests/products.test.js) | Casos exitosos y de error de cada endpoint, validando status **y** cuerpo, más las situaciones de concurrencia |
| [`tests/uploads.test.js`](tests/uploads.test.js) | Carga de documentos y comprobantes con `.attach()`: tipos, tamaños, campos y fallas al guardar |
| [`tests/mocks.test.js`](tests/mocks.test.js) | Vistas previas, cargas, relaciones entre los datos y cantidades inválidas |
| [`tests/health.test.js`](tests/health.test.js), [`pagination`](tests/pagination.test.js), [`app`](tests/app.test.js) | Health check, paginación de los listados, rutas inexistentes, cabeceras y CORS |
| [`tests/docs.test.js`](tests/docs.test.js) | Swagger: disponible, válido y coincidente con la API real |
| [`tests/logger.test.js`](tests/logger.test.js), [`shutdown`](tests/shutdown.test.js) | Con el servidor real en otro proceso: qué se registra y dónde en cada entorno, y el cierre ordenado |
| [`tests/unit/`](tests/unit) | Sin HTTP: arquitectura, configuración, errores, logger, services con repositories simulados, generadores de mocks y archivos de Docker |

`npm run test:api` ejecuta solo los funcionales y `npm run test:unit`, solo los de `tests/unit/`.

## Carga de archivos

| Endpoint | Campo del archivo | Otros campos | Queda en |
|---|---|---|---|
| `POST /api/users/:uid/documents` | `document` | `type`: `user_document` o `driver_license` | `uploads/documents` o `uploads/licenses`, y en `documents` del usuario |
| `POST /api/orders/:oid/proof` | `proof` | ninguno obligatorio | `uploads/proofs`, y en `proof` del pedido |

```bash
curl -X POST http://localhost:8080/api/orders/<oid>/proof -F "proof=@comprobante.pdf"
```

- **Configuración central** en [`src/middlewares/upload.middleware.js`](src/middlewares/upload.middleware.js),
  el único archivo que usa Multer: almacenamiento en disco, nombre generado por el servidor (el
  nombre original nunca se usa como ruta), un archivo por petición, solo PDF, JPEG, PNG o WebP, y
  hasta 5 MB.
- **En la base se guardan solo los metadatos**: `originalName`, `fileName`, `path`, `mimeType`,
  `size`, `type` y `uploadedAt`. Un usuario admite hasta 10 documentos; un pedido tiene un solo
  comprobante, y una carga nueva reemplaza a la anterior y borra su archivo.
- **Sin archivos huérfanos.** El archivo se recibe en `uploads/tmp` y pasa a su carpeta solo si
  la petición es válida; si la validación o la escritura en la base fallan, se borra. Al eliminar
  un usuario o un pedido se borran también sus archivos.
- **Errores:** `FILE_REQUIRED`, `UNEXPECTED_FILE_FIELD`, `INVALID_DOCUMENT_TYPE`,
  `INVALID_FILE_TYPE`, `FILE_TOO_LARGE`, `DOCUMENT_LIMIT_REACHED` y `UPLOAD_ERROR`.
- **La carpeta `uploads/` del repositorio está saneada**: solo contiene sus subcarpetas con un
  `.gitkeep`. Su contenido está en `.gitignore` y `.dockerignore`.

El tipo de archivo es el que declara el cliente (no se inspecciona el contenido), y los archivos
no se sirven por HTTP: la API devuelve solo sus metadatos.

## Mocks

Disponibles fuera de producción, en `/api/mocks`. Los generadores ([`src/mocks/`](src/mocks))
usan faker y las constantes del proyecto, y producen datos con la misma forma que los modelos.

| Endpoint | Qué hace |
|---|---|
| `GET /api/mocks/users`, `/drivers`, `/orders`, `/deliveries` (`?qty=`, 50 por defecto) | Vista previa: genera datos y **no** los guarda |
| `GET /api/mocks/mockingusers`, `/mockingorders` | Los mismos, con los nombres que usa el curso |
| `POST /api/mocks/seed?qty=10` | Inserta usuarios (30 % repartidores) |
| `POST /api/mocks/generateData` con `{ "users": 10, "orders": 6, "deliveries": 5 }` | Inserta usuarios, pedidos y entregas relacionados |

En una carga, cada pedido pertenece a un cliente que existe, cada entrega a un pedido de la misma
carga y, mientras haya repartidores disponibles, la entrega queda asignada. Una cantidad negativa,
no entera o mayor que 100 responde `400 INVALID_MOCK_AMOUNT`.

## Performance y producción

| Tema | Cómo está resuelto |
|---|---|
| Respuestas acotadas | Ningún listado devuelve la colección completa: `page` (desde 1) y `limit` (10 por defecto, 100 como máximo). Un valor inválido responde `400 INVALID_PAGINATION` |
| Consultas | Índices que entregan cada página ya ordenada (un test revisa el plan de cada consulta), proyecciones y lecturas con `lean()` |
| Límites de entrada | Cuerpo JSON de hasta 100 KB, archivos de hasta 5 MB, pedidos de hasta 50 items, cargas de mocks de hasta 100 elementos |
| Configuración | Centralizada y validada al iniciar ([Variables de entorno](#variables-de-entorno)) |
| Health check | `GET /health` informa entorno, uptime, timestamp y estado de la base; sin conexión con MongoDB responde `503 SERVICE_UNAVAILABLE`. No expone variables, cadenas de conexión ni versiones |
| Endpoints internos | Con `NODE_ENV=production`, `/api/mocks/*` y `/loggerTest` no se montan (responden `404 ROUTE_NOT_FOUND`) y Swagger no los muestra. `/api/docs` y `/health` siguen disponibles |
| Seguridad | `helmet` agrega las cabeceras de seguridad y `cors` solo acepta los orígenes de `CLIENT_URL`; las contraseñas se guardan con bcrypt y nunca se devuelven |
| Cierre ordenado | Con `SIGTERM` (`docker stop`) o `SIGINT` (Ctrl+C) el servidor deja de aceptar conexiones, termina las peticiones en curso, cierra MongoDB y sale con código 0 |

```json
{ "status": "success", "payload": { "environment": "production", "uptime": 1, "timestamp": "2026-12-08T10:51:50.318Z", "database": "connected" } }
```

## Docker

### Qué levanta docker-compose.yml

[`docker-compose.yml`](docker-compose.yml) se usa como muestra la
[puesta en marcha](#con-docker-compose) (`docker compose up --build`) y define dos servicios:

| Servicio | Qué es | Detalle |
|---|---|---|
| `mongo` | MongoDB 8 | No publica puertos: solo la API lo alcanza, por la red interna. Tiene un `healthcheck` (un `ping` con `mongosh`) y guarda sus datos en volúmenes (`mongo-data`, `mongo-config`) |
| `api` | La imagen de este repositorio | `depends_on` con `condition: service_healthy`: **no inicia hasta que MongoDB esté listo**. Publica el puerto 8080, tiene su propio `healthcheck` (`GET /health`) y guarda registros y archivos en los volúmenes `api-logs` y `api-uploads` |

La espera importa porque la API valida la conexión al arrancar: sin base de datos termina con
código 1 en vez de quedar a medio funcionar.

**Variables.** Compose le entrega a la API `NODE_ENV=production`, `PORT=8080` y
`MONGODB_URI=mongodb://mongo:27017/shipnow` (dentro de la red, `mongo` es la dirección del
servicio). `JWT_SECRET` no está escrita en el archivo: Compose la lee de tu `.env` o del entorno,
y sin ella se niega a levantar los servicios. Del mismo `.env` toma, si están definidas,
`LOG_LEVEL`, `CLIENT_URL` y `PORT`, que aquí es el puerto de tu equipo donde queda publicada la
API.

**Probar.** Con los servicios arriba, desde otra terminal:

```bash
docker compose ps                                     # los dos servicios, con su estado de salud
curl http://localhost:8080/health                     # estado, entorno, uptime y timestamp
docker compose exec api tail -f logs/combined.log     # el registro de la API
docker compose down                                   # detiene todo; con -v borra además los datos
```

El contenedor corre en producción: no tiene mocks ni `/loggerTest`, así que los datos se crean con
los endpoints reales (por ejemplo, desde Swagger en <http://localhost:8080/api/docs>). Para cargar
datos de prueba con los mocks, usa la [ejecución local](#instalación-y-ejecución-local).

### Solo la imagen

Para ejecutar la API contra una base que ya existe (Atlas u otro servidor):

```bash
docker build -t shipnow-api .
docker run --rm --name shipnow-api -p 8080:8080 --env-file .env \
  -e NODE_ENV=production -e PORT=8080 \
  -e MONGODB_URI="mongodb+srv://<usuario>:<clave>@<cluster>.mongodb.net/shipnow" \
  shipnow-api
```

`--env-file` entrega las variables de un archivo externo y `-e` define o reemplaza una. Las
cuatro obligatorias deben llegar por alguna de las dos vías: la imagen no contiene ningún `.env`
y solo trae por defecto `NODE_ENV=production` y `PORT=8080`. Dentro del contenedor, `127.0.0.1`
es el contenedor mismo: la `MONGODB_URI` local del ejemplo no llega a un MongoDB de tu equipo.

### Qué hace el Dockerfile

[`Dockerfile`](Dockerfile) construye la imagen en dos etapas (*multi-stage*) sobre `node:22-alpine`:

1. **`dependencies`** copia `package.json` y el lockfile e instala con
   `pnpm install --frozen-lockfile --prod`: las versiones exactas, sin dependencias de
   desarrollo. La capa se reutiliza mientras esos archivos no cambien.
2. **`runtime`** toma `node_modules` de la primera etapa (`COPY --from=dependencies`) y copia el
   código. La imagen final no lleva pnpm, su caché ni los tests.

La aplicación corre con `USER node` (no como root) y solo puede escribir en `logs/` y `uploads/`;
`HEALTHCHECK` consulta `/health`, y `CMD ["node", "src/server.js"]` hace que `docker stop` entregue
la señal directamente a la aplicación, que cierra en menos de un segundo. La imagen pesa unos
220 MB, de los que 170 son la base. Con Podman, `podman build --format docker` conserva el
`HEALTHCHECK`.

### Logs y uploads en el contenedor

- **Dónde quedan.** El registro, en `/app/logs` (`combined.log` y `error.log`, con las horas en
  UTC); los archivos subidos, en `/app/uploads`. Como en producción la API no escribe en la
  consola, `docker compose logs api` solo muestra algo si el proceso no pudo seguir (por ejemplo,
  por una variable faltante).
- **Persistencia.** Con Compose las dos carpetas y los datos de MongoDB están en volúmenes:
  sobreviven a `docker compose down` y se borran con `docker compose down -v`. Con `docker run`
  hay que montarlos: `-v shipnow_logs:/app/logs -v shipnow_uploads:/app/uploads`. Ni los
  registros ni los archivos forman parte de la imagen: las carpetas se crean vacías al construirla.

## Archivos que no se suben

| Archivo o carpeta | A GitHub | A la imagen | Por qué |
|---|---|---|---|
| `node_modules/` | No | No se copia: se instala dentro | Se regenera con el lockfile, para el sistema donde corre |
| `.env` y sus variantes, `*.pem`, `*.key` | No | No | Credenciales y configuración de cada equipo |
| `.env.example`, `.env.test.example` | Sí | No | Plantillas sin valores reales |
| `logs/` y `*.log` | Solo `logs/.gitkeep` | No | Registros que genera cada ejecución |
| `uploads/` | Solo las carpetas, con `.gitkeep` | No | Archivos que suben los usuarios |
| `coverage/` | No | No | Informe que genera `npm run coverage` |
| Temporales y archivos del editor (`tmp/`, `*.tmp`, `.vscode/`, `.DS_Store`) | No | No | No son parte del proyecto |
| `.git/`, `tests/`, `README.md`, `Dockerfile`, `docker-compose.yml` | Sí (menos `.git/`) | No | No se usan dentro del contenedor |

El `Dockerfile` usa `COPY . .`: lo que [`.dockerignore`](.dockerignore) no excluya termina en la
imagen, y por eso sus patrones para archivos sensibles o generados valen en cualquier carpeta, no
solo en la raíz. Esto es lo que queda dentro:

```bash
docker run --rm shipnow-api ls -A /app
# logs  node_modules  package.json  pnpm-lock.yaml  pnpm-workspace.yaml  src  uploads
```

[`tests/unit/docker.test.js`](tests/unit/docker.test.js) falla si [`.gitignore`](.gitignore) o
`.dockerignore` dejan de excluir dependencias, archivos `.env`, registros, cargas, cobertura o
temporales, si el `Dockerfile` copia un `.env` o declara un secreto, o si `docker-compose.yml`
pierde el healthcheck, la espera a la base, los volúmenes o deja un secreto escrito.

## Decisiones y límites conocidos

- **Sin autenticación.** El curso no la incluye: todos los endpoints son de acceso libre y el
  rol de un usuario se indica al crearlo.
- **Sin transacciones.** Las operaciones que tocan varios documentos usan operaciones
  condicionadas y compensaciones (ver [Flujo de negocio](#flujo-de-negocio-de-un-envío)), lo que
  permite usar un MongoDB de un solo nodo, como el de Compose.
- **Productos.** El catálogo (`/api/products`) es independiente de los envíos: los items de un
  pedido llevan su propio nombre y precio.
- **Archivos en disco local.** Sirve para una sola instancia; con varias, irían a un
  almacenamiento de objetos.
