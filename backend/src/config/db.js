'use strict';

const config = require('./env');

/**
 * Proves the database is reachable at boot.
 *
 * Checking here rather than on the first query means a bad key, a missing
 * schema or a paused project stops the server with a message that says what
 * to do, instead of surfacing as a 500 on the login page.
 */
async function connectDB() {
  const { verifyConnection } = require('../db/supabase/client');
  const { ok, error, counted } = await verifyConnection();
  if (!ok) throw new Error(`Supabase is not reachable: ${error}`);
  console.log(`[db] connected -> Supabase PostgreSQL (${counted} employees)`);
  return null;
}

/** PostgREST is stateless; there is no pool to drain. */
async function disconnectDB() {}

module.exports = { connectDB, disconnectDB };
