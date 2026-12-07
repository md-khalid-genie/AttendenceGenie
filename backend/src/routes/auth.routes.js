'use strict';

const express = require('express');
const { z } = require('zod');
const ctrl = require('../controllers/auth.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth, requireSuperAdmin } = require('../middleware/auth');
const { loginLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const activeSchema = z.object({ isActive: z.coerce.boolean() });

router.post('/login', loginLimiter, validate(ctrl.schemas.loginSchema), ctrl.login);

router.use(requireAuth);

router.get('/me', ctrl.me);
router.post('/logout', ctrl.logout);
router.post(
  '/change-password',
  validate(ctrl.schemas.changePasswordSchema),
  ctrl.changePassword
);

// Managing dashboard logins is a super-admin power: an HR admin must not be
// able to mint another admin account.
router.get('/users', requireSuperAdmin, ctrl.listUsers);
router.post(
  '/users',
  requireSuperAdmin,
  validate(ctrl.schemas.createUserSchema),
  ctrl.createUser
);
router.patch(
  '/users/:id/active',
  requireSuperAdmin,
  validate(idParam, 'params'),
  validate(activeSchema),
  ctrl.setUserActive
);

module.exports = router;
