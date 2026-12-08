import { Router } from 'express';
import { productsController } from '../controllers/products.controller.js';

const router = Router();

router.get('/', productsController.list);
router.get('/:pid', productsController.getById);
router.post('/', productsController.create);
router.put('/:pid', productsController.update);
router.delete('/:pid', productsController.remove);

export default router;
