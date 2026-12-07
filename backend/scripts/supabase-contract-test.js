#!/usr/bin/env node
'use strict';

/**
 * Contract test for the Supabase data layer, with no Supabase project.
 *
 * The e2e suite proves the application works, but it needs a live database.
 * Everything between a controller and PostgREST — filter translation, column
 * mapping, projections, populate, pagination, date revival, error
 * translation, RPC argument names — can be proven without one, by replacing
 * `fetch` and inspecting the exact HTTP request the layer produces.
 *
 * This is what catches the failure mode that matters here: a request that is
 * syntactically valid, returns 200, and quietly means something other than
 * the Mongo query it replaced. Those do not announce themselves.
 *
 * It is not a substitute for running the e2e suite against the real project.
 * It cannot prove Postgres accepts a query, only that the layer asks for what
 * the controller meant.
 *
 *   node scripts/supabase-contract-test.js
 */

// ── the environment the layer expects, before config/env is read ──────────
process.env.DB_DRIVER = 'supabase';
process.env.SUPABASE_URL = 'http://supabase.test';
// A structurally valid service_role JWT. Signed with nothing, sent nowhere:
// the stub below answers every request. It exists only so the layer's own
// key-role check sees what it expects.
process.env.SUPABASE_SERVICE_ROLE_KEY = [
  Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
  Buffer.from(JSON.stringify({ role: 'service_role', iss: 'contract-test' })).toString('base64url'),
  'not-a-real-signature',
].join('.');

const assert = require('assert');

// ── fetch stub ────────────────────────────────────────────────────────────

/** @type {{method:string,path:string,query:string,url:string,body:any,headers:Record<string,string>}[]} */
let requests = [];
/** Scripted replies, consumed in order; the last one repeats. */
let replies = [{ status: 200, body: [] }];

const realFetch = global.fetch;

global.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const headers = {};
  if (init.headers) {
    const h = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
    h.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
  }

  requests.push({
    method: (init.method || 'GET').toUpperCase(),
    path: url.pathname,
    // Decoded, so an assertion reads like the PostgREST documentation.
    query: decodeURIComponent(url.search.replace(/^\?/, '')),
    url: decodeURIComponent(url.pathname + url.search),
    body: init.body ? JSON.parse(init.body) : undefined,
    headers,
  });

  const reply = replies.length > 1 ? replies.shift() : replies[0];
  const body = reply.body === undefined ? [] : reply.body;
  const resHeaders = { 'content-type': 'application/json', ...(reply.headers || {}) };

  return new Response(reply.raw ?? JSON.stringify(body), {
    status: reply.status ?? 200,
    headers: resHeaders,
  });
};

/** Script the next replies and clear the recorded requests. */
function expect(...list) {
  requests = [];
  replies = list.length ? list : [{ status: 200, body: [] }];
}

const rows = (body, extra = {}) => ({ status: 200, body, ...extra });
/** A PostgREST error, in the shape the real server sends. */
const pgError = (status, code, message, details = '') => ({
  status,
  body: { code, message, details, hint: null },
});

// ── runner ────────────────────────────────────────────────────────────────

let passed = 0;
const failures = [];

async function it(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  \x1b[32mPASS\x1b[0m  ${label}`);
  } catch (e) {
    failures.push({ label, message: e.message });
    console.log(`  \x1b[31mFAIL\x1b[0m  ${label}`);
    console.log(`        ${String(e.message).split('\n').join('\n        ')}`);
  }
}

const section = (name) => console.log(`\n\x1b[1m\x1b[36m▸ ${name}\x1b[0m`);

/** The one request the last call made. */
function only() {
  assert.strictEqual(requests.length, 1, `expected 1 request, got ${requests.length}`);
  return requests[0];
}

/** Assert a substring is in the query string, with a readable failure. */
function inQuery(req, needle) {
  assert.ok(
    req.query.includes(needle),
    `expected query to contain\n  ${needle}\nbut it was\n  ${req.query}`
  );
}

(async () => {
  const {
    Employee,
    Attendance,
    User,
    QrCode,
    AuditLog,
    OtpVerification,
  } = require('../src/models');
  const atomics = require('../src/db/atomics');
  const aggregates = require('../src/db/aggregates');

  console.log('\nSupabase layer contract test — no database, fetch is stubbed.');

  // ── filters ─────────────────────────────────────────────────────────────
  section('Filter translation');

  await it('a field name becomes its column', async () => {
    expect();
    await Employee.find({ employeeId: 'GR-1001' });
    const req = only();
    assert.strictEqual(req.method, 'GET');
    assert.strictEqual(req.path, '/rest/v1/employees');
    inQuery(req, 'employee_id=eq.GR-1001');
  });

  await it('a dotted path addresses inside jsonb and is not snake_cased', async () => {
    expect();
    await Attendance.find({ 'clockIn.background.storageKey': { $ne: null } });
    const req = only();
    inQuery(req, 'clock_in->background->>storageKey=not.is.null');
    assert.ok(
      !req.query.includes('storage_key'),
      `the jsonb key was snake_cased: ${req.query}`
    );
  });

  await it('only the last path segment extracts text', async () => {
    expect();
    await Attendance.find({ 'clockIn.location.latitude': { $gt: 0 } });
    inQuery(only(), 'clock_in->location->>latitude=gt.0');
  });

  await it('$or keeps jsonb paths intact and does not escape dots in a timestamp', async () => {
    const iso = '2026-12-05T06:48:06.089Z';
    expect();
    await Attendance.find({
      $or: [
        { 'clockIn.background.storageKey': 'refs/a.jpg' },
        { dateAt: { $gte: new Date(iso) } },
      ],
    });
    const req = only();
    // Reserved characters are double-quoted, never backslash-escaped: an
    // escaped dot inside an ISO timestamp is read literally and 400s.
    assert.ok(!req.query.includes('\\.'), `a dot was backslash-escaped: ${req.query}`);
    inQuery(req, 'clock_in->background->>storageKey.eq."refs/a.jpg"');
    inQuery(req, `date_at.gte."${iso}"`);
    assert.ok(
      !req.query.includes('selfie_storage_key') && !req.query.includes('storage_key'),
      `a jsonb path was snake_cased inside $or: ${req.query}`
    );
  });

  await it('several keys in one $or branch become and(...)', async () => {
    expect();
    await Attendance.find({ $or: [{ status: 'present', department: 'Sales' }] });
    inQuery(only(), 'or=(and(status.eq.present,department.eq.Sales))');
  });

  await it('$in becomes in.(...)', async () => {
    expect();
    await Employee.find({ _id: { $in: ['a1', 'b2'] } });
    inQuery(only(), 'id=in.(a1,b2)');
  });

  await it('a date range becomes gte/lte with ISO strings', async () => {
    expect();
    const from = new Date('2026-12-01T00:00:00.000Z');
    const to = new Date('2026-12-31T23:59:59.999Z');
    await Attendance.find({ dateAt: { $gte: from, $lte: to } });
    const req = only();
    inQuery(req, 'date_at=gte.2026-12-01T00:00:00.000Z');
    inQuery(req, 'date_at=lte.2026-12-31T23:59:59.999Z');
  });

  await it('a search regex becomes a case-insensitive contains', async () => {
    expect();
    await Employee.find({ name: new RegExp('Khalid', 'i') });
    inQuery(only(), 'name=ilike.%Khalid%');
  });

  await it('the denormalised employeeId and the FK stay distinct', async () => {
    expect();
    await Attendance.find({ employee: 'abc', employeeId: 'GR-1001' });
    const req = only();
    inQuery(req, 'employee_id=eq.abc');
    inQuery(req, 'employee_code=eq.GR-1001');
  });

  await it('an unsupported operator throws instead of being dropped', async () => {
    expect();
    await assert.rejects(
      () => Attendance.find({ workingMinutes: { $mod: [2, 0] } }),
      /unsupported operator "\$mod"/
    );
  });

  // ── projection and populate ─────────────────────────────────────────────
  section('Projections and populate');

  await it('populate emits a PostgREST embed over the foreign key', async () => {
    expect();
    await Attendance.find({}).populate('employee', 'employeeId name');
    const req = only();
    inQuery(req, 'pop_employee:employees!employee_id(');
    inQuery(req, 'employee_id,name');
  });

  // The hidden column is asserted by behaviour, not by the URL: an unprojected
  // request is `select=*`, which fetches every column, and the row mapper is
  // what drops the hash. Checking the query string would pass while the hash
  // leaked, or fail while it did not.
  const userRow = {
    id: 'u1',
    name: 'Admin',
    email: 'a@b.co',
    role: 'super_admin',
    password: '$2a$10$hashhashhashhashhashhash',
  };

  await it("a user's password hash never reaches an unprojected read", async () => {
    expect(rows([userRow]));
    const doc = await User.findOne({ email: 'a@b.co' });
    assert.strictEqual(doc.password, undefined, 'the hash was exposed');
    assert.ok(
      !('password' in JSON.parse(JSON.stringify(doc))),
      'the hash survived serialisation into an API response'
    );
  });

  await it('+password opts the hash back in, so sign-in can verify it', async () => {
    expect(rows([userRow]));
    const doc = await User.findOne({ email: 'a@b.co' }).select('+password');
    assert.strictEqual(
      doc.password,
      userRow.password,
      'login cannot compare a password that was stripped'
    );
  });

  await it('an explicit projection asks for only those columns', async () => {
    expect(rows([{ id: 'u1', name: 'Admin', email: 'a@b.co' }]));
    await User.findOne({ email: 'a@b.co' }).select('name email');
    const req = only();
    inQuery(req, 'select=id,name,email');
    assert.ok(!req.query.includes('password'), `password was requested: ${req.query}`);
  });

  // ── pagination ──────────────────────────────────────────────────────────
  section('Pagination past the 1000-row cap');

  await it('an unbounded find keeps paging while pages come back full', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `id${i}` }));
    expect(rows(full), rows([{ id: 'last' }]));
    const found = await Attendance.find({ status: 'present' }).lean();
    assert.strictEqual(requests.length, 2, 'should have asked for a second page');
    assert.strictEqual(found.length, 1001, `got ${found.length} rows`);
    inQuery(requests[0], 'offset=0');
    inQuery(requests[0], 'limit=1000');
    inQuery(requests[1], 'offset=1000');
  });

  await it('a short first page ends it in one request', async () => {
    expect(rows([{ id: 'a' }, { id: 'b' }]));
    const found = await Attendance.find({}).lean();
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(found.length, 2);
  });

  await it('an explicit limit is sent once and not paged', async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `id${i}` }));
    expect(rows(full));
    await Attendance.find({}).skip(20).limit(1000).lean();
    const req = only();
    inQuery(req, 'offset=20');
    inQuery(req, 'limit=1000');
  });

  await it('sort direction is carried through', async () => {
    expect();
    await Attendance.find({}).sort({ dateAt: -1 }).limit(5);
    inQuery(only(), 'order=date_at.desc');
  });

  await it('countDocuments asks for a count and no rows', async () => {
    expect({
      status: 200,
      body: [],
      headers: { 'content-range': '0-0/312' },
    });
    const n = await AuditLog.countDocuments({ outcome: 'success' });
    const req = only();
    assert.strictEqual(req.method, 'HEAD');
    assert.ok(/count=exact/.test(req.headers.prefer || ''), 'no exact count requested');
    assert.strictEqual(n, 312, `got ${n}`);
  });

  // ── row mapping ─────────────────────────────────────────────────────────
  section('Row mapping');

  await it('columns map back to the field names the API already returns', async () => {
    expect(
      rows([
        {
          id: 'att1',
          employee_id: 'emp1',
          employee_code: 'GR-1001',
          employee_name: 'Md Khalid',
          working_minutes: 480,
          verification_status: 'verified',
          date: '2026-12-05',
        },
      ])
    );
    const [doc] = await Attendance.find({}).lean();
    assert.strictEqual(doc._id, 'att1');
    assert.strictEqual(doc.employee, 'emp1');
    assert.strictEqual(doc.employeeId, 'GR-1001', 'employee_code must map to employeeId');
    assert.strictEqual(doc.employeeName, 'Md Khalid');
    assert.strictEqual(doc.workingMinutes, 480);
    assert.strictEqual(doc.verificationStatus, 'verified');
    assert.ok(!('employee_code' in doc), 'a snake_case key leaked into the response');
  });

  await it('timestamps inside a jsonb punch come back as Date objects', async () => {
    expect(
      rows([
        {
          id: 'att2',
          clock_in: {
            time: '2026-12-05T06:48:06.089Z',
            selfieStorageKey: 'selfies/a.jpg',
            location: { capturedAt: '2026-12-05T06:48:00.000Z', latitude: 28.5 },
          },
        },
      ])
    );
    const [doc] = await Attendance.find({}).lean();
    assert.ok(
      doc.clockIn.time instanceof Date,
      `clockIn.time is ${typeof doc.clockIn.time}, not a Date — Intl.DateTimeFormat throws on a string`
    );
    assert.ok(doc.clockIn.location.capturedAt instanceof Date, 'nested date not revived');
    assert.strictEqual(
      doc.clockIn.selfieStorageKey,
      'selfies/a.jpg',
      'a storage key must not be treated as a date'
    );
    assert.strictEqual(doc.clockIn.location.latitude, 28.5);
  });

  await it('a revived date survives the time formatter', async () => {
    expect(rows([{ id: 'att3', clock_in: { time: '2026-12-05T10:26:00.000Z' } }]));
    const [doc] = await Attendance.find({}).lean();
    const dt = require('../src/utils/datetime');
    const label = dt.formatTime(doc.clockIn.time, 'Asia/Kolkata');
    assert.ok(/^\d{2}:\d{2}$/.test(label), `formatTime returned ${JSON.stringify(label)}`);
  });

  // ── error translation ───────────────────────────────────────────────────
  section('Error translation');

  await it('a unique violation arrives as Mongo code 11000', async () => {
    expect(pgError(409, '23505', 'duplicate key value', 'Key (employee_id)=(x) already exists.'));
    await assert.rejects(
      () => Employee.create({ employeeId: 'GR-1001', name: 'A', mobile: '9000000001' }),
      (err) => {
        assert.strictEqual(err.code, 11000, 'the error middleware keys off code 11000');
        assert.deepStrictEqual(err.keyPattern, { employee_id: 1 });
        return true;
      }
    );
  });

  await it('a double punch keeps the message an employee can act on', async () => {
    expect(
      pgError(409, '23505', 'duplicate key value', 'Key (employee_id, date)=(e1, 2026-12-05) already exists.')
    );
    await assert.rejects(
      () => Attendance.create({ employee: 'e1', date: '2026-12-05' }),
      (err) => {
        // error.js looks for exactly these two keys to pick its wording.
        assert.deepStrictEqual(err.keyPattern, { employee: 1, date: 1 });
        return true;
      }
    );
  });

  await it('a check violation becomes a 422 ValidationError', async () => {
    expect(pgError(400, '23514', 'violates check constraint "attendance_status_check"'));
    await assert.rejects(
      () => Attendance.create({ employee: 'e1', status: 'nonsense' }),
      (err) => {
        assert.strictEqual(err.name, 'ValidationError');
        assert.strictEqual(err.status, 422);
        return true;
      }
    );
  });

  await it('a bad reference becomes a 400, not a 500', async () => {
    expect(pgError(409, '23503', 'violates foreign key constraint'));
    await assert.rejects(
      () => Attendance.create({ employee: 'missing' }),
      (err) => {
        assert.strictEqual(err.status, 400);
        assert.strictEqual(err.code, 'INVALID_REFERENCE');
        return true;
      }
    );
  });

  // ── writes ──────────────────────────────────────────────────────────────
  section('Writes');

  await it('create casts strings the way Mongoose did, then sends columns', async () => {
    expect(rows([{ id: 'e9', employee_id: 'GR-2001' }]));
    await Employee.create({
      employeeId: '  gr-2001 ',
      name: '  Asha  ',
      mobile: '9000000055',
      email: '  Asha@Genie.CO ',
      officeLocation: 'off1',
    });
    const req = only();
    assert.strictEqual(req.method, 'POST');
    const sent = Array.isArray(req.body) ? req.body[0] : req.body;
    assert.strictEqual(sent.employee_id, 'GR-2001', 'employeeId must be trimmed and uppercased');
    assert.strictEqual(sent.name, 'Asha');
    assert.strictEqual(sent.email, 'asha@genie.co', 'email must be lowercased or sign-in breaks');
    assert.strictEqual(sent.office_location_id, 'off1');
    assert.ok(/^[0-9a-f]{24}$/.test(sent.id), `id is not ObjectId-shaped: ${sent.id}`);
  });

  await it('create rejects a bad mobile before it reaches the database', async () => {
    expect();
    await assert.rejects(
      () => Employee.create({ employeeId: 'GR-3', name: 'X', mobile: '99-12' }),
      (err) => {
        assert.strictEqual(err.name, 'ValidationError');
        assert.ok(err.errors.mobile, 'no per-field message');
        return true;
      }
    );
    assert.strictEqual(requests.length, 0, 'an invalid row was sent to the database anyway');
  });

  await it('save() sends only the columns that changed', async () => {
    expect(rows([{ id: 'e1', employee_id: 'GR-1001', name: 'Old', department: 'Sales' }]));
    const doc = await Employee.findById('e1');
    expect(rows([{ id: 'e1', name: 'New' }]));
    doc.name = 'New';
    await doc.save();
    const req = only();
    assert.strictEqual(req.method, 'PATCH');
    assert.deepStrictEqual(Object.keys(req.body), ['name'], `sent ${JSON.stringify(req.body)}`);
    inQuery(req, 'id=eq.e1');
  });

  // ── RPCs ────────────────────────────────────────────────────────────────
  section('Stored procedures');

  await it('distinct uses the SQL function rather than reading the column', async () => {
    expect(rows(['auth.login', 'qr.generate']));
    const values = await AuditLog.distinct('action');
    const req = only();
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.path, '/rest/v1/rpc/audit_log_actions');
    assert.deepStrictEqual(values, ['auth.login', 'qr.generate']);
  });

  await it('the OTP guard calls consume_otp_session with its id', async () => {
    expect(rows(true));
    const ok = await atomics.consumeOtpSession('otp1');
    const req = only();
    assert.strictEqual(req.path, '/rest/v1/rpc/consume_otp_session');
    assert.deepStrictEqual(req.body, { p_id: 'otp1' });
    assert.strictEqual(ok, true);
  });

  await it('the report aggregate calls attendance_report, not aggregate()', async () => {
    expect(rows([]));
    await aggregates.attendanceReport({ from: '2026-12-01', to: '2026-12-31' });
    assert.strictEqual(only().path, '/rest/v1/rpc/attendance_report');
  });

  await it('aggregate() refuses loudly instead of returning nothing', async () => {
    expect();
    assert.throws(() => Attendance.aggregate([{ $match: {} }]), /aggregate\(\) is gone/);
  });

  // ── embedded references ─────────────────────────────────────────────────
  section('References inside embedded documents');

  await it('a reference inside jsonb is resolved by a second query', async () => {
    const { hydrateRefs } = require('../src/db/hydrate');
    const doc = {
      _id: 'att1',
      clockIn: { background: { reference: '6b12b7192d3801e5cff12a5d' } },
      clockOut: null,
    };
    expect(
      rows([
        {
          id: '6b12b7192d3801e5cff12a5d',
          name: 'Reception Area',
          image_url: '/api/files/references/a.jpg',
          storage_key: 'refs/a.jpg',
        },
      ])
    );
    await hydrateRefs(
      doc,
      'BackgroundReference',
      ['clockIn.background.reference', 'clockOut.background.reference'],
      ['name', 'imageUrl']
    );
    const ref = doc.clockIn.background.reference;
    assert.strictEqual(typeof ref, 'object', 'the reference was left as a bare id');
    assert.strictEqual(ref.name, 'Reception Area');
    assert.deepStrictEqual(
      Object.keys(ref).sort(),
      ['_id', 'imageUrl', 'name'],
      `extra fields leaked: ${Object.keys(ref)}`
    );
  });

  await it('a null branch does not break hydration', async () => {
    const { hydrateRefs } = require('../src/db/hydrate');
    const doc = { _id: 'a', clockIn: null, clockOut: null };
    expect();
    await hydrateRefs(doc, 'BackgroundReference', ['clockIn.background.reference'], ['name']);
    assert.strictEqual(requests.length, 0, 'queried for nothing');
  });

  await it('an embedded array resolves each item once', async () => {
    const { hydrateArrayRefs } = require('../src/db/hydrate');
    const usages = [
      { employee: '6b12b822e5b9bacec6e43f59', action: 'clock_in' },
      { employee: '6b12b822e5b9bacec6e43f59', action: 'clock_out' },
    ];
    expect(
      rows([
        { id: '6b12b822e5b9bacec6e43f59', employee_id: 'GR-1004', name: 'Fatima', department: 'Ops' },
      ])
    );
    await hydrateArrayRefs(usages, 'Employee', 'employee', ['employeeId', 'name', 'department']);
    assert.strictEqual(requests.length, 1, 'should batch into one query');
    inQuery(only(), 'id=in.(6b12b822e5b9bacec6e43f59)');
    assert.strictEqual(usages[0].employee.name, 'Fatima');
    assert.strictEqual(usages[1].employee.employeeId, 'GR-1004');
  });

  await it('an unresolvable reference is left in place, not blanked', async () => {
    const { hydrateArrayRefs } = require('../src/db/hydrate');
    const usages = [{ employee: '6b12b822e5b9bacec6e43f59' }];
    expect(rows([]));
    await hydrateArrayRefs(usages, 'Employee', 'employee', ['name']);
    assert.strictEqual(usages[0].employee, '6b12b822e5b9bacec6e43f59');
  });

  // ── onboarding ──────────────────────────────────────────────────────────
  section('Onboarding');

  const {
    OnboardingCandidate,
    OnboardingDocument,
    BackgroundCheck,
    OrientationTask,
  } = require('../src/models');
  const onboarding = require('../src/controllers/onboarding.controller');

  await it('each onboarding model points at its own table', async () => {
    const seen = {};
    for (const [name, Model] of Object.entries({
      OnboardingCandidate,
      OnboardingDocument,
      BackgroundCheck,
      OrientationTask,
    })) {
      expect();
      // eslint-disable-next-line no-await-in-loop
      await Model.find({});
      seen[name] = only().path;
    }
    assert.deepStrictEqual(seen, {
      OnboardingCandidate: '/rest/v1/onboarding_candidates',
      OnboardingDocument: '/rest/v1/onboarding_documents',
      BackgroundCheck: '/rest/v1/onboarding_background_checks',
      OrientationTask: '/rest/v1/onboarding_orientation_tasks',
    });
  });

  await it('the documents queue asks for unconverted candidates at that stage', async () => {
    expect();
    await OnboardingCandidate.find({
      employee: null,
      stage: { $in: ['documents'] },
    }).sort({ createdAt: -1 });
    const req = only();
    // `employee: null` must become `is.null`, not `eq.null` — the latter
    // matches nothing in Postgres and would empty every queue.
    inQuery(req, 'employee_id=is.null');
    inQuery(req, 'stage=in.(documents)');
    inQuery(req, 'order=created_at.desc');
  });

  await it('a child status filter selects the candidate FK column', async () => {
    expect();
    await OnboardingDocument.find({ status: 'pending' }).select('candidate').lean();
    const req = only();
    inQuery(req, 'status=eq.pending');
    inQuery(req, 'select=');
    assert.ok(
      /select=[^&]*candidate_id/.test(req.query),
      `expected candidate_id in the projection: ${req.query}`
    );
  });

  await it('the stage badge count excludes completed with a neq', async () => {
    expect();
    await OnboardingCandidate.countDocuments({
      employee: null,
      stage: { $ne: 'completed' },
    });
    inQuery(only(), 'stage=neq.completed');
  });

  await it('a candidate insert lowercases the email and maps the date twin', async () => {
    expect(rows([{ id: 'c1', name: 'Priya', email: 'priya@example.com' }]));
    await OnboardingCandidate.create({
      name: '  Priya Sharma ',
      // Mixed case: the pipeline's unique key, so it must be folded on the
      // way in or the same person opens two pipelines.
      email: 'Priya@Example.COM',
      department: 'Sales',
      joiningDate: '2026-12-20',
      joiningDateAt: new Date('2026-12-20T00:00:00.000Z'),
      officeLocation: 'off1',
    });
    const req = only();
    assert.strictEqual(req.method, 'POST');
    const [row] = req.body;
    assert.strictEqual(row.email, 'priya@example.com');
    assert.strictEqual(row.name, 'Priya Sharma');
    assert.strictEqual(row.office_location_id, 'off1');
    assert.strictEqual(row.joining_date, '2026-12-20');
    assert.strictEqual(row.joining_date_at, '2026-12-20T00:00:00.000Z');
    // Schema defaults are keyed by column; a camelCase default would have
    // produced a column Postgres does not have.
    assert.strictEqual(row.stage, 'documents');
    assert.strictEqual(row.status, 'pending');
  });

  await it('a document insert maps every camelCase field to its column', async () => {
    expect(rows([{ id: 'd1' }]));
    await OnboardingDocument.create({
      candidate: 'c1',
      docType: 'aadhaar',
      fileKey: 'documents/20261207-abc.pdf',
      fileUrl: '/api/files/documents/20261207-abc.pdf',
      mime: 'application/pdf',
      sizeBytes: 81234,
      uploadedBy: 'u1',
      expiresOn: '2030-01-01',
    });
    const [row] = only().body;
    assert.deepStrictEqual(
      Object.keys(row).filter((k) => /[A-Z]/.test(k)),
      [],
      `a camelCase key reached the insert: ${JSON.stringify(row)}`
    );
    assert.strictEqual(row.candidate_id, 'c1');
    assert.strictEqual(row.doc_type, 'aadhaar');
    assert.strictEqual(row.file_key, 'documents/20261207-abc.pdf');
    assert.strictEqual(row.size_bytes, 81234);
    assert.strictEqual(row.uploaded_by, 'u1');
    assert.strictEqual(row.expires_on, '2030-01-01');
    assert.strictEqual(row.review_note, '');
  });

  await it('a check insert maps referenceNo and keeps its unique pair', async () => {
    expect(rows([{ id: 'k1' }]));
    await BackgroundCheck.create({
      candidate: 'c1',
      checkType: 'criminal',
      referenceNo: 'AB-99',
      vendor: 'AuthBridge',
    });
    const [row] = only().body;
    assert.strictEqual(row.candidate_id, 'c1');
    assert.strictEqual(row.check_type, 'criminal');
    assert.strictEqual(row.reference_no, 'AB-99');
  });

  await it('populating a document hints both user FKs so the embed is not ambiguous', async () => {
    expect();
    await OnboardingDocument.find({ candidate: 'c1' })
      .populate('reviewedBy', 'name')
      .populate('uploadedBy', 'name');
    const req = only();
    // onboarding_documents has two FKs into users; an unhinted embed is
    // rejected by PostgREST as ambiguous.
    inQuery(req, 'users!reviewed_by(');
    inQuery(req, 'users!uploaded_by(');
  });

  await it('populating a candidate embeds its office and employee', async () => {
    expect();
    await OnboardingCandidate.findById('c1')
      .populate('officeLocation', 'name')
      .populate('employee', 'employeeId name');
    const req = only();
    inQuery(req, 'office_locations!office_location_id(');
    inQuery(req, 'employees!employee_id(');
  });

  await it('an orientation task update writes the task row, not the candidate', async () => {
    expect(rows([{ id: 't1', candidate_id: 'c1', task: 'it_setup', status: 'completed' }]));
    await OrientationTask.findOneAndUpdate(
      { _id: 't1' },
      { status: 'completed', completedBy: 'u1' },
      { new: true }
    );
    const req = only();
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(req.path, '/rest/v1/onboarding_orientation_tasks');
    assert.strictEqual(req.body.completed_by, 'u1');
  });

  // ── the two judgements the module turns on ──────────────────────────────

  const { documentSummary, backgroundSummary, orientationSummary, blockers } =
    onboarding.internals;

  await it('an uploaded but rejected document is still a missing document', async () => {
    const summary = documentSummary([
      { docType: 'aadhaar', status: 'rejected' },
      { docType: 'pan', status: 'verified' },
    ]);
    assert.ok(
      summary.missingRequired.includes('aadhaar'),
      'a rejected Aadhaar was counted as present — this is how unverified ID gets through'
    );
    assert.ok(!summary.missingRequired.includes('pan'));
    assert.strictEqual(summary.complete, false);
  });

  await it('a complete document set reports complete', async () => {
    const all = onboarding.constants.REQUIRED_DOCS.map((docType) => ({
      docType,
      status: 'verified',
    }));
    const summary = documentSummary(all);
    assert.deepStrictEqual(summary.missingRequired, []);
    assert.strictEqual(summary.complete, true);
    assert.strictEqual(summary.verified, all.length);
  });

  await it('one pending document blocks the documents stage even when nothing is missing', async () => {
    const docs = onboarding.constants.REQUIRED_DOCS.map((docType) => ({
      docType,
      status: 'verified',
    }));
    docs.push({ docType: 'passport', status: 'pending' });
    const summaries = {
      documents: documentSummary(docs),
      background: backgroundSummary([]),
      orientation: orientationSummary([]),
    };
    const out = blockers('documents', summaries);
    assert.strictEqual(out.length, 1, `expected one blocker, got ${JSON.stringify(out)}`);
    assert.ok(/awaiting review/.test(out[0]), out[0]);
  });

  await it('one failed check fails the whole set, and a flag needs a decision', async () => {
    assert.strictEqual(
      backgroundSummary([{ status: 'clear' }, { status: 'failed' }]).verdict,
      'failed'
    );
    assert.strictEqual(
      backgroundSummary([{ status: 'clear' }, { status: 'flagged' }]).verdict,
      'flagged'
    );
    assert.strictEqual(
      backgroundSummary([{ status: 'clear' }, { status: 'not_required' }]).verdict,
      'clear'
    );
    // Nothing on file is not the same as all clear.
    assert.strictEqual(backgroundSummary([]).verdict, 'pending');
    assert.strictEqual(backgroundSummary([]).complete, false);
  });

  await it('an outstanding check keeps the verdict out of clear', async () => {
    const summary = backgroundSummary([{ status: 'clear' }, { status: 'in_progress' }]);
    assert.strictEqual(summary.verdict, 'in_progress');
    assert.strictEqual(summary.outstanding, 1);
    assert.ok(blockers('background', { documents: documentSummary([]), background: summary, orientation: orientationSummary([]) }).length > 0);
  });

  await it('a skipped orientation task counts as settled, not outstanding', async () => {
    const summary = orientationSummary([
      { status: 'completed' },
      { status: 'skipped' },
      { status: 'pending' },
    ]);
    assert.strictEqual(summary.settled, 2);
    assert.strictEqual(summary.progress, 67);
    assert.strictEqual(summary.complete, false);
    assert.strictEqual(
      orientationSummary([{ status: 'completed' }, { status: 'skipped' }]).complete,
      true
    );
  });

  // ── boot check ──────────────────────────────────────────────────────────
  section('Offboarding');

  const { ExitRequest, ExitClearance, ExitDocument, ExitSettlement } = require('../src/models');
  const offboarding = require('../src/controllers/offboarding.controller');

  await it('each offboarding model points at its own table', async () => {
    const seen = {};
    for (const [name, Model] of Object.entries({
      ExitRequest,
      ExitClearance,
      ExitDocument,
      ExitSettlement,
    })) {
      expect();
      // eslint-disable-next-line no-await-in-loop
      await Model.find({});
      seen[name] = only().path;
    }
    assert.deepStrictEqual(seen, {
      ExitRequest: '/rest/v1/exit_requests',
      ExitClearance: '/rest/v1/exit_clearances',
      ExitDocument: '/rest/v1/exit_documents',
      ExitSettlement: '/rest/v1/exit_settlements',
    });
  });

  await it('the live-exit queue asks for pending or approved, newest first', async () => {
    expect();
    await ExitRequest.find({ status: { $in: ['pending', 'approved'] } }).sort({ createdAt: -1 });
    const req = only();
    inQuery(req, 'status=in.(pending,approved)');
    inQuery(req, 'order=created_at.desc');
  });

  await it('a clearance status filter selects the exit FK column', async () => {
    expect();
    await ExitClearance.find({ status: 'blocked' }).select('exitRequest').lean();
    const req = only();
    inQuery(req, 'status=eq.blocked');
    assert.ok(
      /select=[^&]*exit_request_id/.test(req.query),
      `expected exit_request_id in the projection: ${req.query}`
    );
  });

  await it('an exit insert uppercases the code and maps both date twins', async () => {
    expect(rows([{ id: 'e1', exit_code: 'EXIT-ABC123' }]));
    await ExitRequest.create({
      exitCode: '  exit-abc123 ',
      employee: 'emp1',
      resignationDate: '2026-12-07',
      resignationDateAt: new Date('2026-12-07T00:00:00.000Z'),
      lastWorkingDate: '2027-01-06',
      lastWorkingDateAt: new Date('2027-01-06T00:00:00.000Z'),
      noticePeriodDays: 30,
      createdBy: 'u1',
    });
    const req = only();
    assert.strictEqual(req.method, 'POST');
    const [row] = req.body;
    // Uniquely indexed and searched by exact value, so it must be folded.
    assert.strictEqual(row.exit_code, 'EXIT-ABC123');
    assert.strictEqual(row.employee_id, 'emp1');
    assert.strictEqual(row.resignation_date, '2026-12-07');
    assert.strictEqual(row.resignation_date_at, '2026-12-07T00:00:00.000Z');
    assert.strictEqual(row.last_working_date_at, '2027-01-06T00:00:00.000Z');
    assert.strictEqual(row.notice_period_days, 30);
    assert.strictEqual(row.created_by, 'u1');
    // Defaults are keyed by column; a camelCase default would have produced a
    // column Postgres does not have.
    assert.strictEqual(row.status, 'pending');
    assert.strictEqual(row.stage, 'request');
    // Three-valued on purpose: absent means "not yet judged".
    assert.ok(!('rehire_eligible' in row), 'rehire_eligible must not be defaulted to false');
  });

  await it('a settlement insert never writes the generated money columns', async () => {
    expect(rows([{ id: 's1' }]));
    await ExitSettlement.create({ exitRequest: 'e1', pendingSalary: 50000 });
    const [row] = only().body;
    assert.strictEqual(row.exit_request_id, 'e1');
    assert.strictEqual(row.pending_salary, 50000);
    for (const generated of ['gross_amount', 'total_deductions', 'net_amount']) {
      assert.ok(
        !(generated in row),
        `${generated} is GENERATED ALWAYS; writing it makes Postgres reject the insert`
      );
    }
  });

  await it('an exit document embeds both user refs with FK hints', async () => {
    expect();
    await ExitDocument.findById('d1')
      .populate('issuedBy', 'name')
      .populate('uploadedBy', 'name');
    const req = only();
    // Two foreign keys into users; without the hint PostgREST calls it ambiguous.
    inQuery(req, 'users!issued_by(');
    inQuery(req, 'users!uploaded_by(');
  });

  await it('a clearance update writes the clearance row, not the exit', async () => {
    expect(rows([{ id: 'c1', exit_request_id: 'e1', department: 'it', status: 'cleared' }]));
    await ExitClearance.findOneAndUpdate(
      { _id: 'c1' },
      { status: 'cleared', clearedBy: 'u1' },
      { new: true }
    );
    const req = only();
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(req.path, '/rest/v1/exit_clearances');
    assert.strictEqual(req.body.cleared_by, 'u1');
  });

  // ── the judgements the module turns on ──────────────────────────────────

  const { clearanceSummary, documentSummary: exitDocSummary, settlementSummary, blockers: exitBlockers, progressFor } =
    offboarding.internals;

  await it('an empty clearance set is never complete', async () => {
    const summary = clearanceSummary([]);
    assert.strictEqual(
      summary.complete,
      false,
      'no departments asked is not the same as every department cleared'
    );
  });

  await it('a department that has not answered is not a department that cleared', async () => {
    const summary = clearanceSummary([
      { department: 'it', status: 'cleared', duesAmount: 0 },
      { department: 'finance', status: 'pending', duesAmount: 0 },
    ]);
    assert.strictEqual(summary.outstanding, 1);
    assert.strictEqual(summary.complete, false);
  });

  await it('dues on a non-cleared department count toward what is owed', async () => {
    const summary = clearanceSummary([
      { department: 'it', status: 'blocked', duesAmount: 1500 },
      // Already cleared, so its figure is settled and must not be double-counted.
      { department: 'finance', status: 'cleared', duesAmount: 900 },
    ]);
    assert.strictEqual(summary.duesOutstanding, 1500);
    assert.deepStrictEqual(summary.blockedBy, ['it']);
    assert.strictEqual(summary.complete, false);
  });

  await it('a revoked relieving letter is a missing relieving letter', async () => {
    const summary = exitDocSummary([
      { docType: 'relieving_letter', status: 'revoked' },
      { docType: 'experience_letter', status: 'issued' },
    ]);
    assert.ok(
      summary.missingRequired.includes('relieving_letter'),
      'a revoked letter was counted as delivered — the company withdrew that document'
    );
    assert.ok(!summary.missingRequired.includes('experience_letter'));
    assert.strictEqual(summary.complete, false);
  });

  await it('a letter marked not applicable does not block the exit', async () => {
    const summary = exitDocSummary([
      { docType: 'relieving_letter', status: 'issued' },
      { docType: 'experience_letter', status: 'not_applicable' },
    ]);
    assert.deepStrictEqual(summary.missingRequired, []);
    assert.strictEqual(summary.complete, true);
  });

  await it('a settlement whose recovery lines fall short of recorded dues is flagged', async () => {
    const clearances = [{ department: 'it', status: 'blocked', duesAmount: 1500 }];
    const short = settlementSummary(
      { status: 'computed', assetRecovery: 0, advanceRecovery: 0, grossAmount: 10, totalDeductions: 0, netAmount: 10 },
      clearances
    );
    assert.strictEqual(short.duesFromClearances, 1500);
    assert.strictEqual(short.duesCovered, false);

    const covered = settlementSummary(
      { status: 'computed', assetRecovery: 1500, advanceRecovery: 0, grossAmount: 10, totalDeductions: 1500, netAmount: -1490 },
      clearances
    );
    assert.strictEqual(covered.duesCovered, true);
  });

  await it('a missing settlement row reads as pending, not as paid', async () => {
    const summary = settlementSummary(null, []);
    assert.strictEqual(summary.exists, false);
    assert.strictEqual(summary.status, 'pending');
    assert.strictEqual(summary.complete, false);
  });

  await it('incomplete clearance blocks the clearance phase and names who blocked it', async () => {
    const summaries = {
      clearance: clearanceSummary([
        { department: 'it', status: 'blocked', duesAmount: 0 },
        { department: 'hr', status: 'pending', duesAmount: 0 },
      ]),
      documents: exitDocSummary([]),
      settlement: settlementSummary(null, []),
    };
    const out = exitBlockers({ status: 'approved', stage: 'clearance' }, 'clearance', summaries);
    assert.ok(out.length >= 2, `expected both blockers, got ${JSON.stringify(out)}`);
    assert.ok(out.join(' ').includes('it'), 'the blocking department should be named');
  });

  await it('an unapproved exit cannot leave the request phase', async () => {
    const summaries = {
      clearance: clearanceSummary([]),
      documents: exitDocSummary([]),
      settlement: settlementSummary(null, []),
    };
    assert.deepStrictEqual(
      exitBlockers({ status: 'pending', stage: 'request' }, 'request', summaries),
      ['the exit request has not been approved yet']
    );
    assert.deepStrictEqual(
      exitBlockers({ status: 'approved', stage: 'request' }, 'request', summaries),
      []
    );
  });

  await it('a settlement that is computed but not paid still blocks', async () => {
    const summaries = {
      clearance: clearanceSummary([]),
      documents: exitDocSummary([]),
      settlement: settlementSummary(
        { status: 'computed', assetRecovery: 0, advanceRecovery: 0, grossAmount: 0, totalDeductions: 0, netAmount: 0 },
        []
      ),
    };
    const out = exitBlockers({ status: 'approved', stage: 'settlement' }, 'settlement', summaries);
    assert.ok(
      out.some((b) => b.includes('not paid')),
      `expected an unpaid-settlement blocker, got ${JSON.stringify(out)}`
    );
  });

  await it('progress only reaches 100 when the exit is actually completed', async () => {
    const summaries = {
      clearance: { complete: true },
      documents: { complete: true },
      settlement: { complete: true },
    };
    assert.strictEqual(progressFor({ status: 'approved', stage: 'settlement' }, summaries), 100);
    assert.strictEqual(progressFor({ status: 'completed', stage: 'completed' }, summaries), 100);
    // A rejected exit is at zero however much paperwork was done first.
    assert.strictEqual(progressFor({ status: 'rejected', stage: 'request' }, summaries), 0);
  });

  section('Payroll');

  const { SalaryStructure, PayrollRun, Payslip, DistributionLog } = require('../src/models');
  const payroll = require('../src/controllers/payroll.controller');
  const dtUtil = require('../src/utils/datetime');

  await it('each payroll model points at its own table', async () => {
    const seen = {};
    for (const [name, Model] of Object.entries({
      SalaryStructure,
      PayrollRun,
      Payslip,
      DistributionLog,
    })) {
      expect();
      // eslint-disable-next-line no-await-in-loop
      await Model.find({});
      seen[name] = only().path;
    }
    assert.deepStrictEqual(seen, {
      SalaryStructure: '/rest/v1/salary_structures',
      PayrollRun: '/rest/v1/payroll_runs',
      Payslip: '/rest/v1/payslips',
      DistributionLog: '/rest/v1/payroll_distribution_logs',
    });
  });

  await it('the live-structure lookup asks for one employee at status active', async () => {
    expect();
    await SalaryStructure.findOne({ employee: 'a'.repeat(24), status: 'active' });
    const req = only();
    inQuery(req, 'employee_id=eq.' + 'a'.repeat(24));
    inQuery(req, 'status=eq.active');
  });

  await it('the open-runs filter excludes cancelled rather than listing the rest', async () => {
    expect();
    await PayrollRun.countDocuments({ status: { $ne: 'cancelled' } });
    inQuery(only(), 'status=neq.cancelled');
  });

  await it('a payslip insert omits every generated total', async () => {
    expect(rows([{ id: 'x' }]));
    await Payslip.create({
      payslipNo: 'PS-202612-ABCDE',
      payrollRun: 'b'.repeat(24),
      employee: 'c'.repeat(24),
      periodMonth: 12,
      periodYear: 2026,
      basic: 40000,
    });
    // supabase-js posts an array of rows, even for one.
    const [body] = only().body;
    for (const col of ['gross_earnings', 'total_deductions', 'net_pay', 'ctc_total', 'period_key']) {
      assert.ok(!(col in body), `generated column ${col} must not be sent on insert`);
    }
    // ... while the components and the defaults still are.
    assert.strictEqual(body.basic, 40000);
    assert.strictEqual(body.status, 'draft');
    assert.strictEqual(body.is_adjusted, false);
  });

  await it('a salary-structure insert omits its generated totals too', async () => {
    expect(rows([{ id: 'x' }]));
    await SalaryStructure.create({
      structureCode: 'SAL-ABCDEF',
      employee: 'd'.repeat(24),
      effectiveFrom: '2026-01-01',
      basic: 1,
    });
    const [body] = only().body;
    for (const col of ['gross_monthly', 'deductions_monthly', 'net_monthly', 'ctc_monthly', 'ctc_annual']) {
      assert.ok(!(col in body), `generated column ${col} must not be sent on insert`);
    }
    assert.strictEqual(body.currency, 'INR');
    assert.strictEqual(body.pay_frequency, 'monthly');
  });

  await it('a structure code is uppercased and trimmed on the way in', async () => {
    expect(rows([{ id: 'x' }]));
    await SalaryStructure.create({
      structureCode: '  sal-abcdef  ',
      employee: 'd'.repeat(24),
      effectiveFrom: '2026-01-01',
    });
    assert.strictEqual(only().body[0].structure_code, 'SAL-ABCDEF');
  });

  await it('the payslip period filter uses the month and year columns, not the derived key', async () => {
    expect();
    await Payslip.find({ periodYear: 2026, periodMonth: 12 });
    const req = only();
    inQuery(req, 'period_year=eq.2026');
    inQuery(req, 'period_month=eq.12');
  });

  await it('the attendance pull for a run is one ranged request, not one per day', async () => {
    expect();
    await Attendance.find({
      employee: { $in: ['e'.repeat(24), 'f'.repeat(24)] },
      date: { $gte: '2026-12-01', $lte: '2026-12-31' },
    })
      .select('employee date status')
      .lean();
    const req = only();
    inQuery(req, 'date=gte.2026-12-01');
    inQuery(req, 'date=lte.2026-12-31');
    assert.strictEqual(requests.length, 1);
  });

  await it('a distribution log embed names both of its user FKs distinctly', async () => {
    expect();
    await DistributionLog.find({}).populate('requestedBy', 'name email');
    assert.ok(
      /requested_by/.test(only().query),
      `expected the embed to be disambiguated by FK column, got ${only().query}`
    );
  });

  // ── the judgements, asserted directly ──────────────────────────────────
  const { attendanceDays, lopDeductionFor, runBlockers, runWarnings, periodBounds } =
    payroll.internals;

  const december = () => {
    const { start, end } = periodBounds(12, 2026);
    return dtUtil.dateKeyRange(start, end, 31);
  };

  await it('a period runs from its first day to its last, however long the month', async () => {
    assert.deepStrictEqual(periodBounds(2, 2026), {
      start: '2026-02-01',
      end: '2026-02-28',
      calendarDays: 28,
    });
    // 2024 was a leap year; the month length is read from the calendar, not
    // assumed to be 30.
    assert.strictEqual(periodBounds(2, 2024).calendarDays, 29);
  });

  await it('weekends and holidays are not working days', async () => {
    const out = attendanceDays({
      dayKeys: december(),
      weeklyOffs: [0, 6],
      holidayKeys: ['2026-12-25'],
      byDate: new Map(),
    });
    // December 2026 has 31 days, 8 of them Saturday or Sunday, and the 25th
    // (a Friday) is a holiday.
    assert.strictEqual(out.workingDays, 22);
  });

  await it('a day marked absent is loss of pay', async () => {
    const byDate = new Map([['2026-12-02', { status: 'absent' }]]);
    const out = attendanceDays({ dayKeys: december(), weeklyOffs: [0, 6], holidayKeys: [], byDate });
    assert.strictEqual(out.lopDays, 1);
  });

  await it('a half day is half a day of loss of pay, not a whole one', async () => {
    const byDate = new Map([['2026-12-02', { status: 'half_day' }]]);
    const out = attendanceDays({ dayKeys: december(), weeklyOffs: [0, 6], holidayKeys: [], byDate });
    assert.strictEqual(out.lopDays, 0.5);
  });

  await it('approved leave is paid, not deducted', async () => {
    const byDate = new Map([['2026-12-02', { status: 'on_leave' }]]);
    const out = attendanceDays({ dayKeys: december(), weeklyOffs: [0, 6], holidayKeys: [], byDate });
    assert.strictEqual(out.lopDays, 0);
  });

  await it('a working day with NO attendance record is never a deduction', async () => {
    // The single most consequential judgement in the module: a gap in the
    // attendance data must not quietly shrink somebody's salary.
    const out = attendanceDays({
      dayKeys: december(),
      weeklyOffs: [0, 6],
      holidayKeys: [],
      byDate: new Map(),
    });
    assert.strictEqual(out.lopDays, 0);
    assert.strictEqual(out.unmarkedDays, out.workingDays);
    assert.strictEqual(out.paidDays, out.workingDays);
  });

  await it('a missing record on a weekend or holiday is not even unmarked', async () => {
    const out = attendanceDays({
      dayKeys: december(),
      weeklyOffs: [0, 6],
      holidayKeys: ['2026-12-25'],
      byDate: new Map(),
    });
    assert.strictEqual(out.unmarkedDays, 22);
  });

  await it('paid days are working days less loss of pay', async () => {
    const byDate = new Map([
      ['2026-12-02', { status: 'absent' }],
      ['2026-12-03', { status: 'half_day' }],
      ['2026-12-04', { status: 'present' }],
    ]);
    const out = attendanceDays({ dayKeys: december(), weeklyOffs: [0, 6], holidayKeys: [], byDate });
    assert.strictEqual(out.lopDays, 1.5);
    assert.strictEqual(out.paidDays, out.workingDays - 1.5);
  });

  await it('a day of loss of pay costs a working day of salary, not a thirtieth', async () => {
    // 23 working days in the month, so one day is gross/23 — not gross/30.
    assert.strictEqual(lopDeductionFor(69000, 1, 23), 3000);
    assert.strictEqual(lopDeductionFor(69000, 2.5, 23), 7500);
  });

  await it('loss of pay with no working days does not divide by zero', async () => {
    assert.strictEqual(lopDeductionFor(69000, 1, 0), 0);
    assert.strictEqual(lopDeductionFor(69000, 0, 23), 0);
  });

  await it('a run with no payslips is blocked, and says so first', async () => {
    const out = runBlockers({ payDate: '2026-12-01' }, []);
    assert.strictEqual(out.length, 1);
    assert.ok(out[0].includes('No payslips'));
  });

  await it('draft payslips and a missing pay date both block a run', async () => {
    const out = runBlockers({ payDate: null }, [
      { status: 'draft', netPay: 100, unmarkedDays: 0 },
      { status: 'finalized', netPay: 100, unmarkedDays: 0 },
    ]);
    assert.ok(out.some((b) => b.includes('draft')));
    assert.ok(out.some((b) => b.includes('pay date')));
  });

  await it('a negative net pay is named with the employee it belongs to', async () => {
    const out = runBlockers({ payDate: '2026-12-01' }, [
      { status: 'finalized', netPay: -500, unmarkedDays: 0, employeeName: 'Asha' },
    ]);
    assert.ok(
      out.some((b) => b.includes('negative') && b.includes('Asha')),
      `expected the name in the blocker, got ${JSON.stringify(out)}`
    );
  });

  await it('days with no attendance record warn but do not block', async () => {
    const slips = [{ status: 'finalized', netPay: 100, unmarkedDays: 3 }];
    const blocked = runBlockers({ payDate: '2026-12-01' }, slips);
    const warned = runWarnings(slips);
    assert.deepStrictEqual(blocked, []);
    assert.ok(
      warned.some((w) => w.includes('no attendance')),
      `expected a warning about unmarked days, got ${JSON.stringify(warned)}`
    );
  });

  await it('a hand-adjusted payslip is flagged to whoever approves the run', async () => {
    const warned = runWarnings([
      { status: 'finalized', netPay: 100, unmarkedDays: 0, isAdjusted: true },
    ]);
    assert.ok(warned.some((w) => w.includes('adjusted by hand')));
  });

  await it('a clean, finalised run has nothing blocking it', async () => {
    const out = runBlockers({ payDate: '2026-12-01' }, [
      { status: 'finalized', netPay: 64850, unmarkedDays: 0 },
      { status: 'paid', netPay: 51000, unmarkedDays: 0 },
    ]);
    assert.deepStrictEqual(out, []);
  });

  section('Startup verification');

  await it('a reachable project reports its employee count', async () => {
    const { verifyConnection } = require('../src/db/supabase/client');
    expect({ status: 200, body: [], headers: { 'content-range': '0-0/10' } });
    const res = await verifyConnection();
    assert.strictEqual(res.ok, true, `verify failed: ${res.error}`);
    assert.strictEqual(res.counted, 10);
  });

  await it('a missing schema says which migrations to apply', async () => {
    const { verifyConnection } = require('../src/db/supabase/client');
    expect(pgError(404, '42P01', 'relation "employees" does not exist'));
    const res = await verifyConnection();
    assert.strictEqual(res.ok, false);
    assert.ok(/001_schema\.sql/.test(res.error), `unhelpful message: ${res.error}`);
  });

  // ── results ─────────────────────────────────────────────────────────────
  global.fetch = realFetch;

  const line = '─'.repeat(62);
  console.log(`\n${line}`);
  if (failures.length) {
    console.log(`\x1b[31m\x1b[1m  ${failures.length} CHECK(S) FAILED\x1b[0m  \x1b[2m(${passed} passed)\x1b[0m`);
    for (const f of failures) console.log(`    \x1b[31m·\x1b[0m ${f.label}`);
    console.log(line);
    process.exit(1);
  }
  console.log(`\x1b[32m\x1b[1m  ALL ${passed} CONTRACT CHECKS PASSED\x1b[0m`);
  console.log('  The layer asks PostgREST for what the controllers meant.');
  console.log('  Still to do against the real project: node scripts/load-supabase.js');
  console.log(`${line}\n`);
  process.exit(0);
})().catch((e) => {
  console.error('\ncontract test crashed:', e);
  process.exit(1);
});
