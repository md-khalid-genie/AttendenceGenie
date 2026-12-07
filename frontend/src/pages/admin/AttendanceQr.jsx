import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  Check,
  Copy,
  Download,
  History,
  Infinity as InfinityIcon,
  Lock,
  Maximize2,
  QrCode as QrCodeIcon,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import api, { locationApi, qrApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { useSocket } from '../../hooks/useSocket';
import {
  Alert,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  ErrorState,
  Field,
  LoadingBlock,
  PageHeader,
  Select,
} from '../../components/ui';
import { timeAgo } from '../../utils/format';

/**
 * Each office has exactly ONE attendance QR code. It never expires and covers
 * both clock-in and clock-out, so it can be printed once and left on the wall.
 *
 * Because it is permanent, the code itself is not a security control — it can
 * be photographed and shared. What actually prevents a remote punch is the
 * geofence, the OTP to the employee's registered mobile, and the workplace
 * background match. This screen says so plainly, so nobody mistakes the code
 * for the protection.
 */
export default function AttendanceQr() {
  const toast = useToast();

  const [offices, setOffices] = useState([]);
  const [officeId, setOfficeId] = useState('');
  const [qr, setQr] = useState(null);

  const [loadingOffices, setLoadingOffices] = useState(true);
  const [loadingQr, setLoadingQr] = useState(false);
  const [error, setError] = useState(null);

  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [scansToday, setScansToday] = useState(0);
  // Which of the server's addresses to encode. Empty means "let the server
  // choose", which is right on a machine with one network.
  const [hostPick, setHostPick] = useState('');

  const copyTimer = useRef(null);

  // ── Offices ──────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await locationApi.list();
        if (cancelled) return;
        const active = (res.data || []).filter((o) => o.isActive !== false);
        setOffices(active);
        if (active.length) setOfficeId(String(active[0].id || active[0]._id));
      } catch (err) {
        if (!cancelled) setError(err);
      } finally {
        if (!cancelled) setLoadingOffices(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ── The office's permanent code ──────────────────────────────────
  const loadQr = useCallback(async () => {
    if (!officeId) return;
    setLoadingQr(true);
    setError(null);
    try {
      const res = await qrApi.primary(officeId, hostPick || undefined);
      setQr(res.data);
      setScansToday(0);
    } catch (err) {
      setError(err);
      setQr(null);
    } finally {
      setLoadingQr(false);
    }
  }, [officeId, hostPick]);

  useEffect(() => {
    loadQr();
  }, [loadQr]);

  // Live scan counter, so an admin watching the reception display can see the
  // code is actually being used.
  useSocket({
    'attendance:clock_in': () => setScansToday((n) => n + 1),
    'attendance:clock_out': () => setScansToday((n) => n + 1),
  });

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  // Escape leaves the full-screen reception display.
  useEffect(() => {
    if (!presenting) return undefined;
    const onKey = (e) => e.key === 'Escape' && setPresenting(false);
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [presenting]);

  // ── Actions ──────────────────────────────────────────────────────

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(qr.attendanceUrl);
      setCopied(true);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Your browser blocked the clipboard. Select the link and copy it manually.');
    }
  };

  const downloadPng = async () => {
    setDownloading(true);
    try {
      // The PNG route needs the bearer token, so a plain link would 401.
      const blob = await api.get(`/qr/${qr.id}/png`, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${qr.code}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${qr.code}.png — print it and display it at reception.`);
    } catch (err) {
      toast.fromError(err, 'Could not download the QR image.');
    } finally {
      setDownloading(false);
    }
  };

  const rotate = async () => {
    setRotating(true);
    try {
      const res = await qrApi.rotatePrimary(officeId);
      setQr(res.data);
      setRotateOpen(false);
      toast.success(
        `New code ${res.data.code} is live. The previous code stopped working immediately — replace any printed copies.`,
        { duration: 9000 }
      );
    } catch (err) {
      toast.fromError(err, 'Could not replace the code.');
    } finally {
      setRotating(false);
    }
  };

  /**
   * Everything standing between this code and a working scan, named plainly.
   *
   * Three separate things break a phone scan, and they fail in ways that look
   * identical from the admin's chair — the employee just says "nothing
   * happened". So each is called out on its own:
   *
   *  1. The address is one this machine does not answer on. The phone shows
   *     ERR_CONNECTION_REFUSED. The server now corrects this itself, so the
   *     note says what to fix rather than warning of a break.
   *  2. The page is plain HTTP on a LAN address. Browsers allow the camera and
   *     GPS only on a secure context — HTTPS, or localhost. So a localhost
   *     code is fine for testing here and gets no banner, while a LAN address
   *     over HTTP is unusable no matter how it is displayed.
   *  3. The certificate is for an IP address, so no public authority can sign
   *     it. The phone shows a warning, and until it is accepted Chrome treats
   *     the page as insecure and withholds the camera and GPS. The scan opens
   *     and then stalls, which is the most confusing failure of the three.
   */
  const notices = (() => {
    if (!qr?.attendanceUrl) return [];
    let u;
    try {
      u = new URL(qr.attendanceUrl);
    } catch {
      return [];
    }

    const host = qr.host;
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname);
    const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    const list = [];

    if (host?.source === 'unreachable') {
      list.push({
        level: 'danger',
        icon: AlertTriangle,
        title: 'This code points nowhere',
        body: `FRONTEND_URL is set to ${host.configured}, which this server does not answer on, and there is no network address to use instead. A phone scanning this gets "site can't be reached".`,
      });
    } else if (host?.source === 'auto') {
      list.push({
        level: 'warning',
        icon: AlertTriangle,
        title: 'FRONTEND_URL is out of date',
        body: `It still says ${host.configured}, an address this machine no longer holds — so the code was pointed at ${host.resolved} instead, which works. Set FRONTEND_URL to ${u.protocol}//${host.resolved} so the code does not depend on that correction.`,
      });
    }

    if (u.protocol !== 'https:' && !isLocal) {
      list.push({
        level: 'danger',
        icon: Lock,
        title: 'This code will not work on a phone',
        body: `It points at ${u.origin}, which is not HTTPS. Phones block the camera and GPS on an insecure page, so scanning it fails however it is displayed. Serve the site over HTTPS and set FRONTEND_URL.`,
      });
    } else if (u.protocol === 'https:' && isIp) {
      list.push({
        level: 'info',
        icon: ShieldAlert,
        title: 'Each phone must trust this certificate once',
        body: `No public authority can issue a certificate for a bare IP like ${u.hostname}, so a phone that has never seen this network shows a privacy warning. Clicking through is not enough: the browser still counts the page as insecure and withholds the camera and GPS, so the scan opens and then stalls at the selfie. Open ${u.origin}/rootCA.crt on the phone once, accept the warning that one time, and install the certificate it downloads. A real hostname with a public certificate removes the step for good.`,
      });
    }

    return list;
  })();

  const office = offices.find((o) => String(o.id || o._id) === String(officeId));

  // ── Render ───────────────────────────────────────────────────────

  if (loadingOffices) {
    return (
      <>
        <PageHeader title="Attendance QR" />
        <Card>
          <LoadingBlock label="Loading office locations…" />
        </Card>
      </>
    );
  }

  if (!offices.length) {
    return (
      <>
        <PageHeader title="Attendance QR" />
        <Card>
          <div className="p-8 text-center">
            <Building2 size={28} className="mx-auto text-slateish-400" />
            <h3 className="mt-3 text-base font-semibold text-navy-900">
              No office location yet
            </h3>
            <p className="mx-auto mt-1.5 max-w-sm text-sm text-slateish-500">
              A QR code is tied to an office so attendance can be checked against its
              geofence. Add your office first.
            </p>
            <Link to="/admin/locations">
              <Button variant="primary" className="mt-5" icon={Building2}>
                Add an office location
              </Button>
            </Link>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Attendance QR"
        subtitle="One permanent code per office. Print it, display it, and leave it up — it does not expire."
        actions={
          <Link to="/admin/qr/history">
            <Button variant="secondary" icon={History}>
              Scan history
            </Button>
          </Link>
        }
      />

      {offices.length > 1 && (
        <Card className="mb-5">
          <div className="p-5">
            <Field label="Office location">
              <Select value={officeId} onChange={(e) => setOfficeId(e.target.value)}>
                {offices.map((o) => (
                  <option key={o.id || o._id} value={o.id || o._id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </Card>
      )}

      {error && (
        <Card>
          <ErrorState message={error.message} onRetry={loadQr} />
        </Card>
      )}

      {loadingQr && !qr && (
        <Card>
          <LoadingBlock label="Loading this office's attendance code…" />
        </Card>
      )}

      {qr && !error && (
        <div className="grid gap-5 lg:grid-cols-5">
          {/* ── The code ───────────────────────────────────────── */}
          <Card className="lg:col-span-3">
            <CardHeader
              title={office?.name || 'Attendance code'}
              subtitle={office?.address}
              icon={QrCodeIcon}
              action={
                <span className="badge-success">
                  <InfinityIcon size={12} />
                  Never expires
                </span>
              }
            />

            <div className="p-6">
              <div className="mx-auto max-w-sm rounded-2xl border border-slateish-200 bg-white p-5 shadow-card">
                <img
                  src={qr.qrImage}
                  alt={`Attendance QR code ${qr.code}`}
                  className="w-full"
                  style={{ imageRendering: 'pixelated' }}
                />
                <p className="mt-3 text-center font-mono text-lg font-bold tracking-wider text-navy-900">
                  {qr.code}
                </p>
                <p className="mt-0.5 text-center text-[0.72rem] font-semibold uppercase tracking-wider text-slateish-400">
                  Clock in &amp; clock out
                </p>
              </div>

              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <Button variant="primary" icon={Maximize2} onClick={() => setPresenting(true)}>
                  Display full screen
                </Button>
                <Button
                  variant="secondary"
                  icon={Download}
                  loading={downloading}
                  onClick={downloadPng}
                >
                  Download PNG
                </Button>
                <Button variant="ghost" icon={RefreshCw} onClick={loadQr} loading={loadingQr}>
                  Refresh
                </Button>
              </div>

              {/* Link */}
              <div className="mt-6">
                <p className="label">Link this code opens</p>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={qr.attendanceUrl}
                    onFocus={(e) => e.target.select()}
                    className="input flex-1 font-mono text-[0.72rem]"
                  />
                  <Button
                    variant={copied ? 'success' : 'secondary'}
                    icon={copied ? Check : Copy}
                    onClick={copyLink}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              </div>

              {/*
                On a laptop the "network" is rarely one network: there is the
                office Wi-Fi, and then a handful of virtual adapters from VPNs,
                hotspots and WSL that look identical in a list but that a phone
                cannot reach. The server ranks them and picks, which is right
                nearly always — this is the escape hatch for when it is not.
              */}
              {qr.host?.candidates?.length > 1 && (
                <div className="mt-4">
                  <Field
                    label="Network this code points at"
                    hint="Choose the network your employees' phones are on. A virtual adapter is reachable from this machine only."
                  >
                    <Select
                      value={hostPick || qr.host.resolved.split(':')[0]}
                      onChange={(e) => setHostPick(e.target.value)}
                      disabled={loadingQr}
                    >
                      {qr.host.candidates.map((c) => (
                        <option key={c.address} value={c.address}>
                          {c.address} — {c.interface}
                          {c.virtual ? ' (virtual)' : ''}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              )}

              {notices.map((n) => (
                <div key={n.title} className="mt-4">
                  <Alert variant={n.level} title={n.title} icon={n.icon}>
                    {n.body}
                  </Alert>
                </div>
              ))}
            </div>
          </Card>

          {/* ── Context ────────────────────────────────────────── */}
          <div className="space-y-5 lg:col-span-2">
            <Card>
              <CardHeader title="How employees use it" icon={Smartphone} />
              <ol className="space-y-3 p-5">
                {[
                  'They scan this code with their phone camera — no app, no sign-in.',
                  'They enter their employee ID or mobile and confirm a one-time code.',
                  'They take a live selfie and a photo of the workplace around them.',
                  'Their phone sends a GPS fix, which must land inside the office geofence.',
                ].map((text, i) => (
                  <li key={text} className="flex gap-3">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-navy-100 text-[0.72rem] font-bold text-navy-800">
                      {i + 1}
                    </span>
                    <span className="text-[0.84rem] leading-relaxed text-slateish-600">
                      {text}
                    </span>
                  </li>
                ))}
              </ol>
              <div className="border-t border-slateish-200 px-5 py-3">
                <p className="text-[0.78rem] text-slateish-500">
                  The same code handles both clock-in and clock-out. The system works out
                  which one is due from the employee&apos;s day so far.
                </p>
              </div>
            </Card>

            <Card>
              <CardHeader title="Usage" icon={History} />
              <div className="divide-y divide-slateish-100 px-5">
                <Row label="Points at" value={qr.host?.resolved || '—'} />
                <Row label="Total scans" value={qr.scanCount ?? 0} />
                <Row label="Scans since you opened this page" value={scansToday} />
                <Row label="In use since" value={timeAgo(qr.createdAt)} />
                <Row label="Geofence" value={office ? `${office.geofenceRadiusMeters} m` : '—'} />
              </div>
            </Card>

            {/* The honest part. */}
            <Card>
              <CardHeader title="What protects this" icon={ShieldCheck} />
              <div className="p-5">
                <p className="text-[0.84rem] leading-relaxed text-slateish-600">
                  A permanent code can be photographed and shared, so the code itself is
                  not what stops someone marking attendance from home. These are:
                </p>
                <ul className="mt-3 space-y-2">
                  {[
                    'The GPS geofence around this office',
                    'A one-time code sent to the registered mobile number',
                    'A workplace photo matched against your approved references',
                  ].map((t) => (
                    <li key={t} className="flex gap-2.5 text-[0.82rem] text-slateish-700">
                      <ShieldCheck size={14} className="mt-0.5 shrink-0 text-success" />
                      {t}
                    </li>
                  ))}
                </ul>
                <div className="mt-4 border-t border-slateish-100 pt-4">
                  <p className="text-[0.8rem] leading-relaxed text-slateish-500">
                    If you believe a copy has leaked somewhere it shouldn&apos;t be, replace
                    it. The old code stops working immediately and any printed copies must
                    be swapped.
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={RotateCcw}
                    className="mt-3"
                    onClick={() => setRotateOpen(true)}
                  >
                    Replace this code
                  </Button>
                </div>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* ── Reception display ─────────────────────────────────── */}
      {presenting && qr && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-navy-950 p-6">
          <button
            type="button"
            onClick={() => setPresenting(false)}
            className="absolute right-5 top-5 rounded-xl p-2.5 text-navy-300 transition hover:bg-white/10 hover:text-white"
            aria-label="Exit full screen"
          >
            <X size={22} />
          </button>

          <p className="mb-6 text-center text-xl font-bold text-white sm:text-2xl">
            Scan to mark your attendance
          </p>

          <div className="rounded-3xl bg-white p-6 shadow-pop">
            <img
              src={qr.qrImage}
              alt={`Attendance QR code ${qr.code}`}
              className="h-[min(62vh,62vw)] w-[min(62vh,62vw)]"
              style={{ imageRendering: 'pixelated' }}
            />
          </div>

          <p className="mt-6 font-mono text-xl font-bold tracking-[0.2em] text-white">
            {qr.code}
          </p>
          <p className="mt-2 text-center text-sm text-navy-300">
            {office?.name} · Clock in &amp; clock out
          </p>
          <p className="mt-6 text-center text-[0.75rem] text-navy-400">
            Press Esc to exit
          </p>
        </div>
      )}

      <ConfirmDialog
        open={rotateOpen}
        onClose={() => setRotateOpen(false)}
        onConfirm={rotate}
        loading={rotating}
        title="Replace this attendance code?"
        confirmLabel="Replace code"
        message={`${qr?.code} will stop working the moment you confirm, and a new code takes its place. Anyone scanning a printed copy of the old code will be turned away, so make sure you can reprint and swap every display before you do this.`}
      />
    </>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <span className="text-[0.78rem] font-medium text-slateish-500">{label}</span>
      <span className="text-[0.85rem] font-semibold tnum text-navy-900">{value}</span>
    </div>
  );
}
