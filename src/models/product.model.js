import mongoose from 'mongoose';
import { PRODUCT_LIMITS, PRODUCT_STATUS } from '../constants/index.js';

// El modelo solo describe la forma del documento. Las reglas (por ejemplo, qué estado
// corresponde a cada stock) están en el service.
const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: PRODUCT_LIMITS.NAME_MIN_LENGTH,
      maxlength: PRODUCT_LIMITS.NAME_MAX_LENGTH,
    },
    description: {
      type: String,
      trim: true,
      maxlength: PRODUCT_LIMITS.DESCRIPTION_MAX_LENGTH,
      default: '',
    },
    price: { type: Number, required: true, min: 0 },
    stock: { type: Number, required: true, min: 0, default: 0 },
    status: {
      type: String,
      enum: Object.values(PRODUCT_STATUS),
      required: true,
    },
    // Borrado lógico: un producto eliminado conserva su documento con la fecha de baja
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Índices de los listados: todos filtran los productos no eliminados y ordenan por fecha de
// creación, con `_id` como desempate; el segundo sirve además al filtro por estado
productSchema.index({ deletedAt: 1, createdAt: -1, _id: -1 });
productSchema.index({ deletedAt: 1, status: 1, createdAt: -1, _id: -1 });

const ProductModel = mongoose.model('Product', productSchema);

export default ProductModel;
