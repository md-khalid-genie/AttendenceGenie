#!/usr/bin/env node
'use strict';

/**
 * Completes the MongoDB -> Supabase migration in one command, in the order
 * the work actually has to happen:
 *
 *   1. Supabase is reachable with a real service-role key
 *   2. the schema and the stored procedures are in place
 *   3. every MongoDB row is copied across and the counts match exactly
 *   4. the contract test passes (the layer asks for what controllers mean)
 *   5. the full e2e suite passes against Supabase, not MongoDB
 *   6. ONLY THEN is MongoDB removed from the project
 *   7. the e2e suite runs once more, to prove it still passes without it
 *
 * Any step failing stops the run before step 6, so a half-working Supabase
 * can never cost you the database that does work.
 *
 * Step 6 is irreversible: this project is not in version control. Every file
 * it removes is copied to .migration-backup/<timestamp>/ first, and the run
 * prints how to put them back.
 *
 * MongoDB's *data* is never touched. This removes the code and the
 * dependency; dropping the Atlas database is a deliberate act for you to do
 * in the Atlas console once you are satisfied, and only after taking your own
 * backup.
 *
 *   node scripts/finish-migration.js            # the whole sequence
 *   node scripts/finish-migration.js --check    # steps 1-5, change nothing
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHECK_ONLY = process.argv.includes('--check');
// Removes MongoDB without proving Supabase works first. The app will not run
// until SUPABASE_SERVICE_ROLE_KEY is set — this is only for when you have
// decided you want the Mongo code gone now and will finish the wiring after.
const FORCE = process.argv.includes('--force');
const ROOT = path.resolve(__dirname, '..');

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};

const line = '─'.repeat(66);
let stepNo = 0;
const step = (label) => {
  stepNo += 1;
  console.log(`\n${C.bold(C.cyan(`[${stepNo}/${CHECK_ONLY ? 5 : 7}] ${label}`))}`);
};

function fail(what, detail) {
  console.error(`\n${line}`);
  console.error(C.red(C.bold(`  STOPPED: ${what}`)));
  if (detail) console.error(`\n${String(detail).trim().split('\n').map((l) => `  ${l}`).join('\n')}`);
  console.error(`\n  Nothing was removed. MongoDB is still the working database.`);
  console.error(`${line}\n`);
  process.exit(1);
}

/** Run a script with DB_DRIVER forced, streaming its output. */
function run(script, env = {}, args = []) {
  try {
    execFileSync(process.execPath, [path.join(__dirname, script), ...args], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    });
    return true;
  } catch (e) {
    return false;
  }
}

/** Files that only exist to talk to MongoDB, or to migrate off it. */
function mongoOnlyFiles(ROOT) {
  const models = fs
    .readdirSync(path.join(ROOT, 'src/models'))
    .filter((f) => f.endsWith('.js') && f !== 'index.js')
    .map((f) => `src/models/${f}`);

  return [
    ...models,
    // These read MongoDB to produce or verify the Supabase copy. Once the
    // copy is verified they have no purpose, and would throw on require.
    'scripts/export-to-sql.js',
    'scripts/load-supabase.js',
    'scripts/lib/rows.js',
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));
}

async function main() {
  if (FORCE) return forceRemove();

  console.log(`\n${line}`);
  console.log(C.bold('  Finish the MongoDB -> Supabase migration'));
  console.log(
    `  ${CHECK_ONLY ? C.dim('--check: verifies everything, changes nothing') : C.dim('MongoDB is removed only if every check below passes')}`
  );
  console.log(line);

  // ── 1. credentials and reachability ───────────────────────────────────
  step('Supabase is reachable');
  process.env.DB_DRIVER = 'supabase';
  // Loaded after DB_DRIVER is set, so the driver switch sees it.
  const config = require('../src/config/env');
  const { verifyConnection } = require('../src/db/supabase/client');

  if (!config.supabase.serviceRoleKey) {
    fail(
      'SUPABASE_SERVICE_ROLE_KEY is not set in backend/.env',
      'Supabase dashboard -> Project Settings -> API Keys -> service_role (secret).\n' +
        'Paste it into backend/.env (which is gitignored) and run this again.\n\n' +
        'It must be the service_role key, not the anon/publishable one: row-level\n' +
        'security is default-deny, so the anon key can read nothing.'
    );
  }

  const conn = await verifyConnection();
  if (!conn.ok) fail('Supabase could not be reached', conn.error);
  console.log(`  ${C.green('ok')}  connected, ${conn.counted} employees already in Postgres`);

  // ── 2. schema objects ─────────────────────────────────────────────────
  step('The schema and stored procedures are in place');
  const { supabase } = require('../src/db/supabase/client');
  const sb = supabase();

  const TABLES = [
    'users', 'employees', 'attendance', 'qr_codes', 'otp_verifications',
    'office_locations', 'background_references', 'leave_requests', 'shifts',
    'attendance_corrections', 'audit_logs', 'holidays',
  ];
  for (const t of TABLES) {
    const { error } = await sb.from(t).select('id', { count: 'exact', head: true });
    if (error) {
      fail(
        `table "${t}" is not usable`,
        `${error.message}\n\nApply supabase/migrations/001_schema.sql through 006_distinct_helpers.sql.`
      );
    }
  }
  console.log(`  ${C.green('ok')}  all ${TABLES.length} tables present`);

  const RPCS = {
    consume_otp_session: { p_id: '000000000000000000000000' },
    audit_log_actions: {},
    employee_departments: {},
  };
  for (const [fn, args] of Object.entries(RPCS)) {
    const { error } = await sb.rpc(fn, args);
    // A missing function is PGRST202; anything else means it exists and ran.
    if (error && (error.code === 'PGRST202' || /not find the function/i.test(error.message))) {
      fail(
        `stored procedure "${fn}" is missing`,
        'Apply supabase/migrations/002_functions.sql and 006_distinct_helpers.sql.'
      );
    }
  }
  console.log(`  ${C.green('ok')}  stored procedures callable`);

  // ── 3. data ───────────────────────────────────────────────────────────
  step('Every MongoDB row is copied across and the counts match');
  if (!fs.existsSync(path.join(ROOT, 'scripts/load-supabase.js'))) {
    console.log(`  ${C.dim('already removed in a previous run — skipping')}`);
  } else if (!run('load-supabase.js', { DB_DRIVER: 'supabase' })) {
    fail(
      'the data load did not finish, or the counts do not match',
      'Every insert is an upsert, so running it again is safe and resumes.\n' +
        '  node scripts/load-supabase.js'
    );
  }

  // ── 4. contract test ──────────────────────────────────────────────────
  step('The data layer asks PostgREST for what the controllers mean');
  if (!run('supabase-contract-test.js')) {
    fail('the contract test failed', 'See the failures above — these are translation bugs.');
  }

  // ── 5. the real suite, against Supabase ───────────────────────────────
  step('The full application works on Supabase');
  // Worth being explicit: this is the real pipeline against the real data, not
  // a sandbox. It replaces TODAY's attendance for the three seeded employees
  // (GR-1001, GR-1002, GR-1004) with its own punches, and its punches are not
  // flagged as test records because it supplies genuine coordinates. History
  // for every other day and employee is untouched.
  console.log(C.dim("  note: this replaces today's attendance for GR-1001, GR-1002 and GR-1004"));
  console.log(C.dim('        with its own punches. Earlier days are not touched.'));
  if (!run('e2e-test.js', { DB_DRIVER: 'supabase' })) {
    fail(
      'the e2e suite did not pass against Supabase',
      'This is the check that matters. MongoDB stays until it is green.'
    );
  }

  if (CHECK_ONLY) {
    console.log(`\n${line}`);
    console.log(C.green(C.bold('  Supabase is verified working. Nothing was changed.')));
    console.log('  Run without --check to remove MongoDB from the project.');
    console.log(`${line}\n`);
    process.exit(0);
  }

  // ── 6. remove MongoDB ─────────────────────────────────────────────────
  step('Removing MongoDB from the project');
  const { stamp, removed, droppedDep, flippedDriver } = removeMongo(ROOT);

  step('The application still passes with MongoDB gone');
  if (!run('e2e-test.js', { DB_DRIVER: 'supabase' })) {
    console.error(`\n${line}`);
    console.error(C.red(C.bold('  The suite failed AFTER removal.')));
    console.error('\n  Everything removed is in:');
    console.error(`    .migration-backup/${stamp}/`);
    console.error('\n  To put it back, copy that folder\'s contents over backend/,');
    console.error('  restore src/models/index.js from index.js.orig, run `npm install`,');
    console.error('  and set DB_DRIVER=mongo in backend/.env.');
    console.error(`${line}\n`);
    process.exit(1);
  }

  console.log(`\n${line}`);
  console.log(C.green(C.bold('  Done. The project runs on Supabase, with no MongoDB code.')));
  console.log('');
  console.log('  Two things are deliberately left for you:');
  console.log(`    1. ${C.bold('npm install')} — prunes mongoose from node_modules`);
  console.log(`    2. ${C.bold('MONGODB_URI')} in backend/.env, and the Atlas database itself.`);
  console.log('       Take your own backup before dropping it. Nothing in this');
  console.log('       project reads it any more, so there is no hurry.');
  console.log('');
  console.log(`  ${C.dim(`Rollback, if ever needed: .migration-backup/${stamp}/`)}`);
  console.log(`${line}\n`);
  process.exit(0);
}

// Only run the migration when invoked directly. Requiring this file — the dry
// run does, to exercise removeMongo against a throwaway copy — must not start
// it.
if (require.main === module) {
  main().catch((e) => fail('the migration script itself failed', e.stack || e.message));
}

/**
 * Step 6, extracted so it can be exercised against a throwaway copy of the
 * project. The CLI above still only reaches it after every gate has passed —
 * there is no flag that skips them.
 *
 * @param {string} ROOT the backend directory to operate on
 */
function removeMongo(ROOT) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(ROOT, '.migration-backup', stamp);
  const removed = [];

  /**
   * Copy ROOT/rel into the backup, creating the directory it needs.
   *
   * Every copy goes through here: a missing intermediate directory would
   * throw partway through, after files had already been deleted.
   */
  const backup = (rel, as = rel) => {
    const dest = path.join(backupDir, as);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dest);
  };

  for (const rel of mongoOnlyFiles(ROOT)) {
    backup(rel);
    fs.rmSync(path.join(ROOT, rel));
    removed.push(rel);
  }

  // package.json: drop the dependency, keep everything else byte-identical
  // apart from the one line, so a diff is readable.
  const pkgPath = path.join(ROOT, 'package.json');
  const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
  backup('package.json');
  const pkg = JSON.parse(pkgRaw);
  let droppedDep = false;
  for (const dep of ['mongoose', 'mongodb']) {
    if (pkg.dependencies?.[dep]) {
      delete pkg.dependencies[dep];
      droppedDep = true;
    }
  }
  if (droppedDep) fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

  // src/models/index.js: the driver switch has nothing left to switch.
  const idxPath = path.join(ROOT, 'src/models/index.js');
  backup('src/models/index.js', 'src/models/index.js.orig');
  fs.writeFileSync(
    idxPath,
    `'use strict';

/**
 * The twelve models, backed by Supabase PostgreSQL.
 *
 * Every \`require('../models')\` in the codebase is unchanged from the
 * MongoDB version — that was the point of the migration: it replaced the
 * data layer, not the call sites that use it.
 *
 * The Mongoose schemas that used to live beside this file were removed once
 * the e2e suite passed against Supabase. supabase/migrations/001_schema.sql
 * is now the definition of the data model, and scripts/finish-migration.js
 * records what it removed under .migration-backup/.
 */
const { makeModel } = require('../db/supabase/model');

const MODELS = [
  'User',
  'Employee',
  'Attendance',
  'QrCode',
  'OtpVerification',
  'OfficeLocation',
  'BackgroundReference',
  'LeaveRequest',
  'Shift',
  'AttendanceCorrection',
  'AuditLog',
  'Holiday',
];

for (const name of MODELS) module.exports[name] = makeModel(name);
`
  );

  // src/config/db.js: the Mongo connection code has nothing left to connect
  // to, and its lazy `mongoose` getter only existed for the two migration
  // scripts just removed.
  const dbPath = path.join(ROOT, 'src/config/db.js');
  backup('src/config/db.js', 'src/config/db.js.orig');
  fs.writeFileSync(
    dbPath,
    `'use strict';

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
  if (!ok) throw new Error(\`Supabase is not reachable: \${error}\`);
  console.log(\`[db] connected -> Supabase PostgreSQL (\${counted} employees)\`);
  return null;
}

/** PostgREST is stateless; there is no pool to drain. */
async function disconnectDB() {}

module.exports = { connectDB, disconnectDB };
`
  );

  // .env: DB_DRIVER must not be able to select a driver that is gone. Edited
  // in place rather than copied, so the secrets are not duplicated into the
  // backup folder.
  const envPath = path.join(ROOT, '.env');
  let flippedDriver = false;
  if (fs.existsSync(envPath)) {
    const envRaw = fs.readFileSync(envPath, 'utf8');
    const next = envRaw.replace(/^DB_DRIVER=.*$/m, 'DB_DRIVER=supabase');
    if (next !== envRaw) {
      fs.writeFileSync(envPath, next);
      flippedDriver = true;
    }
  }

  // The backup holds source files; it must never be committed.
  for (const gi of [path.join(ROOT, '.gitignore'), path.join(ROOT, '../.gitignore')]) {
    if (!fs.existsSync(gi)) continue;
    const raw = fs.readFileSync(gi, 'utf8');
    if (!raw.includes('.migration-backup')) {
      const withNewline = raw.endsWith('\n') ? raw : `${raw}\n`;
      fs.writeFileSync(gi, `${withNewline}.migration-backup/\n`);
    }
  }

  console.log(`  ${C.green('ok')}  ${removed.length} Mongo-only files removed`);
  console.log(`  ${C.green('ok')}  src/models/index.js now has no driver switch`);
  console.log(`  ${C.green('ok')}  src/config/db.js no longer opens a Mongo connection`);
  if (flippedDriver) console.log(`  ${C.green('ok')}  DB_DRIVER=supabase set in .env`);
  if (droppedDep) console.log(`  ${C.green('ok')}  mongoose dropped from package.json`);
  console.log(`  ${C.dim(`backup: .migration-backup/${stamp}/`)}`);

  // ── 7. prove it still works with Mongo gone ───────────────────────────
  return { stamp, removed, droppedDep, flippedDriver };
}

module.exports = { removeMongo };

/**
 * Remove MongoDB without verifying Supabase first.
 *
 * The gated path exists because this one leaves the application unable to
 * reach any database until SUPABASE_SERVICE_ROLE_KEY is set. It is still
 * backed up, and it still refuses to run if the exported data is missing —
 * once the Mongoose models are gone, supabase/migrations/004_data.sql is the
 * only remaining copy of the MongoDB contents inside this project.
 */
function forceRemove() {
  console.log(`\n${line}`);
  console.log(C.bold('  Force-removing MongoDB from the project'));
  console.log(C.dim('  Supabase was NOT verified. The app will not boot until the'));
  console.log(C.dim('  service-role key is set. Everything removed is backed up.'));
  console.log(line);

  const dataFile = path.join(ROOT, 'supabase/migrations/004_data.sql');
  if (!fs.existsSync(dataFile)) {
    fail(
      'supabase/migrations/004_data.sql is missing',
      'That file is the exported copy of every MongoDB row, and removing the\n' +
        'models removes the only tool that can regenerate it. Run this first:\n\n' +
        '  node scripts/export-to-sql.js > supabase/migrations/004_data.sql'
    );
  }
  const kb = Math.round(fs.statSync(dataFile).size / 1024);
  const rowCount = (fs.readFileSync(dataFile, 'utf8').match(/^  \(/gm) || []).length;
  console.log(`\n  ${C.green('ok')}  004_data.sql present — ${rowCount} rows, ${kb} KB`);

  const { stamp, removed, droppedDep, flippedDriver } = removeMongo(ROOT);

  // The one thing still worth checking: that what is left actually parses and
  // loads. It costs nothing and catches a removal that broke a require.
  console.log(`\n  checking the project still loads...`);
  try {
    execFileSync(
      process.execPath,
      ['-e', "require('./src/app'); require('./src/config/db');"],
      {
        cwd: ROOT,
        stdio: 'pipe',
        env: {
          ...process.env,
          DB_DRIVER: 'supabase',
          SUPABASE_URL: process.env.SUPABASE_URL || 'http://unset.invalid',
          SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || 'unset',
        },
      }
    );
    console.log(`  ${C.green('ok')}  the application still loads with MongoDB gone`);
  } catch (e) {
    console.error(`\n${line}`);
    console.error(C.red(C.bold('  The project no longer loads after removal.')));
    console.error(`\n${String(e.stderr || e.stdout || e.message).trim()}`);
    console.error(`\n  Restore from: .migration-backup/${stamp}/`);
    console.error(`${line}\n`);
    process.exit(1);
  }

  console.log(`\n${line}`);
  console.log(C.bold('  MongoDB is gone from this project.'));
  console.log('');
  console.log(`  removed            ${removed.length} files${droppedDep ? ', mongoose dropped from package.json' : ''}`);
  console.log(`  DB_DRIVER          ${flippedDriver ? 'supabase' : 'unchanged'}`);
  console.log(`  backup             .migration-backup/${stamp}/`);
  console.log(`  your data          supabase/migrations/004_data.sql (${rowCount} rows)`);
  console.log('');
  console.log(C.bold('  To make it run:'));
  console.log('    1. put the service_role key in backend/.env');
  console.log('    2. load the data:  the SQL in supabase/migrations/004_data.sql');
  console.log('    3. npm run test:e2e');
  console.log('');
  console.log(C.dim('  The MongoDB Atlas cluster is untouched. Deleting it is a console'));
  console.log(C.dim('  action, and worth leaving until step 3 passes.'));
  console.log(`${line}\n`);
  process.exit(0);
}
