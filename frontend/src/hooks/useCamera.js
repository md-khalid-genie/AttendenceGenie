import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Live camera access for the attendance selfie and workplace photo.
 *
 * Two things make this harder than it looks:
 *
 * 1. getUserMedia only exists in a *secure context*. On a phone hitting
 *    http://192.168.x.x there is no `navigator.mediaDevices` at all, so the
 *    failure looks like "browser not supported" rather than "use HTTPS". We
 *    detect that case explicitly and say so, because it is the single most
 *    common reason this flow fails on a real device.
 *
 * 2. Every stream must be stopped. A MediaStreamTrack left running keeps the
 *    camera LED on and, on iOS, blocks the next getUserMedia call. We stop
 *    tracks on unmount, on facing-mode switch, and after capture.
 */

export const CAMERA_STATUS = {
  IDLE: 'idle',
  REQUESTING: 'requesting',
  READY: 'ready',
  DENIED: 'denied',
  UNAVAILABLE: 'unavailable',
  ERROR: 'error',
};

function describeError(err) {
  switch (err?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        status: CAMERA_STATUS.DENIED,
        message:
          'Camera access was blocked. Tap the padlock or camera icon in your browser’s address bar, allow the camera, then try again.',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        status: CAMERA_STATUS.UNAVAILABLE,
        message: 'No camera was found on this device.',
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        status: CAMERA_STATUS.ERROR,
        message:
          'The camera is already in use by another app. Close any other app using the camera and try again.',
      };
    case 'OverconstrainedError':
      return {
        status: CAMERA_STATUS.ERROR,
        message: 'This camera cannot provide the required video format.',
      };
    case 'SecurityError':
      return {
        status: CAMERA_STATUS.UNAVAILABLE,
        message:
          'The camera is blocked because this page is not served over a secure (HTTPS) connection.',
      };
    default:
      return {
        status: CAMERA_STATUS.ERROR,
        message: err?.message || 'The camera could not be started.',
      };
  }
}

export function isSecureContextAvailable() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia);
}

/**
 * @param {{ facingMode?: 'user'|'environment', autoStart?: boolean }} options
 */
export function useCamera({ facingMode = 'user', autoStart = false } = {}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const [status, setStatus] = useState(CAMERA_STATUS.IDLE);
  const [error, setError] = useState('');
  const [currentFacing, setCurrentFacing] = useState(facingMode);
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);

  const stop = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    setStatus((s) => (s === CAMERA_STATUS.READY ? CAMERA_STATUS.IDLE : s));
  }, []);

  const start = useCallback(
    async (mode = currentFacing) => {
      setError('');

      if (typeof window === 'undefined') return false;

      if (!window.isSecureContext) {
        setStatus(CAMERA_STATUS.UNAVAILABLE);
        setError(
          'Your browser blocks the camera on insecure pages. This page must be opened over HTTPS (or on localhost) before attendance can be marked.'
        );
        return false;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus(CAMERA_STATUS.UNAVAILABLE);
        setError('This browser does not support in-page camera capture. Try Chrome or Safari.');
        return false;
      }

      // Release any previous stream before asking for a new one — iOS refuses
      // a second concurrent request.
      stop();
      setStatus(CAMERA_STATUS.REQUESTING);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            // `ideal`, not `exact`: a laptop has no 'environment' camera and
            // `exact` would hard-fail instead of falling back.
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 1280 },
          },
          audio: false,
        });

        streamRef.current = stream;
        setCurrentFacing(mode);

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          // iOS Safari needs both of these set on the element itself.
          videoRef.current.setAttribute('playsinline', 'true');
          videoRef.current.muted = true;
          await videoRef.current.play().catch(() => {
            /* autoplay rejection is recoverable; the poster frame still shows */
          });
        }

        setStatus(CAMERA_STATUS.READY);

        // Only offer a flip button if there really is more than one camera.
        navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => {
            setHasMultipleCameras(
              devices.filter((d) => d.kind === 'videoinput').length > 1
            );
          })
          .catch(() => {});

        return true;
      } catch (err) {
        const described = describeError(err);
        setStatus(described.status);
        setError(described.message);
        return false;
      }
    },
    [currentFacing, stop]
  );

  const switchCamera = useCallback(
    () => start(currentFacing === 'user' ? 'environment' : 'user'),
    [currentFacing, start]
  );

  /**
   * Grab the current frame as a JPEG Blob.
   *
   * The canvas is drawn from the *video's intrinsic* dimensions, not the CSS
   * box, so the saved image isn't squashed by the preview's aspect-ratio
   * styling. A front-camera preview is mirrored for the user's comfort but
   * must NOT be saved mirrored, so we never flip the canvas.
   */
  const capture = useCallback(async ({ maxDimension = 1280, quality = 0.9 } = {}) => {
    const video = videoRef.current;
    if (!video || !streamRef.current) {
      throw new Error('The camera is not running.');
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) {
      throw new Error('The camera is still warming up. Wait a moment and try again.');
    }

    const scale = Math.min(1, maxDimension / Math.max(vw, vh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vw * scale);
    canvas.height = Math.round(vh * scale);

    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Could not read the captured image.'))),
        'image/jpeg',
        quality
      );
    });

    return {
      blob,
      // Object URL for the preview; the caller must revoke it when done.
      previewUrl: URL.createObjectURL(blob),
      width: canvas.width,
      height: canvas.height,
      sizeBytes: blob.size,
    };
  }, []);

  useEffect(() => {
    if (autoStart) start(facingMode);
    // Always release the camera when the component goes away.
    return () => stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    videoRef,
    status,
    error,
    isReady: status === CAMERA_STATUS.READY,
    isRequesting: status === CAMERA_STATUS.REQUESTING,
    isDenied: status === CAMERA_STATUS.DENIED,
    isUnavailable: status === CAMERA_STATUS.UNAVAILABLE,
    currentFacing,
    hasMultipleCameras,
    start,
    stop,
    switchCamera,
    capture,
  };
}
