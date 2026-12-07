# Genie Attendance — QR Code-Based Smart Attendance Management System

A production-oriented MERN attendance module. Each office displays **one permanent QR
code**; an employee scans it and the system then verifies, **server-side**, that the code
is live, that the person holds the registered mobile number, that a selfie was captured
live in the browser, that the surroundings match an approved workplace photo, and that the
GPS position falls inside the office geofence. Only then is attendance written.

No facial recognition and no biometric identification is performed anywhere in this system.

---

## Table of contents

1. [What it actually does](#what-it-actually-does)
2. [Architecture](#architecture)
3. [Quick start](#quick-start)
4. [Testing the QR flow on a real phone (important)](#testing-the-qr-flow-on-a-real-phone-important)
5. [Configuration reference](#configuration-reference)
6. [Verification pipeline in detail](#verification-pipeline-in-detail)
7. [Data model](#data-model)
8. [API reference](#api-reference)
9. [Security model](#security-model)
10. [Automated end-to-end test](#automated-end-to-end-test)
11. [Deployment](#deployment)
12. [Operations and troubleshooting](#operations-and-troubleshooting)
13. [Known limitations](#known-limitations)

---

## What it actually does

### The employee flow

| Step | What happens | What the server checks |
|------|--------------|------------------------|
| 1 | Each office has **one permanent QR code**, printed and displayed at reception | Signed JWT bound to a `QrCode` document; exactly one live permanent code per office, enforced by a unique index |
| 2 | Employee scans it; phone opens `/attend/<token>` | Signature, plus the stored record is active, unrevoked and not scan-exhausted |
| 3 | Employee enters employee ID or registered mobile | Employee exists, is active, and belongs to **this QR's office** |
| 4 | A one-time code is sent to the registered mobile | Rate limits, resend cooldown, hashed OTP, attempt ceiling |
| 5 | Employee captures a live selfie in-browser | Re-encoded through `sharp`; EXIF (incl. embedded GPS) stripped |
| 6 | Employee photographs their surroundings | Perceptual-hash + histogram + luminance-layout comparison against approved references |
| 7 | Employee grants location access | Haversine distance against the office geofence, with a GPS-accuracy ceiling |
| 8 | Submit | Every gate re-checked, OTP consumed atomically, one record per employee per day enforced by a unique index |

The browser's "step 5 passed" means nothing to the API. Each gate is evaluated again at
submit time from the database, not from anything the client asserts.

### One permanent code per office — and what that costs

Every office has exactly one attendance QR. It never expires, covers both clock-in and
clock-out, and is created automatically the first time an admin opens **Attendance QR**.
Print it once and leave it on the wall.

**Be clear about what this means.** A permanent code can be photographed and shared on
WhatsApp. The code is therefore *not* a security control — it is an entry point. What
actually prevents someone marking attendance from home is:

- the **GPS geofence** around that office,
- the **one-time code** sent to the employee's registered mobile number,
- the **workplace photo** matched against your approved reference images.

Those three are unchanged and still enforced server-side on every submission. If a copy
of the code leaks somewhere it shouldn't be, **Replace this code** on the same screen
revokes it instantly and issues a new one — the only way to take a permanent code out of
circulation, so printed copies must be swapped when you use it.

The short-lived session-code machinery still exists in the API (`POST /api/qr/generate`)
and remains fully tested, but nothing in the UI creates them any more.

### Testing away from the office: the development bypass

The geofence makes the app hard to test from anywhere but the registered office. Rather
than weakening the check, there is an explicit development escape hatch:

```env
ALLOW_TEST_BYPASS=true     # backend/.env — ignored when NODE_ENV=production
```

With it on, the location step offers **Skip location check (test only)**. What happens
then is deliberately unflattering:

| | Normal punch | Bypassed punch |
|---|---|---|
| `withinGeofence` stored | `true` | **`false`** — the real measurement, not a lie |
| `distanceMeters` stored | actual | actual, however large |
| `verificationStatus` | `verified` | **always `pending_review`** |
| `isTestRecord` | `false` | **`true`** |
| Audit `outcome` | `success` | **`failure`** |
| Success screen | "Location: Verified" | "Location: Skipped (test)" + a warning |
| Admin detail page | normal | amber "Test record" pill + "not evidence of attendance" |

Three properties make this safe to ship:

1. **The server decides, not the client.** `config.devBypass.location` is
   `!isProd && ALLOW_TEST_BYPASS`. The `isProd` term cannot be overridden from the env
   file, so in production the flag collapses to `false` whatever it is set to. A client
   sending `bypassLocation=true` to a server that disallows it gets a plain `403`
   `LOCATION_OUTSIDE_GEOFENCE` — verified in the test suite.
2. **The UI never offers what the server won't honour.** `GET /public/session/:token`
   reports `devBypass.location`, and the skip control renders only when it is true.
3. **A bypassed record can never be mistaken for a real one** — it is flagged in the
   database, in the API response, in the audit log, on the employee's success screen and
   on the admin's review page.

**The better fix for real use** is to point the office at where you actually are:
**Admin → Office & Geofence → Use my current location**. Then the geofence passes
genuinely and nothing is flagged.

### Optional gates

Two of the five checks are switches, so an attendance point can be tuned to the
situation. Both default to the stricter setting.

| Variable | Default | Off means |
|----------|---------|-----------|
| `ATTENDANCE_IDENTITY_MODE` | `otp` | `roster` — employees pick their name from a searchable list. No identity proof: anyone with the QR link can submit as anyone, and the staff list becomes readable to anyone who scans. The selfie is the only identity evidence. |
| `ATTENDANCE_REQUIRE_WORKPLACE_PHOTO` | `true` | The surroundings photo and its similarity comparison are dropped. `background.status` is recorded as `skipped`, which counts as verified rather than parking every punch in the review queue. |
| `ATTENDANCE_REQUIRE_LOCATION` | `true` | The geofence stops being a *condition* and becomes something merely recorded. Location is still requested, but a refusal or a distant fix no longer blocks the submission — the punch is written with `location.status` of `unavailable` / `outside_geofence` / `imprecise` and forced to `pending_review`. |

The server builds `session.steps` from whichever gates are actually enabled and
the client renders that array verbatim, so the progress rail can never promise a
step that never arrives:

```
identify -> otp -> selfie -> workplace -> location -> submit   # both on  (6)
identify -> selfie -> location -> submit                        # both off (4)
```

Turning both off leaves the **geofence** as the only check that proves presence,
with the selfie as the after-the-fact evidence trail. That is a reasonable
configuration for a tablet fixed to the wall at reception, and a poor one for a
code employees carry on their own phones.

`npm run test:e2e` pins both variables to their strict values before reading the
config, so the suite always exercises the complete pipeline no matter how the
deployment is configured.


**What a weakened location records.** Coordinates are never invented. When no fix was
obtained, `latitude` and `longitude` are stored as `null` and `distanceMeters` as `-1` —
writing `0, 0` would read as a genuine position in the Atlantic. The reason the browser
gave is kept in `location.unavailableReason`, and such a punch is never `verified`:

| Situation | `location.status` | Verification |
|-----------|-------------------|--------------|
| Inside the geofence, acceptable fix | `verified` | `verified` |
| Real fix, beyond the radius | `outside_geofence` | `pending_review` |
| Real fix, too coarse to trust | `imprecise` | `pending_review` |
| Permission denied, or no GPS | `unavailable` | `pending_review` |

With all three switches off, the only check that remains is the selfie, as after-the-fact
evidence. That is a reasonable configuration for a tablet fixed to a wall, whose position
is guaranteed by the hardware not moving. It is a poor one for a permanent code carried on
personal phones.

### Live location tracking

The location step runs a continuous `watchPosition` rather than taking a single reading,
so the employee sees:

- distance to the office updating as they move, with an approach bar and a compass bearing
- live GPS accuracy against the `MAX_LOCATION_ACCURACY_METERS` requirement
- the current coordinates and how many seconds ago the last fix arrived — a "live" readout
  that had silently frozen would be worse than none

The step advances on its own once the employee is genuinely inside the fence with a
trustworthy fix. The watch is torn down when the step is left, so the GPS radio is not
left running.

### Gate severity — deliberate asymmetry

- **Location is a hard gate.** Outside the geofence, or a GPS fix too imprecise to trust,
  and *nothing is written at all*. The employee is told the distance and the allowance.
- **Background similarity is a soft gate.** A weak or failed match still records the
  attendance but routes it to an administrator for a decision. Silently discarding a real
  employee's day because the office was rearranged would be worse than a review queue.
- **A denied permission is never silently bypassed.** If the camera or GPS is blocked, the
  flow stops and explains how to unblock it.

### Onboarding — before an employee exists

Attendance starts at an employee record. Onboarding is everything that happens before one:
the pipeline that turns an accepted offer into verified staff, in three phases, each a tab in
`/admin/onboarding`.

**Document Verification.** Paperwork is uploaded and reviewed one file at a time. A document
is verified, rejected, or sent back for resubmission with a written reason — and the reason is
required, because the candidate has to be told what to fix. Six documents are required
(Aadhaar, PAN, photo, resume, education certificate, bank proof); the rest are supporting
material. A required document counts as present only once it has been **verified**. An
uploaded-but-rejected Aadhaar card is still a missing Aadhaar card, and treating it as present
is exactly the mistake that lets someone through on unverified ID.

**Background Check.** Six checks are created with the candidate — identity, address,
employment, education, criminal, reference — each with its own status, agency, reference
number and findings. The rolled-up verdict is deliberately pessimistic: one failed check
fails the set, one flagged check needs a human decision, and a set with nothing on file reads
as *Not Started*, never as *All Clear*.

**Orientation.** A ten-item day-one checklist, each item with an owner (HR, IT, Finance,
Reporting Manager) and a scheduled date. A skipped item counts as settled — it is a decision,
not an omission.

A candidate cannot be advanced past a phase that still has outstanding work, and cannot be
hired until documents and background checks are both complete. Both gates can be overridden,
and an override names what was outstanding in the audit entry rather than passing silently.

Converting a candidate creates the `employees` row and is the only irreversible step: after
it the onboarding record becomes read-only and stands as the hiring evidence trail. Deleting
a candidate who was never hired removes their stored identity documents from disk as well —
a withdrawn applicant's passport scan should not outlive their application.

Onboarding documents are the one upload path that accepts a PDF. Images still go through
sharp, which strips EXIF (a photographed ID card carries the same GPS payload a selfie does).
A PDF cannot be re-encoded, so it is checked for a `%PDF-` header, stored under a random
filename, and served as `Content-Disposition: attachment` so the browser never renders it
inside this origin.

### Offboarding — taking access away

The mirror of onboarding, at `/admin/offboarding`. Onboarding runs before an employee
exists; offboarding runs while they still do, and ends by removing them. Four phases, five
tabs.

**Exit Requests.** A resignation, termination, retirement, end of contract, absconding or
layoff is recorded against a real employee and given a searchable code (`EXIT-XXXXXX`). An
employee can have only one live exit at a time — enforced by a *partial* unique index, so a
rejected or withdrawn request does not stop them resigning again later. Approving requires a
last working day, because clearance, payroll and the relieving letter all key off it.

**No Dues Clearance.** Five departments sign off — IT & Assets, Finance, HR, Admin,
Reporting Manager — each with pending assets, remarks and a dues figure. A department cannot
be marked *cleared* while it still records money owed: "cleared" is the statement that
nothing is left. A set with nothing on file is never complete; a department that has not
answered is not a department that cleared.

**Relieving & Experience Letters.** A relieving letter states the employee left with nothing
outstanding, so it **cannot be issued while any department is blocked or silent** — issuing
one then would make the company's own letter untrue. An experience letter only attests to
service and is not gated. Revoking a letter requires a written reason, and a revoked
relieving letter counts as missing again.

**Full & Final Settlement.** Five earnings lines and four deduction lines. The gross,
deduction and net totals are `GENERATED ALWAYS` columns in Postgres, not application
arithmetic — there is no code path that can store a total disagreeing with its components.
Dues the departments recorded are carried in explicitly ("pull dues"), never silently, since
it changes what the employee is paid. Marking a settlement paid requires a payment reference
to reconcile against.

Completing an exit is the single irreversible step, and the one that differs most from
onboarding's `convert`: it deactivates the employee **and** stamps `tokens_valid_from` on
their login, so a JWT they are already holding stops working at once. Flipping `is_active`
alone would leave a signed token valid until it expired — up to twelve hours of an
ex-employee still calling the API. After completion the exit record is read-only and cannot
be deleted; it is the evidence of how someone left.

Every phase gate can be overridden, and an override names what was outstanding in the audit
entry against the overriding admin's name.

### Payroll — what people are paid

At `/admin/payroll`. Five tabs over four tables: the first is a dashboard rather than a
queue, because the question payroll is usually opened with — *is this month done, and is
anyone going to be missed?* — is not answered by any one list.

**Salary Structures.** What someone is contracted to be paid: six monthly earning
components, five recurring deductions and two employer contributions, each entered as a
figure. Gross, net, monthly CTC and annual CTC are never entered — they are `GENERATED
ALWAYS` columns, so the database derives them and no code path in this repository can store
a total that disagrees with its own lines. A *partial* unique index allows exactly one
`active` structure per employee, so next year's revision can sit beside this year's as a
draft while only one is ever in force. Activating a revision supersedes the old one and
closes it off the day before the new one starts; the old row stays, because payslips point
at it.

**Payroll Runs.** One month of payroll as a unit of work, moving `draft → processing →
review → approved → paid`, cancellable from anywhere except `paid`. One live run per month,
again by partial unique index, so a cancelled run does not block its replacement but a
second live one is refused. Generation reads each employee's active structure and their
attendance for the period, and is idempotent — running it twice updates the same payslips
rather than adding a second set. Crucially, **it reports who it left out, by name**: an
employee with no active structure comes back in `skipped` with the reason, because a
generation step that silently omits someone is how a person misses a payday.

**Payslips.** One person's month, carrying its own copy of everything it was computed from —
their name, code, department, the structure id and every component amount. Renaming an
employee or revising their salary cannot change what a payslip from March says.

Three judgements decide what a payslip says, and each is asserted directly in the contract
suite:

- **A missing attendance record is not an absence.** Loss of pay is counted only from days
  explicitly marked `absent` (one day) or `half_day` (half). A working day with no row at
  all is counted separately as `unmarked`, shown to the admin, and **paid in full**. Treating
  a gap in data as a deduction would turn a forgotten punch into a smaller salary, silently.
- **Pay in full, then deduct.** Earnings carry the structure's full monthly components and
  loss of pay is taken as its own line, so a payslip reads as "you earned this, we withheld
  that" rather than as figures that quietly do not match the contract.
- **A day of loss of pay costs a working day of salary**, not a thirtieth — gross ÷ working
  days in *that* month. A February absence costs more than an August one, which is what
  "a day's pay" actually means.

Gross, deductions, net and total CTC are generated columns here too. Net pay is *allowed* to
go negative while a run is being built, because an almost-entirely-unpaid month really can
owe the company money — but a payslip with a negative net cannot be finalised, and a run
holding one cannot be approved at all, however senior the person clicking. The column
records arithmetic; the policy lives in the controller. A hand edit flags the payslip as
adjusted, and the next `generate` leaves it alone rather than discarding the correction.

**Distribution Logs.** Every delivery attempt, successful or not. `skipped` ("no email
address on file") and `failed` ("the mailbox bounced") are different answers to an employee
asking where their payslip is, and both are recorded at the time. Payslips cannot be sent
before the run is approved — sending draft figures to forty people is not something that can
be taken back — and a second send without `resend` only picks up the ones that have not
gone.

Blockers and warnings are deliberately separate. A blocker — a draft payslip, a negative
net, no pay date — makes approval require an explicit override that is recorded as forced. A
warning, such as days with no attendance record, does not: the run is correct as it stands,
it is just worth telling someone. A list that cries wolf trains people to force everything.

The dashboard's **Full & Final Settlement** card reads `exit_settlements`, not a payroll
table. A final settlement *is* payroll — it is the last money a person is owed — and
offboarding already owns that row; copying the figures somewhere this screen could read its
own would create two answers to "what are we paying them", which is the one thing payroll
must not have.

There is no self-service surface at all, not even "my own payslip": every endpoint is admin
only, and an employee receives their payslip through the distribution step rather than from
an endpoint that would also have to be proved incapable of returning someone else's.

### Dashboards

**Admin** — live KPIs (present/absent/late/pending/active QRs/working hours), 7-day trend,
department breakdown, live activity feed over Socket.IO, full attendance browser with each
punch's selfie, workplace photo, map link, similarity score and device audit trail, the
approval queue, employee CRUD, the office's permanent attendance QR with a full-screen
reception display, QR scan history, office + geofence configuration, workplace reference image
management, leave and shift management, holiday calendar, manual attendance entry,
correction request review, candidate onboarding, CSV reports, and an append-only audit log.

**Employee** — today's state and a live working-hours counter, monthly present/absent/late
counts and attendance percentage, a month calendar and list view of attendance history with
their own photos and verification detail, leave requests, correction requests, shift/roster,
and the holiday calendar.

Employees cannot clock in from the dashboard. Attendance only ever originates from a
scanned QR code at the workplace — that is the point of the system.

---

## Architecture

```
D:\GenieAttendence
├── backend/                      Node 20+ / Express 4 / Supabase PostgreSQL
│   ├── src/
│   │   ├── config/               env loading + validation, database check
│   │   ├── models/               the 12 models, backed by src/db/supabase/
│   │   ├── controllers/          request handling, one file per resource
│   │   ├── routes/               route tables, auth + validation wiring
│   │   ├── middleware/           auth, RBAC, zod validation, uploads, rate limits, errors
│   │   ├── services/             attendance rules, background matching, storage, SMS, audit
│   │   ├── sockets/              authenticated Socket.IO gateway
│   │   ├── utils/                geofence maths, image similarity, tokens, timezone-safe dates
│   │   ├── app.js                Express app (helmet, CORS, compression, SPA serving)
│   │   └── server.js             HTTP server, Socket.IO, graceful shutdown
│   ├── scripts/
│   │   ├── seed.js               idempotent demo organisation
│   │   ├── e2e-test.js           128-assertion full-pipeline test
│   │   └── lib/syntheticImage.js deterministic test/seed imagery
│   └── uploads/                  local image storage (never served statically)
│
└── frontend/                     React 18 / Vite 6 / Tailwind 3
    └── src/
        ├── components/ui/        design-system kit
        ├── components/layout/    sidebar, topbar, dashboard shell
        ├── components/verify/    camera capture, step indicator
        ├── context/              auth, toasts
        ├── hooks/                useCamera, useGeolocation, useSocket
        ├── pages/public/         the QR verification flow
        ├── pages/admin/          admin dashboard
        ├── pages/employee/       employee portal
        └── services/api.js       single axios client + typed endpoint helpers
```

**Why no Python microservice.** Background similarity runs in-process via `sharp`: a
64-bit DCT perceptual hash, a 96-bucket RGB histogram, and an 8×8 luminance grid compared
by Pearson correlation. One runtime to install, no second process to keep alive, and no
"verification service unavailable" failure mode. The engine is isolated in
`backend/src/utils/imageSimilarity.js` behind `fingerprint()` / `compare()`, so swapping in
an OpenCV service later means reimplementing two functions.

---

## Quick start

### Prerequisites

- **Node.js 20+** (uses the global `fetch`/`FormData`/`File`)
- A **Supabase** project, and its `service_role` key

```bash
node -v        # v20 or later
```

The schema lives in `backend/supabase/migrations/`. Apply `001_schema.sql`
through `009_payroll.sql` in order, then load the data as described in
`backend/supabase/migrations/data/README.md`.

### Install

```bash
cd D:\GenieAttendence
npm run install:all
```

### Configure

```bash
# Backend
cd backend
copy .env.example .env          # macOS/Linux: cp .env.example .env
```

Generate three distinct secrets and paste them into `backend/.env`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Set `JWT_SECRET`, `VERIFICATION_JWT_SECRET` and `QR_JWT_SECRET` to three *different*
values. The server refuses to boot in production on placeholder secrets.

```bash
# Frontend
cd ..\frontend
copy .env.example .env
```

### Seed and run

```bash
cd D:\GenieAttendence
npm run seed:fresh      # demo org: 1 office, 2 shifts, 8 employees, 28 days of history
npm run dev             # API on :5000, web on :5173
```

Open <http://localhost:5173> and sign in:

| Role | Email | Password |
|------|-------|----------|
| Super Admin | `admin@genierealty.co` | `Admin@12345` |
| HR Admin | `hr@genierealty.co` | `HrAdmin@12345` |
| Employee | `arjun@genierealty.co` | `Employee@12345` |

**Change these before any real deployment.**

### Walk the QR flow on your laptop

1. Sign in as Super Admin → **QR Generator** → pick the office → **Generate**.
2. Open the generated `attendanceUrl` in a new tab (localhost counts as a secure
   context, so the camera and GPS work without HTTPS).
3. Enter employee ID `GR-1001`.
4. With `SMS_PROVIDER=console` the OTP is printed in the API terminal **and** shown on the
   screen in development.
5. Capture a selfie, capture any scene as the "workplace", allow location.
6. The seeded office is Mumbai BKC, so a laptop elsewhere will be refused — which is the
   geofence working. To test the success path, either edit the office coordinates to your
   own (**Admin → Office & Geofence → Use my current location**) or temporarily widen the
   radius.

Note: the seeded workplace references are *generated placeholder images*, so a photo of
your actual room will score low and land in the approval queue. Replace them with real
photos of your workplace under **Admin → Workplace References**.

---

## Testing the QR flow on a real phone (important)

This is the single most common thing to get wrong.

Browsers expose `getUserMedia` (camera) and `navigator.geolocation` **only in a secure
context**. `localhost` qualifies. `http://192.168.1.20:5173` does **not** — on a phone over
plain HTTP the camera API is simply absent, so the flow cannot work no matter what
permissions are granted.

The frontend detects this and shows a clear banner rather than failing mysteriously, but
you still need HTTPS to proceed.

### Local HTTPS over your Wi-Fi

`vite-plugin-mkcert` is already wired in and does the work for you.

**1. Find your LAN IP** — the one on your Wi-Fi adapter, not a virtual adapter:

```powershell
# Windows: the address on the interface holding the default route
Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1 |
  ForEach-Object { (Get-NetIPAddress -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).IPAddress }
```

`ipconfig` also works, but VirtualBox/VMware/Hyper-V adapters show up there too and a phone
cannot reach those.

**2. `frontend/.env`:**

```env
HOST=0.0.0.0
HTTPS=true
```

**3. `backend/.env`** — the QR encodes `FRONTEND_URL`, so it must be the address the phone
can reach. Use the IP from step 1:

```env
FRONTEND_URL=https://192.168.1.11:5173
CORS_ORIGINS=https://192.168.1.11:5173,https://localhost:5173,http://localhost:5173
```

> **If this goes stale, the server notices.** A DHCP lease changes and the address here
> stops existing, which would otherwise point every printed code at nothing — the phone
> shows only `ERR_CONNECTION_REFUSED`. So `/api/qr/*` checks the configured host against
> the addresses this machine actually holds, and substitutes the best current one when it
> does not match, keeping the scheme and port. The **Attendance QR** screen says which
> address it used and why, and offers the others when the machine sits on more than one
> network. Correct the value anyway — the substitution is a safety net, not the plan.

**4. Restart both.** On first run mkcert generates a certificate covering `localhost` plus
every local IP, and installs its CA into your Windows user store. You do **not** need to
regenerate the QR code — the URL is rebuilt from `FRONTEND_URL` on every read, so the
existing permanent code immediately points at the new address.

> **Your desktop URL changes.** Vite now serves HTTPS only, so `http://localhost:5173`
> stops responding. Use **`https://localhost:5173`**.

**5. Trust the certificate on the phone.** Your phone has never seen your machine's dev CA,
so it will show a certificate warning. Two options:

- **Install the CA (recommended).** A copy is served at
  `https://<your-ip>:5173/rootCA.crt`. Open that on the phone (bypass the warning once to
  download it), then:
  - **Android** — Settings → Security → Encryption & credentials → Install a certificate →
    **CA certificate**.
  - **iOS** — open the file to install the profile, then Settings → General → About →
    **Certificate Trust Settings** and switch it on. The second step is mandatory; iOS
    ignores the CA without it.
- **Bypass the warning** (Advanced → Proceed). Faster, but Chrome and Safari restrict
  powerful features on origins with certificate errors, so the camera may still refuse to
  open. If the camera step fails after bypassing, install the CA instead.

### Alternative: a tunnel

If the certificate dance is a nuisance, a tunnel gives you a publicly-trusted certificate
and no warnings on any device:

```bash
npx localtunnel --port 5173
# or: ngrok http 5173
```

Set `FRONTEND_URL` and `CORS_ORIGINS` to the HTTPS URL it prints. Needs internet, and the
URL changes each run — fine for a demo, not for production.

---

## Configuration reference

All backend settings live in `backend/.env`. See `.env.example` for the annotated template.

### Secrets

| Variable | Purpose |
|----------|---------|
| `JWT_SECRET` | Dashboard session tokens |
| `VERIFICATION_JWT_SECRET` | The short-lived token issued after OTP verification |
| `QR_JWT_SECRET` | Signs QR payload tokens |

Use three different long random values. In production the server throws on boot if any is
missing, shorter than 16 characters, or still a `change_me` placeholder.

### Attendance rules

| Variable | Default | Effect |
|----------|---------|--------|
| `DEFAULT_GEOFENCE_RADIUS_METERS` | `150` | Default radius for a new office |
| `MAX_LOCATION_ACCURACY_METERS` | `100` | A GPS fix less precise than this is refused outright |
| `DEFAULT_QR_VALIDITY_MINUTES` | `10` | Default QR lifetime |
| `FULL_DAY_MINUTES` | `480` | Full working day |
| `HALF_DAY_MINUTES` | `240` | Below this, a completed day is graded `half_day` |

### Background verification

| Variable | Default | Effect |
|----------|---------|--------|
| `BACKGROUND_PASS_THRESHOLD` | `0.72` | At or above this score → `verified` |
| `BACKGROUND_REVIEW_THRESHOLD` | `0.50` | Between the two → `pending_review` |
| `BACKGROUND_REQUIRED` | `true` | With no reference configured: `true` → `pending_review`, `false` → `skipped` |

Tuning: raise the pass threshold to be stricter at the cost of more review work; lower it
to reduce review volume at the cost of weaker checking. Per-reference overrides are
available in the admin UI. Measured behaviour of the shipped engine: an identical frame
scores `1.00`, the same room with rearranged wall contents `~0.95`, an unrelated location
`~0.37`.

### OTP and SMS

| Variable | Default | Notes |
|----------|---------|-------|
| `OTP_LENGTH` | `6` | |
| `OTP_TTL_MINUTES` | `5` | |
| `OTP_MAX_ATTEMPTS` | `5` | On exceeding it the code is burned, not just counted |
| `OTP_RESEND_COOLDOWN_SECONDS` | `30` | |
| `SMS_PROVIDER` | `console` | `console` \| `twilio` \| `msg91` |
| `OTP_EXPOSE_IN_RESPONSE` | `true` | Dev convenience. **Forced off whenever `NODE_ENV=production`**, regardless of this value |

Switching to real SMS needs no code change:

```env
SMS_PROVIDER=twilio
TWILIO_ACCOUNT_SID=ACxxxx
TWILIO_AUTH_TOKEN=xxxx
TWILIO_FROM_NUMBER=+15551234567
```

or, for Indian numbers:

```env
SMS_PROVIDER=msg91
MSG91_AUTH_KEY=xxxx
MSG91_TEMPLATE_ID=xxxx
```

### Email

| Variable | Default | Effect |
|----------|---------|--------|
| `EMAIL_PROVIDER` | `console` | `console` prints messages to the API log; `smtp` sends for real |
| `EMAIL_HOST` / `EMAIL_PORT` | `smtp.gmail.com` / `587` | 587 uses STARTTLS, 465 implicit TLS |
| `EMAIL_USER` / `EMAIL_PASSWORD` | — | For Gmail, `EMAIL_PASSWORD` must be a **16-character App Password** |
| `ADMIN_EMAIL` | — | Where operational alerts go |
| `OTP_VIA_EMAIL` | `false` | Also email the attendance OTP to employees who have an address on file |

What gets sent:

- **Attendance OTP** — a second delivery channel alongside SMS. Sent in parallel, not as a
  fallback, because an undelivered SMS is not reported synchronously. The employee is only
  blocked if *both* channels fail.
- **Review alert** to `ADMIN_EMAIL` when a punch fails the background check and lands in the
  approval queue.
- **Leave request** to `ADMIN_EMAIL` when an employee submits one, and the **decision** back
  to the employee when it is approved or rejected.

Every send is best-effort and never awaited in a request path. A mail failure is logged
loudly but cannot undo a recorded attendance or a saved leave request — the end-to-end
suite passes all 128 checks with SMTP deliberately broken.

**Gmail setup.** A normal account password will not work; Google returns
`535-5.7.8 Username and Password not accepted` and does not say why. You need:

1. **2-Step Verification enabled** on the account — App Passwords do not exist without it.
2. An App Password generated at <https://myaccount.google.com/apppasswords>.
3. That 16-character value (spaces optional) as `EMAIL_PASSWORD` in `.env`.

The server checks SMTP once at boot and prints the result in the startup banner, so a bad
credential is visible immediately rather than discovered hours later via silent
non-delivery:

```
  email         smtp — NOT WORKING: Invalid login: 535-5.7.8 ...
```

`GET /api/health` also reports `emailProvider` and `emailVerified`.

### Image storage

Default is local disk under `backend/uploads/`. Files are **not** served by
`express.static` — every read goes through `GET /api/files/:category/:filename`, which
requires a session and verifies the caller owns that specific image.

Cloudinary is wired behind the same interface:

```env
STORAGE_DRIVER=cloudinary
CLOUDINARY_CLOUD_NAME=xxxx
CLOUDINARY_API_KEY=xxxx
CLOUDINARY_API_SECRET=xxxx
```

Assets are uploaded as `type: private`, so the plain delivery URL is rejected and the app
mints short-lived signed URLs instead. Use Cloudinary (or any object store) on any platform
with an ephemeral filesystem — on Heroku, Render or a container without a mounted volume,
local uploads are lost on restart.

---

## Verification pipeline in detail

### QR tokens

A QR encodes `{FRONTEND_URL}/attend/<jwt>`. The JWT is signed with `QR_JWT_SECRET` and
carries the `QrCode` document id, the handle, and the purpose. **The signature only proves
the server issued it.** Validity is decided by reloading the document and checking:

- not revoked (`revokedAt`)
- enabled (`isActive`)
- unexpired (`expiresAt`, which is `null` on a permanent code and therefore never expires)
- under its scan ceiling (`maxScans`, `0` = unlimited on a permanent code)
- its office is active

This is what makes a permanent code revocable at all: the token for an office code is
signed with no `exp` claim and stays cryptographically valid forever, but **Replace this
code** sets `revokedAt` and every subsequent scan is refused at the database check. The
same mechanism makes "Revoke" instant for session codes too.

At most one live permanent code can exist per office, and that is enforced by a partial
unique index rather than application logic — two admins opening the screen simultaneously
would otherwise race and mint two "the one" codes:

```js
qrCodeSchema.index(
  { officeLocation: 1 },
  { unique: true, partialFilterExpression: { isPermanent: true, revokedAt: null } }
);
```

### OTP

Codes are generated with `crypto.randomBytes` and uniform rejection sampling, stored only
as a bcrypt hash, and expire in `OTP_TTL_MINUTES`. Requesting a new code retires every
outstanding code for that number. Three independent rate limits apply: per target mobile,
per IP, and per verify attempt. Exceeding the attempt ceiling expires the record so even
the correct code stops working.

### The verification token

On success the server issues a short-lived JWT binding **employee + QR + OTP record**
together. A token minted for one QR cannot be replayed against another, and the employee
identity is taken from the token rather than from any client field.

### Replay prevention

At submit the OTP record is consumed with a single conditional update:

```js
findOneAndUpdate(
  { _id: otpId, verified: true, consumedAt: null },
  { $set: { consumedAt: new Date() } }
)
```

Two concurrent submissions race here and exactly one wins; the loser gets
`SESSION_ALREADY_USED`. If the attendance write then fails, the consumption is released so
the employee can retry without a fresh SMS.

### Duplicate prevention

`Attendance` carries a unique compound index on `(employee, date)`, where `date` is a
`YYYY-MM-DD` key computed in the **office's** timezone — a 00:30 clock-in in Mumbai lands
on the Mumbai calendar day even when the API runs on a UTC host. Clock-in upserts on
`{ employee, date, clockIn: null }`; clock-out updates only
`{ clockIn: { $ne: null }, clockOut: null }`. A second clock-out updates nothing.

### Geofence

Haversine distance against the office coordinates. The employee's own reported GPS accuracy
is granted as tolerance, capped at the radius itself so a deliberately bad fix cannot widen
the fence without limit. Exactly `(0, 0)` is rejected as a failed GPS read rather than
trusted as a location.

### Background similarity

Three independent signals, because each fails differently:

| Signal | Weight | Robust to | Fooled by |
|--------|--------|-----------|-----------|
| 64-bit DCT perceptual hash | 0.45 | JPEG noise, resolution, mild blur | a photo of a photo |
| 96-bucket RGB histogram | 0.25 | geometry changes | lighting changes |
| 8×8 luminance grid, Pearson correlation | 0.30 | uniform brightness shifts | a similar layout elsewhere |

A frame below a minimum variance (covered lens, blown-out exposure, blank wall) is rejected
as unverifiable rather than scored. Each office may register several approved angles; the
best match wins.

---

## Data model

| Collection | Purpose | Notable constraints |
|------------|---------|---------------------|
| `users` | Dashboard logins | Unique email; `tokensValidFrom` invalidates tokens issued before a password change or deactivation |
| `employees` | Employee master | Unique `employeeId` and `mobile`; `maskedMobile` virtual |
| `attendance` | The record of record | **Unique `(employee, date)`**; embedded `clockIn`/`clockOut` punches each with location, background result, QR ref, device audit |
| `qrcodes` | QR lifecycle | Unique handle; `usages[]` for per-employee single use; `status` virtual |
| `otpverifications` | OTP state | Bcrypt-hashed code; TTL index; `consumedAt` is the replay guard |
| `officelocations` | Offices + geofence | Coordinate range validation; per-office timezone |
| `backgroundreferences` | Approved workplace photos | Stores the precomputed fingerprint, not just the image |
| `leaverequests` | Leave | Range validation; approval writes `on_leave` attendance days |
| `shifts` | Shift definitions | `HH:mm` validation; only one default, enforced in a pre-save hook |
| `attendancecorrections` | Correction requests | Requires at least one requested punch |
| `auditlogs` | Append-only trail | Indexed on action and time; records failures as well as successes |
| `holidays` | Holiday calendar | Unique `(date, officeLocation)` |
| `onboarding_candidates` | Hiring pipeline, before an employee exists | Unique `email`; `employee_id` stays null until the candidate is converted |
| `onboarding_documents` | Collected paperwork and its verdicts | Deliberately NOT unique per type — a rejected file stays beside its replacement |
| `onboarding_background_checks` | Identity, employment, criminal checks | Unique `(candidate, check_type)` — a re-run replaces the verdict |
| `onboarding_orientation_tasks` | Day-one checklist | Unique `(candidate, task)` |
| `exit_requests` | Resignations and the exit they open | Unique `exit_code`; a partial unique index allows only one exit per employee that is not rejected or withdrawn |
| `exit_clearances` | Per-department no-dues sign-off | Unique `(exit_request, department)`; `dues_amount` feeds the settlement |
| `exit_documents` | Relieving and experience letters, NOCs | Unique `(exit_request, doc_type)` — unlike onboarding, a reissued letter replaces the old one |
| `exit_settlements` | Full & final figures | Unique per exit; `gross_amount`, `total_deductions`, `net_amount` are generated columns the app cannot write |
| `salary_structures` | What an employee is contracted to be paid | One `active` row per employee (partial unique index); every total is a generated column |
| `payroll_runs` | One month of payroll as a unit of work | One live run per period; `period_key` is derived so `2026-3` can never be stored where `2026-03` was meant |
| `payslips` | One person's month | Unique `(run, employee)`; carries its own snapshot of the employee and the structure, so history cannot be rewritten by an edit elsewhere |
| `payroll_distribution_logs` | Every attempt to deliver a payslip | Records failures and skips as well as sends — "we tried and it bounced" is a different answer from "we sent it" |

Attendance denormalises `employeeId`, `employeeName`, `department` so historical records
stay accurate after an employee record is edited.

---

## API reference

Base URL `/api`. Responses are `{ success: true, data, meta? }` or
`{ success: false, error: { message, code, details? } }`. Error messages are written to be
shown directly to a non-technical user.

### Public — the only unauthenticated surface

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/public/session/:token` | Validate a scanned QR, return session + office info |
| `POST` | `/public/otp/request` | `{ token, identifier }` → send OTP |
| `POST` | `/public/otp/verify` | `{ token, identifier, otp }` → verification token + employee profile |
| `POST` | `/public/attendance/submit` | multipart: `selfie`, `workplace`, `verificationToken`, `latitude`, `longitude`, `accuracyMeters`, `consent` |

### Authenticated (selection)

| Method | Path | Role |
|--------|------|------|
| `POST` | `/auth/login` · `GET /auth/me` · `POST /auth/change-password` | any |
| `GET` | `/auth/users` · `POST /auth/users` · `PATCH /auth/users/:id/active` | super admin |
| `GET` | `/dashboard/admin` | admin |
| `GET` | `/dashboard/employee` | any employee |
| `GET` | `/qr/hosts` — the addresses this server answers on, and which one the QR carries | admin |
| `GET` | `/qr/primary?officeLocation=<id>[&host=<ip>]` — the office's one permanent code, created on first request (idempotent). `host` encodes a specific one of this machine's addresses | admin |
| `POST` | `/qr/primary/rotate` — revoke the permanent code and issue a replacement | admin |
| `POST` | `/qr/generate` · `GET /qr` · `GET /qr/:id` · `GET /qr/:id/png` · `PATCH /qr/:id/active` · `POST /qr/:id/regenerate` · `DELETE /qr/:id` | admin |
| `GET` | `/attendance` · `/attendance/:id` · `/attendance/today` · `/attendance/summary` · `/attendance/history` | own records; admin sees all |
| `GET` | `/attendance/pending` · `/attendance/report` · `/attendance/report.csv` | admin |
| `POST` | `/attendance/:id/review` · `/attendance/manual` | admin |
| `DELETE` | `/attendance/:id` | super admin (snapshotted to audit first) |
| `GET/POST/PUT/PATCH/DELETE` | `/employees` · `/locations` · `/backgrounds` · `/shifts` · `/holidays` | read: any · write: admin |
| `GET/POST` | `/leaves` · `/leaves/mine` · `/leaves/:id/review` · `/leaves/:id/cancel` | own; review is admin |
| `GET/POST` | `/corrections` · `/corrections/mine` · `/corrections/:id/review` | own; review is admin |
| `GET` | `/onboarding/stats` · `/onboarding/candidates` · `/onboarding/candidates/:id` · `/onboarding/candidates.csv` | admin |
| `POST/PUT/PATCH` | `/onboarding/candidates` · `/onboarding/candidates/:id` · `/onboarding/candidates/:id/stage` · `/onboarding/candidates/:id/convert` | admin |
| `POST/DELETE` | `/onboarding/candidates/:id/documents` · `/onboarding/documents/:id/review` · `/onboarding/documents/:id` | admin |
| `PUT` | `/onboarding/candidates/:id/checks/:type` · `/onboarding/candidates/:id/tasks/:task` | admin |
| `DELETE` | `/onboarding/candidates/:id` | super admin (snapshotted to audit; deletes the stored documents) |
| `GET` | `/offboarding/stats` · `/offboarding/requests` · `/offboarding/requests/:id` · `/offboarding/requests.csv` | admin |
| `POST/PUT/PATCH` | `/offboarding/requests` · `/offboarding/requests/:id` · `/offboarding/requests/:id/decision` · `/offboarding/requests/:id/stage` | admin |
| `POST` | `/offboarding/requests/:id/complete` · `/offboarding/requests/:id/reset-checklist` · `/offboarding/requests/:id/documents` · `/offboarding/requests/:id/settlement/pull-dues` | admin |
| `PUT` | `/offboarding/requests/:id/clearances/:department` · `/offboarding/requests/:id/documents/:docType` · `/offboarding/requests/:id/settlement` | admin |
| `DELETE` | `/offboarding/requests/:id` | super admin (refused once the exit is completed; snapshotted to audit) |
| `GET` | `/payroll/stats` · `/payroll/structures` · `/payroll/runs` · `/payroll/payslips` · `/payroll/logs` (+ `.csv` for each) | admin |
| `POST/PUT/PATCH` | `/payroll/structures` · `/payroll/structures/:id` · `/payroll/structures/:id/status` | admin |
| `POST/PUT/PATCH` | `/payroll/runs` · `/payroll/runs/:id` · `/payroll/runs/:id/generate` · `/payroll/runs/:id/status` | admin |
| `PUT/PATCH` | `/payroll/payslips/:id` · `/payroll/payslips/:id/status` | admin |
| `POST` | `/payroll/runs/:id/distribute` · `/payroll/payslips/:id/distribute` | admin (refused until the run is approved) |
| `DELETE` | `/payroll/runs/:id` · `/payroll/structures/:id` | super admin (a paid run, and a structure payslips were computed from, are refused) |
| `GET` | `/audit` · `/audit/actions` | admin |
| `GET` | `/files/:category/:filename` | authenticated **and** entitled to that image |
| `GET` | `/health` | public |

### Socket.IO

JWT-authenticated handshake. Rooms: `admins`, `employee:<id>`.
Events: `attendance:clock_in`, `attendance:clock_out`, `attendance:updated`,
`attendance:reviewed`.

---

## Security model

**Authentication and roles.** Three roles: `super_admin`, `hr_admin`, `employee`. Every
authenticated request re-reads the user from the database, so a deactivated account or a
demoted role takes effect immediately rather than when the token expires. Changing a
password bumps `tokensValidFrom`, invalidating every token issued earlier — including one
an attacker already holds.

**Attendance photos.** The most sensitive data here. There is no static mount on the uploads
directory. `GET /api/files/...` requires a session and proves entitlement: admins may read
any image; an employee may read only images referenced by their *own* attendance records.
Filenames are random, so a leaked URL discloses nothing about anyone else. Access is
denied with `404` rather than `403` where confirming existence would itself leak
information. Responses are `Cache-Control: private` so a shared proxy never serves one
employee's selfie to another. Path traversal is blocked both by a filename pattern check
and by resolved-path containment.

**Upload handling.** Files are buffered in memory, never written to a temp path, and
re-encoded through `sharp` before storage. That strips EXIF — including any embedded GPS,
which must not be trusted or retained — normalises orientation, caps dimensions, and
guarantees the stored bytes really are an image rather than a polyglot payload.

**Rate limiting.** Separate limiters for login (keyed on IP + email), OTP request (keyed on
target mobile *and* on IP), OTP verify, attendance submit, and a global API backstop.

**Enumeration resistance.** Sign-in returns one message for "no such user", "wrong
password" and "deactivated". OTP request returns one message whether or not the employee
exists.

**Input validation.** Every route validates with Zod and *replaces* the request property
with the parsed result, so handlers only see coerced, known-shaped data and unknown keys
are stripped — which is what prevents mass assignment through the body.

**CSV injection.** Report exports prefix any cell starting with `=`, `+`, `-` or `@` so an
employee name cannot become a spreadsheet formula.

**Audit trail.** Append-only, recording failures as well as successes, including failed
sign-ins, failed OTP attempts, and refused geofence checks with the measured distance.
Deleting an attendance record snapshots it into the audit log first.

**Consent.** The submit endpoint rejects a request without an explicit `consent` flag, and
the UI states plainly what is collected, who can see it, and that no facial recognition is
performed.

### Before you go live

- [ ] Replace all three secrets with fresh random values
- [ ] Change every seeded password; delete demo accounts
- [ ] `NODE_ENV=production` (forces `OTP_EXPOSE_IN_RESPONSE` off and enforces secret strength)
- [ ] Configure a real SMS provider
- [ ] Serve over HTTPS — mandatory, not advisory: the camera and GPS will not work otherwise
- [ ] Set real office coordinates and a sensible geofence radius
- [ ] Replace the seeded placeholder workplace references with real photos
- [ ] Set `CORS_ORIGINS` to your exact production origin
- [ ] Use object storage if the filesystem is ephemeral
- [ ] Keep `SUPABASE_SERVICE_ROLE_KEY` out of the frontend and out of version control
- [ ] Decide and document a retention period for attendance photos
- [ ] Confirm your jurisdiction's requirements for collecting employee location and imagery

---

## Automated end-to-end test

```bash
npm run seed:fresh
npm run test:e2e
```

135 assertions over the real database, real HTTP and real image processing. It walks the
full pipeline, then attacks each gate:

- forged, expired and revoked QR tokens
- unknown employee; employee from the wrong office
- wrong OTP, attempt ceiling, resend cooldown
- submission from 1,150 km away; a deliberately imprecise GPS fix; a missing consent flag
- replaying a consumed verification token
- a duplicate clock-in, and a third punch on a completed day
- a mismatched background routing to review rather than being lost
- unauthenticated photo access; one employee reading another's selfie; path traversal
- an employee calling admin endpoints

It also exercises the similarity engine directly, asserting an identical frame scores
`>0.99`, the same room with rearranged contents still passes, a different location scores
below the threshold, and the margin between them exceeds `0.15`.

```
ALL 128 CHECKS PASSED
```

---

## Deployment

### Single-origin (recommended)

In production the API serves the built SPA, so one origin and one certificate covers both —
which is what makes the HTTPS camera/GPS requirement easy to satisfy.

```bash
npm run build                     # frontend/dist
cd backend
set NODE_ENV=production           # Linux: export NODE_ENV=production
npm start
```

`app.js` then serves `frontend/dist` for all non-`/api` routes.

Set `FRONTEND_URL=https://attendance.yourcompany.com` — it is what gets encoded into every
QR code.

### Behind nginx

```nginx
server {
    listen 443 ssl http2;
    server_name attendance.yourcompany.com;

    ssl_certificate     /etc/letsencrypt/live/attendance.yourcompany.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/attendance.yourcompany.com/privkey.pem;

    # Selfie + workplace photo in one request
    client_max_body_size 20M;

    location / {
        proxy_pass         http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;      # Socket.IO
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host $host;
        proxy_set_header   X-Real-IP $remote_addr;
        proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
    }
}
```

`app.js` sets `trust proxy` in production so `req.ip` is the real client — without it, rate
limiting keys on the proxy address and one noisy client throttles everyone.

### Process management

```bash
npm install -g pm2
cd backend
pm2 start src/server.js --name genie-api
pm2 save && pm2 startup
```

The server handles `SIGTERM`/`SIGINT` gracefully: it stops accepting connections, lets
in-flight attendance writes finish, and force-exits after 10 seconds.

### Docker sketch

```dockerfile
FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache vips-dev            # sharp
COPY backend/package*.json ./backend/
RUN npm --prefix backend ci --omit=dev
COPY frontend/package*.json ./frontend/
RUN npm --prefix frontend ci
COPY . .
RUN npm --prefix frontend run build
ENV NODE_ENV=production
EXPOSE 5000
CMD ["node", "backend/src/server.js"]
```

Mount a volume at `/app/backend/uploads`, or use `STORAGE_DRIVER=cloudinary`.

---

## Operations and troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| "Your browser blocks the camera on insecure pages" | The page is on plain HTTP and not localhost. Serve over HTTPS — see [the phone section](#testing-the-qr-flow-on-a-real-phone-important). |
| Camera permission prompt never appears | Previously denied for this origin. Clear it via the padlock icon in the address bar; a page reload alone will not re-prompt. |
| "GPS signal is too weak" | Indoors, accuracy exceeds `MAX_LOCATION_ACCURACY_METERS`. Move near a window, or raise the limit if your building is genuinely difficult. |
| Everyone lands in the approval queue | The workplace references don't match reality. Replace them with real photos from several angles, or lower `BACKGROUND_PASS_THRESHOLD`. |
| "You appear to be N m from the office" at the office | Wrong office coordinates. Fix them with **Use my current location** in the admin UI. |
| QR opens but can't reach the API from a phone | `FRONTEND_URL` points at `localhost`. Set it to your LAN IP or public hostname, then **regenerate** the QR. |
| Selfies show as broken images | Those URLs need an `Authorization` header; use the app's authenticated image component rather than a bare `<img src>`. |
| Uploads vanish after a restart | Ephemeral filesystem. Mount a volume or switch to `STORAGE_DRIVER=cloudinary`. |
| `Supabase is not reachable: ... are not both set` | `SUPABASE_SERVICE_ROLE_KEY` is missing from `backend/.env`. Project Settings → API Keys → **service_role (secret)**. |
| `... is a "anon" key, not the service_role key` | The anon key was pasted into the service-role slot. Row-level security is default-deny, so it can read nothing. |
| `the schema is missing` | Apply `backend/supabase/migrations/001_schema.sql` through `008_offboarding.sql`, in order. |
| `535-5.7.8 Username and Password not accepted` | Gmail rejected the credentials. You need 2-Step Verification on, and a 16-character **App Password** — not the account password. If App Passwords repeatedly fail, 2-Step Verification is almost certainly not enabled: without it the option to create one does not exist, so whatever string you have will never authenticate. See [Email](#email). |
| Twilio `401 ... account ... with status 4 is not active` | The Twilio account is suspended or closed — not a credentials problem. Reactivate it in the Twilio console. Until then keep `SMS_PROVIDER=console`. |
| Nobody can request an OTP; every attempt returns a 502 | Both delivery channels are failing at once. The API only errors when *neither* SMS nor email gets through. Set `SMS_PROVIDER=console` to unblock attendance while you fix the provider. |
| Server refuses to boot in production | A placeholder or too-short secret. Generate three real ones. |
| OTP not received | With `SMS_PROVIDER=console` it only prints to the API log — that is expected. Configure Twilio or MSG91 for real delivery. |

### Health check

```bash
curl http://localhost:5000/api/health
```

Reports environment, the active storage driver and SMS provider — useful for confirming a
deployment picked up the configuration you intended.

---

## Known limitations

Stated plainly, because they matter for an attendance system that affects pay.

1. **No liveness detection.** A selfie proves a photo was taken in-browser at that moment.
   It does not prove a live person was in front of the lens — a printed photo or a screen
   held up to the camera would pass. Mitigating that needs a liveness model, which is out
   of scope here and would conflict with the no-biometrics constraint.
2. **Background matching is not identity.** It answers "does this look like the approved
   place?" A photo of a photo of the office can pass. It raises the effort required to
   cheat; it does not make it impossible.
3. **GPS can be spoofed.** A rooted or developer-mode device can report arbitrary
   coordinates. The accuracy ceiling and the audit trail make it detectable after the fact,
   not preventable.
4. **The QR code is not a secret.** Because each office's code is permanent, it can be
   photographed once and shared indefinitely. Possessing the link gets someone to the
   verification screen and no further — the geofence, OTP and workplace check still have to
   pass. If you want the code itself to be a meaningful barrier, use the short-lived session
   codes via `POST /api/qr/generate` instead; the API still supports them.
5. **Taken together**, these checks make casual buddy-punching impractical and leave an
   evidence trail for disputes. They are not proof of presence, and the system should not be
   described to employees as if they were.
6. **No offline mode.** An employee with no connectivity cannot mark attendance; use manual
   entry or a correction request.
7. **Timezone is per office.** An employee travelling between offices is graded against
   their assigned office's timezone.
8. **Shifts crossing midnight** are handled for working-hours calculation, but the day key
   still comes from the clock-in date.
9. **Photo retention is unbounded** by default. There is no automatic purge — decide a
   retention period and implement it before accumulating years of employee imagery.

---

## Licence

Provided as-is for deployment and modification. Review your jurisdiction's requirements for
employee monitoring, biometric-adjacent data and location collection before putting it into
production — in several jurisdictions collecting employee location and imagery requires
documented consent, a defined retention period, and a lawful basis.
