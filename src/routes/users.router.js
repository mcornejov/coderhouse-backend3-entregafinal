import { Router } from 'express';
import { usersController } from '../controllers/users.controller.js';
import { uploadUserDocument } from '../middlewares/upload.middleware.js';

const router = Router();

router.get('/', usersController.list);
router.get('/:uid', usersController.getById);
router.post('/', usersController.create);
router.put('/:uid', usersController.update);
router.delete('/:uid', usersController.remove);
router.post('/:uid/documents', uploadUserDocument, usersController.uploadDocument);

export default router;
