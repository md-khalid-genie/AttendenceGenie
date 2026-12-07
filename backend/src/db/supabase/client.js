'use strict';

const { createClient } = require('@supabase/supabase-js');
const config = require('../../config/env');

/**
 * One Supabase client for the whole process.
 *
 * The service role key is used because this is a trusted server talking to its
 * own database. It bypasses Row Level Security by design — the application's
 * access control is the Express role middleware, which is unchanged by the
 * migration. The key must never reach the frontend.
 */
let client = null;

function supabase() {
  if (client) return client;

  const { url, serviceRoleKey } = config.supabase;
  if (!url || !serviceRoleKey) {
    throw new Error(
      'DB_DRIVER=supabase but SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not both set. ' +
        'Get the service_role key from the Supabase dashboard under ' +
        'Project Settings -> API Keys, and put it in backend/.env.'
    );
  }

  client = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: 'public' },
  });
  return client;
}

/**
 * Translate a PostgREST error into the shape the existing error middleware
 * already understands, so controllers keep working untouched.
 *
 *   23505 unique_violation      -> Mongo's E11000 duplicate key (code 11000)
 *   23503 foreign_key_violation -> a bad reference, reported as a 400
 *   23514 check_violation       -> a failed enum/range, reported as validation
 */
function translateError(error, context = '') {
  if (!error) return null;

  const err = new Error(error.message || 'Database error');
  err.supabaseCode = error.code;
  err.details = error.details;
  err.context = context;

  if (error.code === '23505') {
    // The existing error handler keys off `code === 11000` and `keyPattern`.
    err.code = 11000;
    const m = /Key \((.+?)\)=/.exec(error.details || '');
    const cols = m ? m[1].split(', ') : [];
    err.keyPattern = Object.fromEntries(cols.map((c) => [c, 1]));
    // The handler's friendly message for a double punch looks for these two.
    if (cols.includes('employee_id') && cols.includes('date')) {
      err.keyPattern = { employee: 1, date: 1 };
    }
  } else if (error.code === '23503') {
    err.status = 400;
    err.code = 'INVALID_REFERENCE';
  } else if (error.code === '23514') {
    err.name = 'ValidationError';
    err.status = 422;
    err.errors = { [context || 'value']: { message: error.message } };
  }

  return err;
}

/** Throw on error, otherwise hand back the rows. */
function unwrap({ data, error }, context) {
  if (error) throw translateError(error, context);
  return data;
}

/**
 * The `role` claim inside a Supabase API key, or '' if it cannot be read.
 *
 * Pasting the anon key into SUPABASE_SERVICE_ROLE_KEY is the easy mistake to
 * make — both are JWTs from the same dashboard page and look alike. The anon
 * key authenticates fine and then fails every query, because RLS is
 * default-deny and 003_rls.sql revokes all grants from it. Reading the claim
 * turns that into a message that names the actual problem.
 *
 * This only inspects a key the operator put in .env; it verifies nothing.
 */
function keyRole(key) {
  try {
    const payload = key.split('.')[1];
    if (!payload) return '';
    const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
    return JSON.parse(json).role || '';
  } catch {
    return '';
  }
}

/**
 * A single cheap round trip, so a bad key, a paused project or a missing
 * schema is reported at boot with a message that says what to do, rather
 * than as a 500 the first time somebody tries to sign in.
 *
 * `head: true` means PostgREST sends no body, so a failure carries an empty
 * `message` — the HTTP status is what has to be read, not the message.
 */
async function verifyConnection() {
  let sb;
  try {
    sb = supabase();
  } catch (e) {
    return { ok: false, error: e.message };
  }

  let res;
  try {
    res = await sb.from('employees').select('id', { count: 'exact', head: true });
  } catch (e) {
    return {
      ok: false,
      error:
        `${config.supabase.url} could not be reached (${e.message}). Check the URL, ` +
        'your network, and that the project is not paused in the Supabase dashboard.',
    };
  }

  if (!res.error) return { ok: true, counted: res.count ?? 0 };

  const { status } = res;
  const role = keyRole(config.supabase.serviceRoleKey);

  // supabase-js returns a transport failure as an error rather than throwing,
  // so a wrong or paused project lands here, not in the catch above.
  if (/fetch failed|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|getaddrinfo/i.test(res.error.message)) {
    return {
      ok: false,
      error:
        `${config.supabase.url} could not be reached. Check SUPABASE_URL, your ` +
        'network, and that the project is not paused in the Supabase dashboard.',
    };
  }

  if (status === 401 || status === 403) {
    if (role && role !== 'service_role') {
      return {
        ok: false,
        error:
          `the key in SUPABASE_SERVICE_ROLE_KEY is a "${role}" key, not the ` +
          'service_role key. Row-level security is default-deny, so that key can ' +
          'read nothing. Copy the service_role (secret) key from Project Settings ' +
          '-> API Keys into backend/.env.',
      };
    }
    return {
      ok: false,
      error:
        'the key in SUPABASE_SERVICE_ROLE_KEY was rejected. Copy it again from ' +
        'Project Settings -> API Keys -> service_role (secret), and check it ' +
        'belongs to this project.',
    };
  }

  if (status === 404 || res.error.code === '42P01') {
    return {
      ok: false,
      error:
        'the schema is missing. Apply supabase/migrations/001_schema.sql, ' +
        '002_functions.sql, 003_rls.sql, 005_single_default_shift.sql and ' +
        '006_distinct_helpers.sql, then load the data with ' +
        '`node scripts/load-supabase.js`.',
    };
  }

  return {
    ok: false,
    error: res.error.message || `HTTP ${status} from ${config.supabase.url}`,
  };
}

module.exports = { supabase, translateError, unwrap, verifyConnection };
