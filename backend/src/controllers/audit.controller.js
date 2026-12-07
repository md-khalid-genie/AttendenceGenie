'use strict';

const { z } = require('zod');
const { AuditLog } = require('../models');
const { fields } = require('../middleware/validate');
const dt = require('../utils/datetime');
const asyncHandler = require('../utils/asyncHandler');

const listSchema = z.object({
  action: z.string().trim().max(80).optional(),
  entity: z.string().trim().max(80).optional(),
  outcome: z.enum(['success', 'failure']).optional(),
  actor: z.string().regex(/^[a-f\d]{24}$/i, 'Choose a valid user').optional(),
  from: fields.dateKey.optional(),
  to: fields.dateKey.optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Treat a typed search term as literal text, never as a pattern. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const list = asyncHandler(async (req, res) => {
  const { action, entity, outcome, actor, from, to, search, page, limit } = req.query;

  const filter = {};
  if (action) filter.action = action;
  if (entity) filter.entity = entity;
  if (outcome) filter.outcome = outcome;
  if (actor) filter.actor = actor;

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = dt.dateKeyToUtcMidnight(from);
    // The `to` day is inclusive, so the window ends at midnight of the day after.
    if (to) {
      filter.createdAt.$lt = new Date(dt.dateKeyToUtcMidnight(to).getTime() + 86400000);
    }
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ message: rx }, { actorName: rx }, { entityId: rx }];
  }

  const [data, total] = await Promise.all([
    AuditLog.find(filter)
      .populate('actor', 'name email role')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data,
    meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  });
});

/** The action values that actually occur, for the activity filter dropdown. */
const actions = asyncHandler(async (req, res) => {
  const values = await AuditLog.distinct('action');
  res.json({ success: true, data: values.filter(Boolean).sort() });
});

module.exports = {
  schemas: { listSchema },
  list,
  actions,
};
