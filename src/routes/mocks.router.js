import { Router } from 'express';
import { mocksController } from '../controllers/mocks.controller.js';

const router = Router();

// Vistas previas: devuelven datos falsos y no guardan nada
router.get('/users', mocksController.previewUsers);
router.get('/drivers', mocksController.previewDrivers);
router.get('/orders', mocksController.previewOrders);
router.get('/deliveries', mocksController.previewDeliveries);
// Mismas vistas previas, con los nombres de ruta usados en el material del curso
router.get('/mockingusers', mocksController.previewUsers);
router.get('/mockingorders', mocksController.previewOrders);

// Cargas: insertan datos falsos en la base de datos
router.post('/seed', mocksController.seedUsers);
router.post('/generateData', mocksController.generateData);

export default router;
