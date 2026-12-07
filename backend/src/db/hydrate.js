'use strict';

/**
 * Resolve references that live *inside* an embedded document.
 *
 * Mongoose could `.populate('clockIn.background.reference')` straight through
 * a sub-document. Postgres stores those punches as jsonb, and PostgREST
 * cannot embed through a jsonb column — there is no foreign key to follow.
 *
 * So the reference is resolved explicitly here instead. Doing it in one place,
 * for both drivers, keeps the controllers and their responses identical and
 * avoids the two databases diverging on what a detail view returns.
 */

/**
 * The id held at a reference path, as a hex string, or null if there isn't
 * one there.
 *
 * Both shapes have to be accepted. After `.lean()` Mongoose hands back real
 * ObjectId instances, while the Supabase layer stores and returns the same
 * ids as plain strings. An already-hydrated object (a previous call, or a
 * populate that did run) returns null so it is left alone.
 */
function refId(value) {
  if (typeof value === 'string') return /^[0-9a-f]{24}$/i.test(value) ? value : null;
  if (!value || typeof value !== 'object') return null;
  if (typeof value.toHexString === 'function') return value.toHexString();
  if (value._bsontype === 'ObjectId' || value._bsontype === 'ObjectID') return String(value);
  return null;
}

/**
 * Replace id strings at `paths` with the referenced documents.
 *
 * @param {object|object[]} docs    plain objects (call after .lean())
 * @param {string} modelName        model holding the referenced rows
 * @param {string[]} paths          dotted paths into each doc, e.g.
 *                                  'clockIn.background.reference'
 * @param {string[]} fields         fields to keep on the hydrated object
 */
async function hydrateRefs(docs, modelName, paths, fields = []) {
  const list = Array.isArray(docs) ? docs : [docs];
  if (!list.length) return docs;

  const read = (obj, path) =>
    path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

  const write = (obj, path, value) => {
    const keys = path.split('.');
    const last = keys.pop();
    const target = keys.reduce((o, k) => (o == null ? o : o[k]), obj);
    if (target) target[last] = value;
  };

  // Collect every id first so one query serves the whole page of results.
  const ids = new Set();
  for (const doc of list) {
    if (!doc) continue;
    for (const path of paths) {
      const id = refId(read(doc, path));
      if (id) ids.add(id);
    }
  }
  if (!ids.size) return docs;

  const { [modelName]: Model } = require('../models');
  const rows = await Model.find({ _id: { $in: [...ids] } }).lean();

  const byId = new Map(
    rows.map((r) => {
      const picked = fields.length
        ? Object.fromEntries(
            ['_id', ...fields].filter((f) => f in r).map((f) => [f, r[f]])
          )
        : r;
      return [String(r._id), picked];
    })
  );

  for (const doc of list) {
    if (!doc) continue;
    for (const path of paths) {
      const id = refId(read(doc, path));
      // Leave an unresolvable id in place rather than blanking it: a deleted
      // reference should still show that something was referenced.
      if (id && byId.has(id)) write(doc, path, byId.get(id));
    }
  }

  return docs;
}

/**
 * Same idea for an array of embedded objects, such as a QR code's usage log.
 *
 * @param {object[]} items  the embedded array
 * @param {string} key      property on each item holding the id
 */
async function hydrateArrayRefs(items, modelName, key, fields = []) {
  if (!Array.isArray(items) || !items.length) return items;

  const ids = [...new Set(items.map((i) => refId(i?.[key])).filter(Boolean))];
  if (!ids.length) return items;

  const { [modelName]: Model } = require('../models');
  const rows = await Model.find({ _id: { $in: ids } }).lean();

  const byId = new Map(
    rows.map((r) => [
      String(r._id),
      fields.length
        ? Object.fromEntries(['_id', ...fields].filter((f) => f in r).map((f) => [f, r[f]]))
        : r,
    ])
  );

  for (const item of items) {
    const id = refId(item?.[key]);
    if (id && byId.has(id)) item[key] = byId.get(id);
  }
  return items;
}

module.exports = { hydrateRefs, hydrateArrayRefs };
