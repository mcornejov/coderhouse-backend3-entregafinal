import { Router } from 'express';
import { deliveriesController } from '../controllers/deliveries.controller.js';

const router = Router();

router.get('/', deliveriesController.list);
router.get('/:did', deliveriesController.getById);
router.post('/', deliveriesController.assign);

export default router;
