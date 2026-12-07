'use strict';

const { schema, toColumn } = require('./schema');
const { applyFilter } = require('./filter');
const { supabase, unwrap, translateError } = require('./client');
const { makeDocument, mapRow, toInsertRow, toDbField } = require('./document');

/**
 * Columns whose DISTINCT is computed in SQL (supabase/migrations/006).
 * Anything absent falls back to paging through the rows.
 */
const DISTINCT_RPC = {
  'AuditLog.action': 'audit_log_actions',
  'Employee.department': 'employee_departments',
};

/**
 * Mongoose models, reimplemented over PostgREST.
 *
 * Only what the thirteen controllers actually call is here. Anything that
 * cannot be expressed as a PostgREST request — aggregation pipelines, upserts
 * with $setOnInsert, bulkWrite — throws and names the SQL function in
 * supabase/migrations/002_functions.sql that replaced it, because a half
 * translation would be worse than a loud failure.
 */

/** PostgREST pages with a Range header, so an open-ended skip needs a ceiling. */
// Hard stop on an unbounded find(), so a runaway query fails loudly on
// memory rather than paging through a table of any size.
const RANGE_CEILING = 100000;
// One PostgREST page. Must not exceed the project's db-max-rows, or the
// short-page check below would end the loop early.
const PAGE_SIZE = 1000;

const RPC_NOTE = 'see supabase/migrations/002_functions.sql';

// ── projection ───────────────────────────────────────────────────────────

function parseSelect(selectStr) {
  const include = [];
  const exclude = [];
  const plus = [];
  for (const token of String(selectStr).split(/[\s,]+/).filter(Boolean)) {
    if (token.startsWith('+')) plus.push(token.slice(1));
    else if (token.startsWith('-')) exclude.push(token.slice(1));
    else include.push(token);
  }
  return { include, exclude, plus };
}

/** Split a projection path into its column and, for jsonb, the path inside it. */
function splitPath(modelName, path) {
  const [head, ...rest] = path.split('.');
  if (rest.length === 0) return { field: head };
  if (!(schema[modelName].json || []).includes(head)) {
    throw new Error(
      `supabase select: "${modelName}.${path}" projects inside "${head}", ` +
        'which is not a jsonb column. Add it to schema.js `json` or select the whole column.'
    );
  }
  return { field: head, sub: rest.join('.') };
}

function normalisePopulate(arg, select) {
  const out = {};
  if (!arg) return out;
  const add = (item) => {
    if (typeof item === 'string') {
      out[item] = { select: select || null, populate: null };
      return;
    }
    if (!item?.path) throw new Error('supabase populate: a populate object needs a `path`');
    out[item.path] = { select: item.select || null, populate: item.populate || null };
  };
  if (Array.isArray(arg)) arg.forEach(add);
  else add(arg);
  return out;
}

function buildEmbed(modelName, path, spec, lean) {
  if (path.includes('.')) {
    throw new Error(
      `supabase populate: "${modelName}.${path}" populates a path inside a jsonb ` +
        'column, which PostgREST cannot embed through. Declare the ref in schema.js ' +
        'and hydrate it with a second query, or drop the populate.'
    );
  }

  const target = (schema[modelName].refs || {})[path];
  if (!target) {
    throw new Error(
      `supabase populate: "${modelName}.${path}" is not declared in schema.js refs, ` +
        'so its target table is unknown.'
    );
  }

  const inner = buildProjection(target, {
    select: spec.select,
    populate: normalisePopulate(spec.populate),
    lean,
  });

  // The hint after `!` is the foreign-key column: employees, attendance and
  // qr_codes each have two FKs into `users`, and users points back at
  // employees, so an unhinted embed is ambiguous and PostgREST refuses it.
  const alias = `pop_${path}`;
  return {
    alias,
    fragment: `${alias}:${schema[target].table}!${toColumn(modelName, path)}(${inner.select})`,
    embed: {
      field: path,
      model: target,
      lean,
      opts: {
        keepHidden: inner.keepHidden,
        embeds: inner.embeds,
        prune: inner.prune,
        omit: inner.omit,
      },
    },
  };
}

/**
 * Turn a chain's .select()/.populate() into a PostgREST select string plus the
 * post-processing the row mapper needs.
 */
function buildProjection(modelName, ops) {
  const def = schema[modelName];
  const hidden = new Set(def.hidden || []);
  const columns = new Set();
  const keepHidden = [];
  const prune = {};
  const omit = [];
  const embeds = {};
  const fragments = [];

  const { include, exclude, plus } = ops.select
    ? parseSelect(ops.select)
    : { include: [], exclude: [], plus: [] };

  // With no inclusive projection the request is `*`: PostgREST has no "every
  // column except these", and schema.js lists no full column set, so an
  // exclusion is applied by the row mapper instead.
  let all = include.length === 0;

  if (!all) columns.add('id');
  for (const path of include) {
    const { field, sub } = splitPath(modelName, path);
    columns.add(toColumn(modelName, field));
    if (sub) {
      prune[field] = prune[field] || { pick: [], omit: [] };
      prune[field].pick.push(sub);
    }
  }

  for (const path of exclude) {
    const { field, sub } = splitPath(modelName, path);
    if (sub) {
      prune[field] = prune[field] || { pick: [], omit: [] };
      prune[field].omit.push(sub);
      if (!all) columns.add(toColumn(modelName, field));
    } else if (all) {
      omit.push(field);
    } else {
      columns.delete(toColumn(modelName, field));
    }
  }

  for (const path of plus) {
    const column = toColumn(modelName, path);
    if (hidden.has(column)) keepHidden.push(column);
    if (!all) columns.add(column);
  }

  for (const [path, spec] of Object.entries(ops.populate || {})) {
    const built = buildEmbed(modelName, path, spec, ops.lean);
    fragments.push(built.fragment);
    embeds[built.alias] = built.embed;
    // The embedded object replaces the id, exactly as Mongoose does.
    if (!all) columns.delete(toColumn(modelName, path));
  }

  const select = [...(all ? ['*'] : columns), ...fragments].join(',');
  return { select, embeds, prune, keepHidden, omit };
}

function sortColumn(modelName, key) {
  if (!key.includes('.')) return toColumn(modelName, key);

  const { field, sub } = splitPath(modelName, key);
  // `->>` compares as text; the stored punch timestamps are ISO-8601 in UTC,
  // so text order and chronological order are the same.
  return `${toColumn(modelName, field)}->>${sub.split('.').join('->>')}`;
}

function sortSpecs(modelName, arg) {
  const specs = [];
  if (!arg) return specs;

  if (typeof arg === 'string') {
    for (const token of arg.split(/[\s,]+/).filter(Boolean)) {
      specs.push({
        column: sortColumn(modelName, token.replace(/^-/, '')),
        ascending: !token.startsWith('-'),
      });
    }
    return specs;
  }

  for (const [key, direction] of Object.entries(arg)) {
    specs.push({
      column: sortColumn(modelName, key),
      ascending: !(direction === -1 || direction === 'desc' || direction === 'descending'),
    });
  }
  return specs;
}

// ── queries ──────────────────────────────────────────────────────────────

/**
 * A thenable, so `await Model.find(...)` works, with the chain methods the
 * controllers use returning `this`.
 */
class Query {
  constructor(modelName, kind, filter) {
    this.modelName = modelName;
    this.kind = kind;
    this.filter = filter || {};
    this.ops = { select: null, sort: [], skip: null, limit: null, populate: {}, lean: false };
    this.empty = false;
  }

  select(fields) {
    this.ops.select = this.ops.select ? `${this.ops.select} ${fields}` : fields;
    return this;
  }

  sort(arg) {
    this.ops.sort = this.ops.sort.concat(sortSpecs(this.modelName, arg));
    return this;
  }

  skip(n) {
    this.ops.skip = Number(n) || 0;
    return this;
  }

  limit(n) {
    this.ops.limit = Number(n);
    return this;
  }

  populate(arg, select) {
    Object.assign(this.ops.populate, normalisePopulate(arg, select));
    return this;
  }

  lean() {
    this.ops.lean = true;
    return this;
  }

  async exec() {
    // Mongoose answers findById(null) without touching the database.
    if (this.empty) return this.kind === 'find' ? [] : null;

    const projection = buildProjection(this.modelName, this.ops);
    const context = `${this.modelName}.${this.kind}`;

    // A fresh builder per request: the same one is never awaited twice.
    const query = () => {
      let q = supabase().from(schema[this.modelName].table).select(projection.select);
      q = applyFilter(q, this.modelName, this.filter);
      for (const spec of this.ops.sort) {
        q = q.order(spec.column, { ascending: spec.ascending });
      }
      return q;
    };

    // Supabase caps a PostgREST response at the project's `db-max-rows`
    // (1000 by default), and asking for a wider range does not lift it. A
    // Mongoose find() with no limit is unbounded, so an uncapped query is
    // paged to the end instead of quietly returning the first page —
    // otherwise a month of attendance would start losing rows the moment the
    // table outgrew the cap.
    //
    // PAGE_SIZE is kept equal to Supabase's default db-max-rows so a full
    // page means "the server stopped at its cap, ask for more" and a short
    // page means "that was the last of them". A query that asks for its own
    // limit is left alone: the caller already bounded it.
    let rows;
    if (this.kind !== 'find') {
      rows = unwrap(await query().limit(1), context) || [];
    } else if (this.ops.limit != null) {
      const from = this.ops.skip ?? 0;
      rows = unwrap(await query().range(from, from + this.ops.limit - 1), context) || [];
    } else {
      const start = this.ops.skip ?? 0;
      rows = unwrap(await query().range(start, start + PAGE_SIZE - 1), context) || [];

      while (rows.length % PAGE_SIZE === 0 && rows.length > 0) {
        if (rows.length >= RANGE_CEILING) {
          throw new Error(
            `supabase: ${context} returned more than ${RANGE_CEILING} rows. ` +
              'Add .limit() — this query is not safe to load whole.'
          );
        }
        const from = start + rows.length;
        const page = unwrap(await query().range(from, from + PAGE_SIZE - 1), context) || [];
        if (!page.length) break;
        rows.push(...page);
      }
    }
    const opts = {
      keepHidden: projection.keepHidden,
      embeds: projection.embeds,
      prune: projection.prune,
      omit: projection.omit,
    };
    const build = (row) =>
      this.ops.lean
        ? mapRow(this.modelName, row, opts)
        : makeDocument(this.modelName, row, opts);

    if (this.kind === 'find') return rows.map(build);
    return rows.length ? build(rows[0]) : null;
  }

  then(onFulfilled, onRejected) {
    return this.exec().then(onFulfilled, onRejected);
  }

  catch(onRejected) {
    return this.exec().catch(onRejected);
  }

  finally(onFinally) {
    return this.exec().finally(onFinally);
  }
}

// ── updates ──────────────────────────────────────────────────────────────

function parseUpdate(modelName, update = {}) {
  const set = {};
  const inc = {};
  const push = {};

  const assign = (target, field, value) => {
    if (field.includes('.')) {
      throw new Error(
        `supabase update: "${modelName}.${field}" writes inside a jsonb column; ` +
          'read the column, change it and write the whole value back.'
      );
    }
    target[toColumn(modelName, field)] = value;
  };

  for (const [key, value] of Object.entries(update)) {
    if (!key.startsWith('$')) {
      assign(set, key, toDbField(modelName, key, value));
      continue;
    }
    switch (key) {
      case '$set':
        for (const [f, v] of Object.entries(value)) assign(set, f, toDbField(modelName, f, v));
        break;
      case '$inc':
        for (const [f, v] of Object.entries(value)) assign(inc, f, Number(v));
        break;
      case '$push':
        for (const [f, v] of Object.entries(value)) {
          assign(push, f, v && v.$each ? v.$each : [v]);
        }
        break;
      case '$setOnInsert':
        throw new Error(
          `supabase update: $setOnInsert on ${modelName} is an upsert. Call the ` +
            `attendance_clock_in / mark_leave_days function instead (${RPC_NOTE}).`
        );
      default:
        throw new Error(
          `supabase update: unsupported operator "${key}" on ${modelName}. ` +
            'Add it to model.js rather than letting the change be dropped.'
        );
    }
  }

  return { set, inc, push };
}

/**
 * $inc and $push have no PostgREST form (`col = col + 1`, jsonb append), so
 * they are read-then-written here. Two concurrent writers can therefore lose
 * one increment or one array element; record_qr_usage() in 002_functions.sql
 * is the atomic version for the one caller where that race matters.
 */
async function readModifyWrite(modelName, filter, ops, context) {
  const table = schema[modelName].table;
  const touched = [...Object.keys(ops.inc), ...Object.keys(ops.push)];
  const rows =
    unwrap(
      await applyFilter(
        supabase().from(table).select(['id', ...touched].join(',')),
        modelName,
        filter
      ),
      context
    ) || [];

  let modifiedCount = 0;
  for (const row of rows) {
    const patch = { ...ops.set };
    for (const [column, by] of Object.entries(ops.inc)) {
      patch[column] = Number(row[column] || 0) + by;
    }
    for (const [column, values] of Object.entries(ops.push)) {
      patch[column] = [...(row[column] || []), ...values];
    }
    const written = unwrap(
      await supabase().from(table).update(patch).eq('id', row.id).select('id'),
      context
    );
    modifiedCount += (written || []).length;
  }

  return { acknowledged: true, matchedCount: rows.length, modifiedCount };
}

/** The id of the first row matching `filter`, or null. */
async function firstId(modelName, filter, context) {
  const rows =
    unwrap(
      await applyFilter(
        supabase().from(schema[modelName].table).select('id'),
        modelName,
        filter
      ).limit(1),
      context
    ) || [];
  return rows.length ? rows[0].id : null;
}

// ── the model ────────────────────────────────────────────────────────────

/** Enum exports the Mongoose model files hang off module.exports. */
const CONSTANTS = {
  User: { ROLES: ['super_admin', 'hr_admin', 'employee'] },
  QrCode: { PURPOSES: ['clock_in', 'clock_out', 'both'] },
  Attendance: {
    ATTENDANCE_STATUSES: ['present', 'late', 'half_day', 'absent', 'on_leave'],
    VERIFICATION_STATUSES: ['verified', 'pending_review', 'failed', 'rejected'],
    BACKGROUND_STATUSES: ['verified', 'pending_review', 'failed', 'skipped'],
    LOCATION_STATUSES: ['verified', 'outside_geofence', 'imprecise', 'unavailable'],
  },
  LeaveRequest: {
    LEAVE_TYPES: ['casual', 'sick', 'earned', 'unpaid', 'comp_off', 'maternity'],
    LEAVE_STATUSES: ['pending', 'approved', 'rejected', 'cancelled'],
  },
  AttendanceCorrection: { CORRECTION_STATUSES: ['pending', 'approved', 'rejected'] },
};

/** Schema statics from the Mongoose models. */
const STATICS = {
  OtpVerification: {
    hashOtp: (otp) => require('bcryptjs').hash(String(otp), 8),
  },
};

function makeModel(modelName) {
  const def = schema[modelName];
  if (!def) throw new Error(`supabase model: unknown model "${modelName}"`);

  const table = def.table;
  const ctx = (op) => `${modelName}.${op}`;

  /** `new Model({...})` builds an unsaved document; .save() inserts it. */
  function Model(fields) {
    return makeDocument(modelName, fields || {}, { fromFields: true });
  }

  const statics = {
    modelName,

    find(filter) {
      return new Query(modelName, 'find', filter);
    },

    findOne(filter) {
      return new Query(modelName, 'findOne', filter);
    },

    findById(id) {
      const q = new Query(modelName, 'findById', { _id: id == null ? null : String(id) });
      if (id == null) q.empty = true;
      return q;
    },

    async create(input) {
      const many = Array.isArray(input);
      const rows = [];
      for (const fields of many ? input : [input]) {
        rows.push(await toInsertRow(modelName, fields));
      }

      const inserted = unwrap(
        await supabase().from(table).insert(rows).select('*'),
        ctx('create')
      );

      // Mongoose hands back the document you passed, select:false fields
      // included, so the hidden columns stay readable on this one object.
      const docs = inserted.map((row) =>
        makeDocument(modelName, row, { keepHidden: def.hidden || [] })
      );
      return many ? docs : docs[0];
    },

    async updateOne(filter, update) {
      const ops = parseUpdate(modelName, update);
      const id = await firstId(modelName, filter, ctx('updateOne'));
      if (!id) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };

      // Narrowed to the one row Mongo would have touched, but the rest of the
      // filter is kept on the statement so its conditions are still checked
      // at write time rather than at read time.
      const scoped = { ...filter, _id: id };
      if (Object.keys(ops.inc).length || Object.keys(ops.push).length) {
        return readModifyWrite(modelName, scoped, ops, ctx('updateOne'));
      }

      const rows = unwrap(
        await applyFilter(
          supabase().from(table).update(ops.set),
          modelName,
          scoped
        ).select('id'),
        ctx('updateOne')
      );
      return {
        acknowledged: true,
        matchedCount: rows.length,
        modifiedCount: rows.length,
      };
    },

    async updateMany(filter, update) {
      const ops = parseUpdate(modelName, update);
      if (Object.keys(ops.inc).length || Object.keys(ops.push).length) {
        return readModifyWrite(modelName, filter, ops, ctx('updateMany'));
      }

      const rows = unwrap(
        await applyFilter(
          supabase().from(table).update(ops.set),
          modelName,
          filter
        ).select('id'),
        ctx('updateMany')
      );
      return {
        acknowledged: true,
        matchedCount: rows.length,
        modifiedCount: rows.length,
      };
    },

    async findOneAndUpdate(filter, update, opts = {}) {
      if (opts.upsert) {
        throw new Error(
          `supabase findOneAndUpdate: upsert on ${modelName} is not supported here. ` +
            'Use attendance_clock_in() for a clock-in, attendance_clock_out() for a ' +
            `clock-out and mark_leave_days() for leave (${RPC_NOTE}).`
        );
      }

      const ops = parseUpdate(modelName, update);
      const context = ctx('findOneAndUpdate');

      let scoped = filter;
      if (!('_id' in filter)) {
        const id = await firstId(modelName, filter, context);
        if (!id) return null;
        scoped = { ...filter, _id: id };
      }

      // Returning the pre-image needs a read first; every caller in this
      // application passes { new: true }, which does not.
      const before = opts.new
        ? null
        : await new Query(modelName, 'findOne', scoped).exec();

      let row;
      if (Object.keys(ops.inc).length || Object.keys(ops.push).length) {
        const result = await readModifyWrite(modelName, scoped, ops, context);
        if (!result.matchedCount) return null;
        row = null;
      } else {
        const rows = unwrap(
          await applyFilter(
            supabase().from(table).update(ops.set),
            modelName,
            scoped
          ).select('*'),
          context
        );
        // No row means the conditions in the filter no longer held — that is
        // how the callers detect a lost race, so it must stay null.
        if (!rows.length) return null;
        [row] = rows;
      }

      if (!opts.new) return before;
      return row
        ? makeDocument(modelName, row)
        : new Query(modelName, 'findOne', scoped).exec();
    },

    findByIdAndUpdate(id, update, opts = {}) {
      if (id == null) return Promise.resolve(null);
      return statics.findOneAndUpdate({ _id: String(id) }, update, opts);
    },

    async findByIdAndDelete(id) {
      if (id == null) return null;
      const doc = await new Query(modelName, 'findById', { _id: String(id) }).exec();
      if (!doc) return null;
      unwrap(
        await supabase().from(table).delete().eq('id', doc._id).select('id'),
        ctx('findByIdAndDelete')
      );
      return doc;
    },

    async deleteOne(filter) {
      const id = await firstId(modelName, filter, ctx('deleteOne'));
      if (!id) return { acknowledged: true, deletedCount: 0 };
      const rows = unwrap(
        await supabase().from(table).delete().eq('id', id).select('id'),
        ctx('deleteOne')
      );
      return { acknowledged: true, deletedCount: (rows || []).length };
    },

    async deleteMany(filter) {
      const rows = unwrap(
        await applyFilter(supabase().from(table).delete(), modelName, filter).select('id'),
        ctx('deleteMany')
      );
      return { acknowledged: true, deletedCount: (rows || []).length };
    },

    async countDocuments(filter) {
      const { count, error } = await applyFilter(
        supabase().from(table).select('*', { count: 'exact', head: true }),
        modelName,
        filter
      );
      if (error) throw translateError(error, ctx('countDocuments'));
      return count || 0;
    },

    async exists(filter) {
      const id = await firstId(modelName, filter, ctx('exists'));
      return id ? { _id: String(id) } : null;
    },

    /**
     * PostgREST caps a plain select at 1000 rows, so computing DISTINCT from
     * the returned rows silently truncates the answer on any table past that
     * size. Unfiltered calls therefore go to a SQL function, and filtered
     * ones page through every row rather than trusting the first page.
     */
    async distinct(field, filter) {
      const column = toColumn(modelName, field);
      const rpc = DISTINCT_RPC[`${modelName}.${field}`];

      if (rpc && (!filter || Object.keys(filter).length === 0)) {
        const values = unwrap(await supabase().rpc(rpc), ctx('distinct')) || [];
        return values.map((v) => (v && typeof v === 'object' ? Object.values(v)[0] : v));
      }

      const seen = new Set();
      for (let from = 0; from < RANGE_CEILING; from += PAGE_SIZE) {
        const rows =
          unwrap(
            await applyFilter(
              supabase().from(table).select(column).range(from, from + PAGE_SIZE - 1),
              modelName,
              filter
            ),
            ctx('distinct')
          ) || [];
        for (const row of rows) seen.add(row[column]);
        if (rows.length < PAGE_SIZE) break;
      }
      return [...seen];
    },

    aggregate() {
      throw new Error(
        `supabase: ${modelName}.aggregate() is gone. The pipelines now live in SQL — ` +
          'call monthTotals, trendByDate, byDepartment, attendanceReport or ' +
          `employeeCounts from src/db/aggregates.js (${RPC_NOTE}).`
      );
    },

    bulkWrite() {
      throw new Error(
        `supabase: ${modelName}.bulkWrite() is not supported. The one caller marks ` +
          `leave days; call mark_leave_days() instead (${RPC_NOTE}).`
      );
    },
  };

  Object.assign(Model, statics, STATICS[modelName] || {}, CONSTANTS[modelName] || {});
  return Model;
}

module.exports = { makeModel, Query };
