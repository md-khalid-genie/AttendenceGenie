import { Link } from 'react-router-dom';
import { ArrowRight, QrCode, ScanLine } from 'lucide-react';

/**
 * This route sits outside DashboardLayout, so it carries its own brand shell.
 * The most likely way to land here is a stale QR link, so that gets a proper
 * explanation rather than a generic "page not found".
 */
export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-navy-900 px-5 py-12">
      <div
        className="pointer-events-none fixed inset-0 opacity-[0.07]"
        style={{
          backgroundImage: 'radial-gradient(circle at 1px 1px, white 1px, transparent 0)',
          backgroundSize: '28px 28px',
        }}
        aria-hidden="true"
      />

      <div className="relative w-full max-w-md">
        <div className="mb-8 flex items-center justify-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-accent text-white">
            <QrCode size={22} />
          </span>
          <div>
            <p className="text-base font-bold text-white">Genie Attendance</p>
            <p className="text-[0.7rem] font-medium uppercase tracking-wider text-navy-300">
              Smart Attendance Management
            </p>
          </div>
        </div>

        <div className="rounded-3xl bg-white p-7 shadow-pop sm:p-8">
          <p className="text-5xl font-bold tnum text-navy-200">404</p>
          <h1 className="mt-2 text-xl font-bold text-navy-900">This page doesn&apos;t exist</h1>
          <p className="mt-2 text-[0.9rem] leading-relaxed text-slateish-500">
            The address you opened isn&apos;t part of Genie Attendance. It may have been mistyped,
            or the link you followed may be out of date.
          </p>

          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-slateish-200 bg-slateish-50 p-4">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-accent shadow-sm">
              <ScanLine size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-[0.85rem] font-bold text-navy-900">Did you arrive from a QR code?</p>
              <p className="mt-1 text-[0.82rem] leading-relaxed text-slateish-500">
                Attendance QR codes expire for security, and a screenshot or a saved photo of an
                old code will no longer work. Scan the code currently on display at your workplace
                to open the verification page again.
              </p>
            </div>
          </div>

          <Link
            to="/login"
            className="btn-primary btn-block mt-6"
          >
            Go to sign in
            <ArrowRight size={16} aria-hidden="true" />
          </Link>

          <p className="mt-4 text-center text-[0.75rem] text-slateish-400">
            Still stuck? Contact your HR administrator.
          </p>
        </div>
      </div>
    </div>
  );
}
