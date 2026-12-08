// Valores fijos del dominio de ShipNow. Todo rol, estado o límite que el código necesite comparar
// se importa desde aquí; ningún archivo escribe estos textos a mano.
// Los objetos están congelados: un cambio accidental en tiempo de ejecución lanza un error.

/** Entornos de ejecución admitidos en NODE_ENV. */
export const ENVIRONMENTS = Object.freeze({
  DEVELOPMENT: 'development',
  TEST: 'test',
  PRODUCTION: 'production',
});

/** Roles de usuario. */
export const USER_ROLES = Object.freeze({
  ADMIN: 'admin',
  USER: 'user',
  DRIVER: 'driver',
  STORE: 'store',
});

/** Rol que recibe un usuario cuando no se indica otro. */
export const DEFAULT_USER_ROLE = USER_ROLES.USER;

/** Estados de un producto. El estado se deriva del stock: no se recibe desde el cliente. */
export const PRODUCT_STATUS = Object.freeze({
  AVAILABLE: 'available',
  OUT_OF_STOCK: 'out_of_stock',
});

/** Estados de un pedido, en el orden en que avanza. */
export const ORDER_STATUS = Object.freeze({
  CREATED: 'created',
  ASSIGNED: 'assigned',
  PICKED_UP: 'picked_up',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
});

/** Estados de una entrega. PENDING: todavía no tiene repartidor. */
export const DELIVERY_STATUS = Object.freeze({
  PENDING: 'pending',
  ASSIGNED: 'assigned',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
});

/** Prioridad de un pedido y de su entrega. */
export const DELIVERY_PRIORITY = Object.freeze({
  LOW: 'low',
  NORMAL: 'normal',
  HIGH: 'high',
});

/** Estado con que nace un pedido. */
export const DEFAULT_ORDER_STATUS = ORDER_STATUS.CREATED;

/**
 * Estados a los que puede pasar un pedido desde cada estado, cuando se cambia a mano.
 * El paso de `created` a `assigned` no está aquí: ocurre al asignarle un repartidor.
 */
export const ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.CREATED]: Object.freeze([ORDER_STATUS.CANCELLED]),
  [ORDER_STATUS.ASSIGNED]: Object.freeze([ORDER_STATUS.PICKED_UP, ORDER_STATUS.CANCELLED]),
  [ORDER_STATUS.PICKED_UP]: Object.freeze([ORDER_STATUS.IN_TRANSIT]),
  [ORDER_STATUS.IN_TRANSIT]: Object.freeze([ORDER_STATUS.DELIVERED]),
  [ORDER_STATUS.DELIVERED]: Object.freeze([]),
  [ORDER_STATUS.CANCELLED]: Object.freeze([]),
});

/** Estado en que un pedido todavía se puede modificar: antes de que se le asigne un repartidor. */
export const ORDER_EDITABLE_STATUS = ORDER_STATUS.CREATED;

/** Estados en que un pedido se puede eliminar: sin repartidor asignado o ya cancelado. */
export const ORDER_DELETABLE_STATUSES = Object.freeze([ORDER_STATUS.CREATED, ORDER_STATUS.CANCELLED]);

/** Estado que toma la entrega de un pedido cuando el pedido llega a cada estado. */
export const DELIVERY_STATUS_FOR_ORDER = Object.freeze({
  [ORDER_STATUS.IN_TRANSIT]: DELIVERY_STATUS.IN_TRANSIT,
  [ORDER_STATUS.DELIVERED]: DELIVERY_STATUS.DELIVERED,
  [ORDER_STATUS.CANCELLED]: DELIVERY_STATUS.CANCELLED,
});

/** Estados de entrega que dejan libre a su repartidor. */
export const DELIVERY_FINAL_STATUSES = Object.freeze([
  DELIVERY_STATUS.DELIVERED,
  DELIVERY_STATUS.CANCELLED,
]);

/** Límites de los datos de un pedido. */
export const ORDER_LIMITS = Object.freeze({
  ITEM_NAME_MAX_LENGTH: 100,
  ADDRESS_MIN_LENGTH: 5,
  ADDRESS_MAX_LENGTH: 200,
  MAX_ITEMS: 50,
  MAX_ITEM_QUANTITY: 1000,
  MAX_ITEM_PRICE: 100_000_000,
});

/** Reglas del módulo de datos de prueba (mocks). */
export const MOCK_LIMITS = Object.freeze({
  // Cantidad que se genera cuando la petición no indica ?qty=
  DEFAULT_QUANTITY: 50,
  // Máximo por tipo de dato en una sola petición
  MAX_QUANTITY: 100,
  // Proporción de repartidores entre los usuarios generados
  DRIVER_RATIO: 0.3,
});

/** Contraseña (antes del hash) de todos los usuarios de prueba. */
export const MOCK_USER_PASSWORD = 'coder123';

/** Valor del filtro ?status= que pide los productos de todos los estados. */
export const PRODUCT_STATUS_FILTER_ALL = 'all';

/** Límites de los datos de un producto. */
export const PRODUCT_LIMITS = Object.freeze({
  NAME_MIN_LENGTH: 2,
  NAME_MAX_LENGTH: 100,
  DESCRIPTION_MAX_LENGTH: 500,
});

/** Límites de los datos de un usuario. */
export const USER_LIMITS = Object.freeze({
  NAME_MAX_LENGTH: 100,
  EMAIL_MAX_LENGTH: 254,
  PASSWORD_MIN_LENGTH: 8,
  // bcrypt solo considera los primeros 72 bytes de la contraseña
  PASSWORD_MAX_BYTES: 72,
});

/** Tipos de documento que se pueden asociar a una entidad. */
export const DOCUMENT_TYPES = Object.freeze({
  USER_DOCUMENT: 'user_document',
  DRIVER_LICENSE: 'driver_license',
  DELIVERY_PROOF: 'delivery_proof',
});

/** Tipos de documento que admite un usuario. El comprobante de entrega pertenece a un pedido. */
export const USER_DOCUMENT_TYPES = Object.freeze([
  DOCUMENT_TYPES.USER_DOCUMENT,
  DOCUMENT_TYPES.DRIVER_LICENSE,
]);

/** Subcarpeta de la carpeta de cargas donde queda guardado cada tipo de documento. */
export const UPLOAD_FOLDERS = Object.freeze({
  [DOCUMENT_TYPES.USER_DOCUMENT]: 'documents',
  [DOCUMENT_TYPES.DRIVER_LICENSE]: 'licenses',
  [DOCUMENT_TYPES.DELIVERY_PROOF]: 'proofs',
});

/** Subcarpeta donde espera un archivo recién recibido, hasta que su carga se valida. */
export const UPLOAD_TEMP_FOLDER = 'tmp';

/**
 * Antigüedad desde la que un archivo de la carpeta temporal se considera abandonado. Una carga
 * en curso es mucho más reciente: así, al iniciar no se borra la de otra instancia que comparta
 * la carpeta.
 */
export const UPLOAD_TEMP_MAX_AGE_MS = 60 * 60 * 1000;

/** Carpeta de cargas cuando no se define UPLOADS_DIR. */
export const DEFAULT_UPLOADS_DIR = 'uploads';

/** Nombre del campo del formulario en que cada endpoint espera el archivo. */
export const UPLOAD_FIELDS = Object.freeze({
  DOCUMENT: 'document',
  PROOF: 'proof',
});

/** Tipos de archivo permitidos (MIME) y la extensión con que se guarda cada uno. */
export const UPLOAD_MIME_TYPES = Object.freeze({
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
});

/** Límites de una carga de archivos. */
export const UPLOAD_LIMITS = Object.freeze({
  // Tamaño máximo de un archivo: 5 MB
  MAX_FILE_SIZE: 5 * 1024 * 1024,
  // Campos de texto que puede traer el formulario, y tamaño máximo de cada valor en bytes
  MAX_FIELDS: 5,
  MAX_FIELD_SIZE: 1024,
  // Partes del formulario: el archivo, los campos de texto y un margen para los campos de
  // archivo que un formulario HTML envía vacíos
  MAX_PARTS: 8,
  // Largo máximo con que se guarda el nombre original del archivo
  ORIGINAL_NAME_MAX_LENGTH: 255,
  // Documentos que puede tener un usuario
  MAX_USER_DOCUMENTS: 10,
});

/** Costo del hash de contraseñas (rondas de bcrypt). */
export const PASSWORD_SALT_ROUNDS = 10;

/** Paginación de los listados: valores por defecto y máximos de la página y de su tamaño. */
export const PAGINATION = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 10,
  MAX_LIMIT: 100,
  MAX_PAGE: 999_999_999,
});

/** Cantidad máxima de documentos que entrega una consulta interna sin paginar. */
export const LIST_MAX_RESULTS = 100;

/** Tamaño máximo del cuerpo JSON de una petición. */
export const JSON_BODY_LIMIT = '100kb';

/**
 * Plazos del cierre ordenado, en milisegundos. `docker stop` espera 10 segundos antes de matar el
 * proceso: las peticiones en curso tienen 8 para terminar y el resto del cierre, 1 más.
 */
export const SHUTDOWN = Object.freeze({
  REQUESTS_TIMEOUT_MS: 8000,
  FORCED_EXIT_DELAY_MS: 1000,
  // Cada cuánto se cierran, durante el cierre, las conexiones que no atienden ninguna petición
  IDLE_SWEEP_INTERVAL_MS: 100,
});

/** Niveles de log de la aplicación, del más grave al más detallado. */
export const LOG_LEVEL = Object.freeze({
  FATAL: 'fatal',
  ERROR: 'error',
  WARNING: 'warning',
  INFO: 'info',
  HTTP: 'http',
  DEBUG: 'debug',
});

/**
 * Prioridad de cada nivel para Winston: el número menor es el más grave. Un logger configurado
 * en un nivel registra ese nivel y todos los de número menor (con `info`: info, warning, error
 * y fatal, pero no http ni debug).
 */
export const LOG_LEVEL_PRIORITY = Object.freeze({
  [LOG_LEVEL.FATAL]: 0,
  [LOG_LEVEL.ERROR]: 1,
  [LOG_LEVEL.WARNING]: 2,
  [LOG_LEVEL.INFO]: 3,
  [LOG_LEVEL.HTTP]: 4,
  [LOG_LEVEL.DEBUG]: 5,
});

/** Nivel mínimo que se registra en cada entorno cuando no se define LOG_LEVEL. */
export const DEFAULT_LOG_LEVEL = Object.freeze({
  [ENVIRONMENTS.DEVELOPMENT]: LOG_LEVEL.DEBUG,
  [ENVIRONMENTS.PRODUCTION]: LOG_LEVEL.INFO,
  // En las pruebas solo se muestra lo que impide funcionar a la aplicación
  [ENVIRONMENTS.TEST]: LOG_LEVEL.FATAL,
});

/** Origen al que se le permite llamar a la API desde un navegador cuando no se define CLIENT_URL. */
export const DEFAULT_CLIENT_URL = 'http://localhost:5173';

/** Estado de la conexión a la base de datos que informa el health check. */
export const DATABASE_STATE = Object.freeze({
  CONNECTED: 'connected',
});

/** Valor del campo `status` en las respuestas de la API. */
export const RESPONSE_STATUS = Object.freeze({
  SUCCESS: 'success',
  ERROR: 'error',
});
