// Diccionario de errores de ShipNow: el único lugar donde se define qué errores conoce la API.
// Cada entrada tiene un código estable (lo usan clientes, tests y documentación), el status HTTP
// con que se responde y el mensaje por defecto para el cliente.

const DEFINITIONS = [
  // Datos de la petición
  ['VALIDATION_ERROR', 400, 'Los datos enviados no son válidos'],
  ['INVALID_ID', 400, 'El identificador no tiene un formato válido'],
  ['INVALID_PAGINATION', 400, 'Los parámetros de paginación no son válidos'],
  ['INVALID_JSON', 400, 'El cuerpo de la petición no es un JSON válido'],
  ['BAD_REQUEST', 400, 'La petición no se pudo procesar'],
  ['PAYLOAD_TOO_LARGE', 413, 'El cuerpo de la petición supera el tamaño permitido'],
  ['UNSUPPORTED_MEDIA_TYPE', 415, 'La codificación del cuerpo de la petición no está soportada'],
  ['ROUTE_NOT_FOUND', 404, 'La ruta solicitada no existe'],

  // Productos
  ['PRODUCT_NOT_FOUND', 404, 'No se encontró el producto solicitado'],

  // Usuarios
  ['USER_NOT_FOUND', 404, 'No se encontró el usuario solicitado'],
  ['USER_ALREADY_EXISTS', 409, 'Ya existe un usuario registrado con ese email'],
  ['INVALID_USER_ROLE', 400, 'El rol indicado no es válido para esta operación'],
  ['USER_HAS_RELATED_DATA', 409, 'El usuario tiene pedidos o entregas asociados'],

  // Pedidos
  ['ORDER_NOT_FOUND', 404, 'No se encontró el pedido solicitado'],
  ['ORDER_ITEMS_REQUIRED', 400, 'El pedido debe incluir al menos un item'],
  ['INVALID_ORDER_STATUS', 400, 'El estado indicado no es válido para un pedido'],
  ['INVALID_STATUS_TRANSITION', 409, 'El pedido no puede pasar a ese estado desde su estado actual'],
  ['ORDER_ALREADY_DELIVERED', 409, 'El pedido ya fue entregado y no puede modificarse'],
  ['ORDER_ALREADY_CANCELLED', 409, 'El pedido fue cancelado y no puede modificarse'],
  ['ORDER_NOT_EDITABLE', 409, 'El pedido ya tiene un repartidor asignado: no se puede modificar ni eliminar'],

  // Entregas
  ['DELIVERY_NOT_FOUND', 404, 'No se encontró la entrega solicitada'],
  ['INVALID_DELIVERY_STATUS', 400, 'El estado indicado no es válido para una entrega'],
  ['DELIVERY_ALREADY_ASSIGNED', 409, 'El pedido ya tiene un repartidor asignado'],
  ['DRIVER_NOT_AVAILABLE', 409, 'El repartidor no está disponible para tomar una nueva entrega'],

  // Carga de archivos
  ['FILE_REQUIRED', 400, 'No se envió ningún archivo'],
  ['UNEXPECTED_FILE_FIELD', 400, 'El archivo se envió en un campo que no es el esperado'],
  ['INVALID_DOCUMENT_TYPE', 400, 'El tipo de documento indicado no es válido'],
  ['INVALID_FILE_TYPE', 415, 'El tipo de archivo no está permitido'],
  ['FILE_TOO_LARGE', 413, 'El archivo supera el tamaño máximo permitido'],
  ['DOCUMENT_LIMIT_REACHED', 409, 'El usuario ya tiene la cantidad máxima de documentos'],
  ['UPLOAD_ERROR', 500, 'No fue posible guardar el archivo'],

  // Datos de prueba
  ['INVALID_MOCK_AMOUNT', 400, 'La cantidad de datos de prueba solicitada no es válida'],
  ['MOCK_GENERATION_ERROR', 500, 'No fue posible guardar los datos de prueba'],

  // Sistema
  ['SERVICE_UNAVAILABLE', 503, 'La API no puede atender peticiones: no hay conexión con la base de datos'],
  ['DATABASE_ERROR', 500, 'No fue posible completar la operación en la base de datos'],
  ['INTERNAL_SERVER_ERROR', 500, 'Error interno del servidor'],
];

/** @typedef {{ code: string, statusCode: number, message: string }} ErrorDefinition */

/** @type {Readonly<Record<string, Readonly<ErrorDefinition>>>} */
export const ERRORS = Object.freeze(
  Object.fromEntries(
    DEFINITIONS.map(([code, statusCode, message]) => [
      code,
      Object.freeze({ code, statusCode, message }),
    ]),
  ),
);
