import { Link } from 'react-router-dom';
import { Camera, MapPin, QrCode, ScanLine, Smartphone } from 'lucide-react';

/**
 * Reached when someone opens /attend with no token — typically by typing the
 * URL, or by a QR scanner that stripped the path. There is nothing to verify
 * here, so the only useful thing this page can do is explain how to get a
 * valid link.
 */
export default function ScanLanding() {
  return (
    <div className="verify-shell px-4">
      <div className="flex w-full max-w-md flex-1 flex-col justify-center py-10">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-white">
            <QrCode size={19} />
          </span>
          <p className="text-[1.05rem] font-bold text-white">Genie Attendance</p>
        </div>

        <div className="verify-card p-7 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <ScanLine size={28} />
          </span>

          <h1 className="mt-5 text-xl font-bold text-navy-900">
            Scan the QR code at your workplace
          </h1>
          <p className="mt-2 text-[0.88rem] leading-relaxed text-slateish-600">
            Attendance is marked by scanning the code displayed at your office — the link
            it opens is unique and valid for a few minutes only.
          </p>

          <div className="mt-6 space-y-3 text-left">
            {[
              {
                icon: Smartphone,
                title: 'Open your phone camera',
                text: 'Point it at the QR code on the attendance display. Tap the link that appears.',
              },
              {
                icon: Camera,
                title: 'Verify and capture',
                text: 'Confirm the one-time code sent to your registered mobile, then take a selfie and a photo of your surroundings.',
              },
              {
                icon: MapPin,
                title: 'Allow location',
                text: 'Your GPS position confirms you are at the office. Attendance is recorded once every check passes.',
              },
            ].map(({ icon: Icon, title, text }, i) => (
              <div key={title} className="flex gap-3 rounded-xl bg-slateish-50 p-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-[0.75rem] font-bold text-navy-900 shadow-sm">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[0.82rem] font-bold text-navy-900">
                    <Icon size={14} className="text-accent" />
                    {title}
                  </p>
                  <p className="mt-0.5 text-[0.78rem] leading-relaxed text-slateish-600">
                    {text}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 rounded-xl border border-slateish-200 p-4">
            <p className="text-[0.8rem] font-semibold text-navy-900">
              No QR code available?
            </p>
            <p className="mt-1 text-[0.78rem] leading-relaxed text-slateish-600">
              Ask your HR administrator to display a current code, or to record your
              attendance manually for today.
            </p>
          </div>
        </div>

        <p className="mt-6 text-center text-[0.78rem] text-navy-300">
          Administrator or employee portal?{' '}
          <Link to="/login" className="font-semibold text-white underline">
            Sign in here
          </Link>
        </p>
      </div>
    </div>
  );
}
