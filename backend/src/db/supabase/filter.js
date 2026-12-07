'use strict';

const { toColumn } = require('./schema');

/**
 * Translate a Mongo-style filter into PostgREST calls.
 *
 * Only the operators the application actually uses are supported, and an
 * unknown one throws rather than being silently dropped — a filter that
 * quietly stops filtering would return other employees' records.
 *
 * Supported: implicit equality, $eq $ne $gt $gte $lt $lte $in $nin $regex,
 * RegExp literals, null, and $or at the top level.
 */

/**
 * Render a value for the PostgREST `or=()` mini-language.
 *
 * Inside `or=(...)` the characters , . ( ) : are structural. PostgREST's
 * grammar handles that by DOUBLE-QUOTING the value, not by backslash-escaping
 * it — an escaped dot in an ISO timestamp (`...00\.000Z`) is read literally
 * and the request 400s. Quote whenever a reserved character is present, and
 * double any embedded quote.
 */
const esc = (v) => {
  const s = String(v);
  if (!/[,.():"\\]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
};

/** A Mongo regex becomes a case-insensitive contains. The app only ever uses
 *  `new RegExp(escapedUserInput, 'i')` for search boxes. */
function regexToPattern(re) {
  const source = re instanceof RegExp ? re.source : String(re);
  // Strip anchors and un-escape the characters escapeRe() added.
  const body = source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\(.)/g, '$1');
  return `%${body}%`;
}

/**
 * Mongoose accepts a populated document anywhere an id is expected and casts
 * it down to its `_id`. Application code is written against that behaviour —
 * `{ officeLocation: employee.officeLocation }` where officeLocation was
 * populated — and such a value arrives here as a plain object. Without this,
 * its keys are read as operators and the query dies with
 * `unsupported operator "_id"` instead of simply working.
 *
 * Operator objects (`{ $gte: … }`) never carry an `_id`, so there is no
 * ambiguity to resolve.
 */
function deref(value) {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof RegExp) &&
    value._id !== undefined
  ) {
    return value._id;
  }
  return value;
}

function applyLeaf(q, column, rawValue) {
  const value = deref(rawValue);
  if (value === null) return q.is(column, null);
  if (value instanceof RegExp) return q.ilike(column, regexToPattern(value));
  if (value instanceof Date) return q.eq(column, value.toISOString());

  if (typeof value === 'object' && !Array.isArray(value)) {
    let out = q;
    for (const [op, operand] of Object.entries(value)) {
      const v = operand instanceof Date ? operand.toISOString() : operand;
      switch (op) {
        case '$eq':  out = v === null ? out.is(column, null) : out.eq(column, v); break;
        case '$ne':  out = v === null ? out.not(column, 'is', null) : out.neq(column, v); break;
        case '$gt':  out = out.gt(column, v); break;
        case '$gte': out = out.gte(column, v); break;
        case '$lt':  out = out.lt(column, v); break;
        case '$lte': out = out.lte(column, v); break;
        case '$in':  out = out.in(column, v.map(deref)); break;
        case '$nin': out = out.not(column, 'in', `(${v.map(deref).join(',')})`); break;
        case '$regex': out = out.ilike(column, regexToPattern(v)); break;
        case '$exists':
          out = operand ? out.not(column, 'is', null) : out.is(column, null);
          break;
        default:
          throw new Error(
            `supabase filter: unsupported operator "${op}" on "${column}". ` +
              'Add it to filter.js rather than letting the condition be dropped.'
          );
      }
    }
    return out;
  }

  return q.eq(column, value);
}

/**
 * A field reference for one side of a condition.
 *
 * A dotted path addresses inside a jsonb column, so only the HEAD is mapped to
 * a column name — the remaining segments are jsonb keys, which are stored in
 * the application's own camelCase and must not be snake_cased. Running
 * toColumn() over the whole path produced `clock_in.selfie_storage_key`, which
 * PostgREST parses as column.operator.value and rejects.
 */
function fieldRef(model, field) {
  if (!field.includes('.')) return toColumn(model, field);
  const [head, ...rest] = field.split('.');
  // Intermediate steps stay jsonb (`->`); only the final one extracts text
  // (`->>`). Using `->>` throughout yields text where an object is needed and
  // the comparison silently never matches.
  const last = rest.pop();
  const path = rest.map((k) => `->${k}`).join('');
  return `${toColumn(model, head)}${path}->>${last}`;
}

/** One branch of an $or, rendered into PostgREST's or= string form. */
function branchToString(model, branch) {
  const parts = [];
  for (const [field, rawValue] of Object.entries(branch)) {
    const col = fieldRef(model, field);
    const value = deref(rawValue);

    if (value === null) { parts.push(`${col}.is.null`); continue; }
    if (value instanceof RegExp) { parts.push(`${col}.ilike.${esc(regexToPattern(value))}`); continue; }
    if (value instanceof Date) { parts.push(`${col}.eq.${esc(value.toISOString())}`); continue; }

    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [op, operand] of Object.entries(value)) {
        const v = operand instanceof Date ? operand.toISOString() : operand;
        const map = { $eq: 'eq', $ne: 'neq', $gt: 'gt', $gte: 'gte', $lt: 'lt', $lte: 'lte' };
        if (map[op]) parts.push(`${col}.${map[op]}.${esc(v)}`);
        else if (op === '$in') parts.push(`${col}.in.(${v.map(deref).map(esc).join(',')})`);
        else if (op === '$regex') parts.push(`${col}.ilike.${esc(regexToPattern(v))}`);
        else throw new Error(`supabase filter: unsupported operator "${op}" inside $or`);
      }
      continue;
    }

    parts.push(`${col}.eq.${esc(value)}`);
  }

  // Several keys in one branch mean AND within that branch.
  return parts.length > 1 ? `and(${parts.join(',')})` : parts[0];
}

/** Apply a whole filter object to a PostgREST query builder. */
function applyFilter(query, model, filter = {}) {
  let q = query;

  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or') {
      q = q.or(value.map((b) => branchToString(model, b)).join(','));
      continue;
    }
    if (key === '$and') {
      for (const sub of value) q = applyFilter(q, model, sub);
      continue;
    }
    if (key.startsWith('$')) {
      throw new Error(`supabase filter: unsupported top-level operator "${key}"`);
    }
    q = applyLeaf(q, fieldRef(model, key), value);
  }

  return q;
}

module.exports = { applyFilter, regexToPattern, fieldRef };
