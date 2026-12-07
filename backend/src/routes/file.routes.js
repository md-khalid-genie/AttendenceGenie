'use strict';

const express = require('express');
const ctrl = require('../controllers/file.controller');
const { validate, idParam } = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

/**
 * Attendance selfies and workplace photos are served ONLY through here.
 * There is no express.static mount on the uploads directory — the whole point
 * is that every read is authenticated and authorised against the specific
 * record that owns the image.
 */
router.use(requireAuth);

router.get('/meta/:category/:filename', ctrl.head);
router.get('/reference/:id', validate(idParam, 'params'), ctrl.referenceThumb);
router.get('/:category/:filename', ctrl.serve);

module.exports = router;
