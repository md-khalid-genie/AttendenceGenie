'use strict';

const { AuditLog } = require('../models');

/**
 * Append-only audit trail.
 *
 * Writes are fire-and-forget: a failure to log must never break the operation
 * being logged, but it must be visible in the server log.
 */
function record({
  req = null,
  actor = null,
  action,
  entity = '',
  entityId = '',
  outcome = 'success',
  message = '',
  meta = {},
}) {
  const resolvedActor = actor || req?.user || null;

  const doc = {
    actor: resolvedActor?._id || null,
    actorName: resolvedActor?.name || (req ? 'public' : 'system'),
    actorRole: resolvedActor?.role || (req ? 'anonymous' : 'system'),
    action,
    entity,
    entityId: entityId ? String(entityId) : '',
    outcome,
    message,
    meta,
    ip: req ? clientIp(req) : '',
    userAgent: req?.headers?.['user-agent'] || '',
  };

  return AuditLog.create(doc).catch((err) => {
    console.error('[audit] failed to write log:', action, err.message);
  });
}

/**
 * Best-effort client IP. Honours X-Forwarded-For only when Express is
 * configured to trust the proxy, so a spoofed header on a direct connection
 * is ignored.
 */
function clientIp(req) {
  return (req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

module.exports = { record, clientIp };
