import mongoose from 'mongoose';
import { DELIVERY_PRIORITY, ORDER_LIMITS, ORDER_STATUS } from '../constants/index.js';
import { documentSchema } from './document.schema.js';

const orderItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: ORDER_LIMITS.ITEM_NAME_MAX_LENGTH },
    quantity: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

// Un paso del historial de estados: a qué estado llegó el pedido y cuándo
const statusChangeSchema = new mongoose.Schema(
  {
    status: { type: String, enum: Object.values(ORDER_STATUS), required: true },
    changedAt: { type: Date, required: true },
  },
  { _id: false },
);

// El modelo solo describe la forma del documento: no calcula el total ni decide el estado.
const orderSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: { validator: (items) => items.length > 0, message: 'El pedido necesita al menos un item' },
    },
    deliveryAddress: {
      type: String,
      required: true,
      trim: true,
      maxlength: ORDER_LIMITS.ADDRESS_MAX_LENGTH,
    },
    total: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: Object.values(ORDER_STATUS),
      default: ORDER_STATUS.CREATED,
    },
    priority: {
      type: String,
      enum: Object.values(DELIVERY_PRIORITY),
      default: DELIVERY_PRIORITY.NORMAL,
    },
    // Metadatos del comprobante de entrega; null mientras no se haya subido uno
    proof: { type: documentSchema, default: null },
    // Historial para el seguimiento. Todo pedido nace con un primer paso: su estado inicial
    statusHistory: {
      type: [statusChangeSchema],
      default() {
        return [{ status: this.status, changedAt: new Date() }];
      },
    },
  },
  { timestamps: true },
);

// Índices de los listados: entregan cada página ya ordenada (fecha de creación y `_id` como
// desempate), con o sin filtro por estado
orderSchema.index({ createdAt: -1, _id: -1 });
orderSchema.index({ status: 1, createdAt: -1, _id: -1 });
orderSchema.index({ customer: 1 });

const OrderModel = mongoose.model('Order', orderSchema);

export default OrderModel;
