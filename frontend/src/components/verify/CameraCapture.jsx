import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SwitchCamera,
} from 'lucide-react';
import { useCamera, CAMERA_STATUS } from '../../hooks/useCamera';
import { Button } from '../ui';

/**
 * Live camera capture used for both the selfie and the workplace photo.
 *
 * Deliberately offers NO file-picker fallback. The whole point of this step is
 * that the image was taken here and now; letting an employee upload a saved
 * photo would make the check meaningless. When the camera genuinely cannot be
 * used we say why and stop, rather than degrading to something weaker.
 *
 * @param {{
 *   mode: 'selfie' | 'workplace',
 *   title: string,
 *   instruction: string,
 *   onConfirm: (capture: {blob: Blob, previewUrl: string}) => void,
 *   onBack?: () => void,
 * }} props
 */
export default function CameraCapture({ mode, title, instruction, onConfirm, onBack }) {
  const isSelfie = mode === 'selfie';
  const camera = useCamera({ facingMode: isSelfie ? 'user' : 'environment' });

  const [capture, setCapture] = useState(null);
  const [busy, setBusy] = useState(false);
  const [captureError, setCaptureError] = useState('');

  /**
   * Release the preview blob on unmount only.
   *
   * Depending on `capture` here looked tidier but was wrong: confirming sets
   * `capture` to null, which fired the cleanup for the shot we had just
   * handed to the parent and revoked the URL still being displayed on the
   * review screen. Retake revokes explicitly instead, so nothing leaks.
   */
  const captureRef = useRef(null);
  captureRef.current = capture;
  useEffect(
    () => () => {
      if (captureRef.current?.previewUrl) {
        URL.revokeObjectURL(captureRef.current.previewUrl);
      }
    },
    []
  );

  const handleCapture = async () => {
    setCaptureError('');
    setBusy(true);
    try {
      const shot = await camera.capture({ maxDimension: 1280, quality: 0.9 });
      setCapture(shot);
      // Free the camera while the employee reviews the shot; it restarts on
      // retake. On iOS a stream left open here blocks the next step's camera.
      camera.stop();
    } catch (err) {
      setCaptureError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRetake = async () => {
    if (capture?.previewUrl) URL.revokeObjectURL(capture.previewUrl);
    setCapture(null);
    setCaptureError('');
    await camera.start();
  };

  const blocked =
    camera.status === CAMERA_STATUS.DENIED || camera.status === CAMERA_STATUS.UNAVAILABLE;

  return (
    <div>
      <h2 className="text-lg font-bold text-navy-900">{title}</h2>
      <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">{instruction}</p>

      {/* ── Not started ─────────────────────────────────────────── */}
      {camera.status === CAMERA_STATUS.IDLE && !capture && (
        <div className="mt-5">
          <div className="camera-frame flex items-center justify-center">
            <div className="px-8 text-center">
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 text-white">
                <Camera size={24} />
              </span>
              <p className="mt-3 text-[0.85rem] font-medium text-navy-100">
                {isSelfie
                  ? 'Your front camera will open'
                  : 'Your rear camera will open'}
              </p>
            </div>
          </div>
          <Button
            variant="accent"
            size="lg"
            block
            icon={Camera}
            className="mt-4"
            onClick={() => camera.start()}
          >
            Allow camera access
          </Button>
          <p className="mt-2 text-center text-[0.72rem] text-slateish-500">
            Your browser will ask for permission. Nothing is captured until you tap the
            shutter.
          </p>
        </div>
      )}

      {/* ── Blocked ─────────────────────────────────────────────── */}
      {blocked && (
        <div className="mt-5 rounded-xl border border-danger/25 bg-danger-soft p-4">
          <div className="flex gap-3">
            <ShieldAlert size={18} className="mt-0.5 shrink-0 text-danger" />
            <div>
              <p className="text-sm font-bold text-danger-dark">Camera unavailable</p>
              <p className="mt-1 text-[0.82rem] leading-relaxed text-danger-dark/90">
                {camera.error}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={RefreshCw}
            className="mt-3"
            onClick={() => camera.start()}
          >
            Try again
          </Button>
        </div>
      )}

      {/* ── Live preview ────────────────────────────────────────── */}
      {!capture && !blocked && camera.status !== CAMERA_STATUS.IDLE && (
        <div className="mt-5">
          <div className="camera-frame">
            <video
              ref={camera.videoRef}
              autoPlay
              playsInline
              muted
              // Mirror the front camera so the preview matches what the
              // employee sees in a mirror. The saved file is NOT mirrored.
              className={isSelfie ? 'selfie-mirror' : ''}
            />

            {camera.isRequesting && (
              <div className="absolute inset-0 flex items-center justify-center bg-navy-950/70">
                <div className="text-center">
                  <RefreshCw size={22} className="mx-auto animate-spin text-white" />
                  <p className="mt-2 text-[0.8rem] font-medium text-navy-100">
                    Starting camera…
                  </p>
                </div>
              </div>
            )}

            {/* Framing guide — an oval for a face, a grid for a room. */}
            {camera.isReady && isSelfie && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-[62%] w-[72%] rounded-[50%] border-2 border-dashed border-white/50" />
              </div>
            )}
            {camera.isReady && !isSelfie && (
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div key={i} className="border border-white/15" />
                ))}
              </div>
            )}

            {camera.isReady && camera.hasMultipleCameras && (
              <button
                type="button"
                onClick={camera.switchCamera}
                className="absolute right-3 top-3 rounded-full bg-navy-950/60 p-2.5 text-white backdrop-blur transition active:scale-95"
                aria-label="Switch camera"
              >
                <SwitchCamera size={18} />
              </button>
            )}
          </div>

          {camera.error && !blocked && (
            <p className="mt-2 text-[0.78rem] font-medium text-danger">{camera.error}</p>
          )}
          {captureError && (
            <p className="mt-2 text-[0.78rem] font-medium text-danger">{captureError}</p>
          )}

          <Button
            variant="accent"
            size="lg"
            block
            icon={Camera}
            className="mt-4"
            disabled={!camera.isReady}
            loading={busy}
            onClick={handleCapture}
          >
            {isSelfie ? 'Capture selfie' : 'Capture workplace photo'}
          </Button>

          {onBack && (
            <Button variant="ghost" size="sm" block className="mt-2" onClick={onBack}>
              Back
            </Button>
          )}
        </div>
      )}

      {/* ── Review ──────────────────────────────────────────────── */}
      {capture && (
        <div className="mt-5">
          <div className="camera-frame">
            <img src={capture.previewUrl} alt={isSelfie ? 'Captured selfie' : 'Captured workplace photo'} />
            <span className="absolute left-3 top-3 rounded-full bg-navy-950/60 px-2.5 py-1 text-[0.68rem] font-semibold text-white backdrop-blur">
              {Math.round(capture.sizeBytes / 1024)} KB · {capture.width}×{capture.height}
            </span>
          </div>

          <p className="mt-3 text-center text-[0.82rem] text-slateish-600">
            {isSelfie
              ? 'Is your face clearly visible and well lit?'
              : 'Does this clearly show your workplace surroundings?'}
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button variant="secondary" size="lg" icon={RotateCcw} onClick={handleRetake}>
              Retake
            </Button>
            <Button
              variant="success"
              size="lg"
              icon={Check}
              onClick={() => {
                // Hand the blob up; the parent owns it from here, so don't
                // revoke the URL in this component's cleanup path.
                const confirmed = capture;
                // Hand ownership to the parent BEFORE any state update.
                // React batches these, so this component often unmounts
                // without re-rendering — if the ref still pointed at the
                // shot, the unmount cleanup would revoke the very URL the
                // review screen is about to display.
                captureRef.current = null;
                setCapture(null);
                onConfirm(confirmed);
              }}
            >
              Use this
            </Button>
          </div>
        </div>
      )}

      {camera.status === CAMERA_STATUS.ERROR && !blocked && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-warning/25 bg-warning-soft p-3">
          <CameraOff size={16} className="mt-0.5 shrink-0 text-warning-dark" />
          <p className="text-[0.8rem] text-warning-dark">{camera.error}</p>
        </div>
      )}
    </div>
  );
}
