import { Router } from 'express';
import { ordersController } from '../controllers/orders.controller.js';
import { uploadOrderProof } from '../middlewares/upload.middleware.js';

const router = Router();

router.get('/', ordersController.list);
router.get('/:oid', ordersController.getById);
router.get('/:oid/tracking', ordersController.getTracking);
router.post('/', ordersController.create);
router.put('/:oid', ordersController.update);
router.delete('/:oid', ordersController.remove);
router.patch('/:oid/status', ordersController.changeStatus);
router.post('/:oid/proof', uploadOrderProof, ordersController.uploadProof);

export default router;
