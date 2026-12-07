'use strict';

const bcrypt = require('bcryptjs');
const { schema, toColumn, toField } = require('./schema');
const { applyRules } = require('./rules');
const { newObjectId } = require('../objectId');
const { supabase, unwrap } = require('./client');

/**
 * Mongoose documents, reconstructed from Postgres rows.
 *
 * A document is a plain object whose own enumerable properties are the
 * application's field names, so `Object.assign(doc, patch)`, spreads and
 * `JSON.stringify` behave exactly as they did with Mongoose. Everything that
 * is not data — methods, virtuals, the model name, the dirty-tracking
 * snapshot — is non-enumerable, which keeps it out of responses and out of
 * the UPDATE that `.save()` builds.
 */

const MODEL = Symbol('model');
const SNAPSHOT = Symbol('snapshot');
const HIDDEN_PRESENT = Symbol('hiddenPresent');

/**
 * Every date-bearing column in 001_schema.sql is `timestamptz`, which
 * PostgREST renders with a time and a zone. `date` ('YYYY-MM-DD') and the
 * shift times ('HH:mm') are `text` and must stay strings — requiring the time
 * part is what keeps them out.
 */
const TIMESTAMPTZ = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

const BCRYPT_ROUNDS = 12;

/** Ids stay 24-char ObjectId hex: they are embedded in JWTs and QR tokens. */
const newId = newObjectId;

// ── per-model behaviour, mirroring src/models/*.js ────────────────────────

const METHODS = {
  User: {
    comparePassword(candidate) {
      return bcrypt.compare(candidate, this.password);
    },
    toSafeJSON() {
      return {
        id: this._id,
        name: this.name,
        email: this.email,
        role: this.role,
        employee: this.employee,
        isActive: this.isActive,
        lastLoginAt: this.lastLoginAt,
      };
    },
  },

  OtpVerification: {
    compareOtp(candidate) {
      return bcrypt.compare(String(candidate), this.otpHash);
    },
    isExpired() {
      return this.expiresAt.getTime() <= Date.now();
    },
  },

  QrCode: {
    hasBeenUsedBy(employeeId, action) {
      const id = String(employeeId);
      return (this.usages || []).some(
        (u) => String(u.employee) === id && u.action === action
      );
    },
  },

  Shift: {
    spansMidnight() {
      return this.endTime <= this.startTime;
    },
  },
};

const VIRTUALS = {
  Employee: {
    maskedMobile() {
      const m = this.mobile || '';
      if (m.length < 4) return '****';
      return `${'*'.repeat(Math.max(0, m.length - 4))}${m.slice(-4)}`;
    },
  },

  QrCode: {
    isExpired() {
      // A permanent code has no expiry, so it is never expired.
      if (!this.expiresAt) return false;
      return this.expiresAt.getTime() <= Date.now();
    },
    status() {
      if (this.revokedAt) return 'revoked';
      if (!this.isActive) return 'disabled';
      if (this.isExpired) return 'expired';
      if (this.maxScans > 0 && this.scanCount >= this.maxScans) return 'exhausted';
      return this.isPermanent ? 'permanent' : 'active';
    },
  },

  Attendance: {
    isComplete() {
      return Boolean(this.clockIn && this.clockOut);
    },
  },
};

/** Models whose Mongoose schema sets toJSON/toObject `{ virtuals: true }`. */
const SERIALISE_VIRTUALS = new Set(['Employee', 'QrCode', 'Attendance']);

// ── value conversion ─────────────────────────────────────────────────────

const clone = (v) => {
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  }
  return v;
};

/** Deep equality, with Dates compared by instant rather than identity. */
function equal(a, b) {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => equal(a[k], b[k]));
}

/** Field value -> something PostgREST can serialise. */
function toDb(value) {
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** A populated ref is written back as its id, which is what Mongoose does. */
function toDbField(modelName, field, value) {
  const refs = schema[modelName]?.refs || {};
  if (refs[field] && value && typeof value === 'object' && !(value instanceof Date)) {
    return value._id == null ? null : String(value._id);
  }
  return toDb(value);
}

function deepPick(src, paths) {
  const out = {};
  for (const path of paths) {
    const segs = path.split('.');
    let from = src;
    let into = out;
    let reachable = true;
    for (let i = 0; i < segs.length - 1; i += 1) {
      from = from?.[segs[i]];
      if (!from || typeof from !== 'object') {
        reachable = false;
        break;
      }
      into[segs[i]] = into[segs[i]] || {};
      into = into[segs[i]];
    }
    if (!reachable || !from || typeof from !== 'object') continue;
    const last = segs[segs.length - 1];
    if (last in from) into[last] = clone(from[last]);
  }
  return out;
}

function deepOmit(src, paths) {
  const out = clone(src);
  for (const path of paths) {
    const segs = path.split('.');
    let cur = out;
    for (let i = 0; i < segs.length - 1 && cur && typeof cur === 'object'; i += 1) {
      cur = cur[segs[i]];
    }
    if (cur && typeof cur === 'object') delete cur[segs[segs.length - 1]];
  }
  return out;
}

/**
 * One Postgres row -> one plain object in the application's vocabulary.
 *
 * opts.keepHidden  columns from `schema[model].hidden` that were explicitly
 *                  asked for with .select('+col')
 * opts.embeds      alias -> { field, model, lean, opts } for populated paths
 * opts.prune       field -> { pick: [...], omit: [...] } for jsonb sub-paths
 * opts.omit        fields dropped by an exclusionary .select()
 */
/**
 * Walk a jsonb value and turn ISO timestamp strings into Dates.
 *
 * Only strings that match a full ISO-8601 instant are converted, so an id, a
 * storage key or a free-text note is never mangled into a Date by accident.
 */
function reviveDates(value) {
  if (value == null) return value;
  if (typeof value === 'string') return TIMESTAMPTZ.test(value) ? new Date(value) : value;
  if (Array.isArray(value)) return value.map(reviveDates);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = reviveDates(v);
    return out;
  }
  return value;
}

function mapRow(modelName, row, opts = {}) {
  const def = schema[modelName] || {};
  const jsonFields = new Set(def.json || []);
  const refFields = def.refs || {};
  const hiddenCols = new Set(def.hidden || []);
  const keepHidden = new Set(opts.keepHidden || []);
  const embeds = opts.embeds || {};
  const prune = opts.prune || {};
  const omit = new Set(opts.omit || []);

  const out = {};

  for (const [key, value] of Object.entries(row)) {
    if (embeds[key]) continue;

    // `select: false` columns never reach a response unless '+col' asked.
    if (hiddenCols.has(key) && !keepHidden.has(key)) continue;

    const field = key === 'id' ? '_id' : toField(modelName, key);
    if (omit.has(field)) continue;

    if (jsonFields.has(field)) {
      // Structure is carried verbatim, but ISO timestamps inside are revived
      // to Date. Mongoose cast these through the punch sub-schema, and the
      // callers depend on it: dt.formatTime and dt.minutesSinceMidnight go
      // through Intl.DateTimeFormat.formatToParts, which throws RangeError on
      // a string. That would break the attendance submit response itself.
      out[field] = reviveDates(value);
    } else if (field === '_id' || refFields[field]) {
      // Controllers compare ids with String(...) and ===, so an id is a string.
      out[field] = value == null ? null : String(value);
    } else if (typeof value === 'string' && TIMESTAMPTZ.test(value)) {
      out[field] = new Date(value);
    } else {
      out[field] = value;
    }
  }

  // Second pass: a populated path replaces the raw id, and with a `*` request
  // the raw column is in the row too — AuditLog.actor is both a column name
  // and a field name, so the order of the response keys must not decide.
  for (const [alias, embed] of Object.entries(embeds)) {
    out[embed.field] = buildEmbedded(embed, row[alias]);
  }

  for (const [field, spec] of Object.entries(prune)) {
    if (out[field] == null || typeof out[field] !== 'object') continue;
    if (spec.pick?.length) out[field] = deepPick(out[field], spec.pick);
    if (spec.omit?.length) out[field] = deepOmit(out[field], spec.omit);
  }

  return out;
}

function buildEmbedded(embed, value) {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((v) => buildEmbedded(embed, v));
  return embed.lean
    ? mapRow(embed.model, value, embed.opts)
    : makeDocument(embed.model, value, embed.opts);
}

// ── insert preparation, shared with model.js ─────────────────────────────

/** Schema defaults are keyed by column; a document speaks field names. */
function defaultFields(modelName) {
  const defaults = schema[modelName]?.defaults || {};
  const out = {};
  for (const [col, value] of Object.entries(defaults)) {
    out[toField(modelName, col)] = clone(value);
  }
  return out;
}

/** Field object -> column row, applying defaults and the pre-save hooks. */
async function toInsertRow(modelName, fields) {
  const row = { ...(schema[modelName]?.defaults || {}) };

  // Mongoose casts and validates on create() and save(); this is the one
  // place both of those paths pass through.
  applyRules(modelName, fields);

  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    row[toColumn(modelName, field)] = toDbField(modelName, field, value);
  }

  if (!row.id) row.id = newId();

  // created_at / updated_at are column defaults and a trigger in
  // 001_schema.sql, so they are deliberately never sent from here.
  if (modelName === 'User' && typeof row.password === 'string') {
    row.password = await bcrypt.hash(row.password, BCRYPT_ROUNDS);
  }

  return row;
}

// ── document assembly ────────────────────────────────────────────────────

function hiddenPresent(modelName, doc) {
  return (schema[modelName]?.hidden || []).filter(
    (col) => toField(modelName, col) in doc
  );
}

function define(doc, name, value) {
  Object.defineProperty(doc, name, { value, enumerable: false, writable: true });
}

function toPlain(doc, options) {
  const out = {};
  for (const [key, value] of Object.entries(doc)) {
    out[key] =
      value && typeof value.toObject === 'function' ? value.toObject(options) : value;
  }

  const model = doc[MODEL];
  // Mongoose only serialises virtuals for the models whose schema asked for
  // them, and `{ virtuals: false }` turns them off again.
  if (options?.virtuals !== false && SERIALISE_VIRTUALS.has(model)) {
    for (const name of Object.keys(VIRTUALS[model] || {})) out[name] = doc[name];
  }
  return out;
}

async function save() {
  const model = this[MODEL];
  const table = schema[model].table;

  if (!this._id) {
    const row = await toInsertRow(model, toPlain(this, { virtuals: false }));
    const [inserted] = unwrap(
      await supabase().from(table).insert(row).select('*'),
      `${model}.save (insert)`
    );
    if (inserted) refresh(this, inserted);
    return this;
  }

  // Same casting and validation as the insert path above, applied before the
  // diff so a trimmed or re-cased value is what actually gets written.
  applyRules(model, this);

  const patch = {};
  for (const [field, value] of Object.entries(this)) {
    if (field === '_id') continue;
    if (!equal(value, this[SNAPSHOT][field])) {
      patch[toColumn(model, field)] = toDbField(model, field, value);
    }
  }

  if (model === 'User' && typeof patch.password === 'string') {
    patch.password = await bcrypt.hash(patch.password, BCRYPT_ROUNDS);
    // Mirrors User's pre-save hook: a password change must invalidate every
    // token issued before it, including one an attacker already holds.
    patch.tokens_valid_from = new Date().toISOString();
  }

  if (Object.keys(patch).length === 0) return this;

  const [updated] = unwrap(
    await supabase().from(table).update(patch).eq('id', this._id).select('*'),
    `${model}.save`
  );
  // A concurrent delete leaves nothing to refresh from; the in-memory
  // document is still the caller's best view of what it tried to write.
  if (updated) refresh(this, updated);
  return this;
}

function refresh(doc, row) {
  const model = doc[MODEL];
  const fresh = mapRow(model, row, { keepHidden: doc[HIDDEN_PRESENT] });
  Object.assign(doc, fresh);
  doc[SNAPSHOT] = clone(toPlain(doc, { virtuals: false }));
}

async function deleteOne() {
  const model = this[MODEL];
  const rows = unwrap(
    await supabase().from(schema[model].table).delete().eq('id', this._id).select('id'),
    `${model}.deleteOne`
  );
  return { acknowledged: true, deletedCount: (rows || []).length };
}

/**
 * A document for `row`, or for a set of field values when `fromFields` is set
 * (the `new Model({...})` path, which has no row and no id until it is saved).
 */
function makeDocument(modelName, row, opts = {}) {
  if (!schema[modelName]) {
    throw new Error(`supabase document: unknown model "${modelName}"`);
  }

  const doc = opts.fromFields
    ? { ...defaultFields(modelName), ...stripUndefined(row) }
    : mapRow(modelName, row, opts);

  Object.defineProperty(doc, MODEL, { value: modelName, enumerable: false });
  define(doc, HIDDEN_PRESENT, hiddenPresent(modelName, doc));

  for (const [name, fn] of Object.entries(METHODS[modelName] || {})) {
    define(doc, name, fn);
  }
  for (const [name, getter] of Object.entries(VIRTUALS[modelName] || {})) {
    Object.defineProperty(doc, name, { get: getter, enumerable: false });
  }

  define(doc, 'toObject', function toObject(options) {
    return toPlain(this, options);
  });
  define(doc, 'toJSON', function toJSON(options) {
    return toPlain(this, options);
  });
  define(doc, 'save', save);
  define(doc, 'deleteOne', deleteOne);

  define(doc, SNAPSHOT, clone(toPlain(doc, { virtuals: false })));
  return doc;
}

function stripUndefined(fields) {
  return Object.fromEntries(
    Object.entries(fields || {}).filter(([, v]) => v !== undefined)
  );
}

module.exports = { makeDocument, mapRow, toInsertRow, toDbField };
