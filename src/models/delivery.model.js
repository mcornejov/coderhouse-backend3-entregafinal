import mongoose from 'mongoose';
import { DELIVERY_PRIORITY, DELIVERY_STATUS } from '../constants/index.js';

// El modelo solo describe la forma del documento.
const deliverySchema = new mongoose.Schema(
  {
    // Un pedido tiene a lo sumo una entrega
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, unique: true },
    // Sin repartidor mientras la entrega está pendiente de asignación
    driver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: {
      type: String,
      enum: Object.values(DELIVERY_STATUS),
      default: DELIVERY_STATUS.PENDING,
    },
    priority: {
      type: String,
      enum: Object.values(DELIVERY_PRIORITY),
      default: DELIVERY_PRIORITY.NORMAL,
    },
  },
  { timestamps: true },
);

// Índices de los listados: entregan cada página ya ordenada (fecha de creación y `_id` como
// desempate), con o sin filtro por estado
deliverySchema.index({ createdAt: -1, _id: -1 });
deliverySchema.index({ status: 1, createdAt: -1, _id: -1 });
deliverySchema.index({ driver: 1 });

const DeliveryModel = mongoose.model('Delivery', deliverySchema);

export default DeliveryModel;
