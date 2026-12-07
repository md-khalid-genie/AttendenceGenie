import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import api from '../../services/api';

/**
 * Attendance selfies and workplace photos are served only through the
 * authenticated `/api/files` route — there is no static mount — so a plain
 * `<img src>` has no Authorization header and comes back 401. Fetch the bytes
 * with the api client instead and render an object URL.
 */
export default function AuthImage({ src, alt = '', className = '' }) {
  const [objectUrl, setObjectUrl] = useState('');
  const [state, setState] = useState('loading');

  useEffect(() => {
    if (!src) {
      setObjectUrl('');
      setState('error');
      return undefined;
    }

    let cancelled = false;
    let created = '';
    setObjectUrl('');
    setState('loading');

    (async () => {
      try {
        // The api client already carries its own baseURL ('/api' by default),
        // and stored urls include that prefix, so it must not be sent twice.
        const path = src.startsWith('/api/') ? src.slice(4) : src;
        const blob = await api.get(path, { responseType: 'blob' });
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
        setState('ready');
      } catch {
        if (!cancelled) setState('error');
      }
    })();

    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [src]);

  if (state === 'loading') {
    return <div className={`skeleton ${className}`} aria-busy="true" aria-label={alt} />;
  }

  if (state === 'error') {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 bg-slateish-100
                    text-slateish-400 ${className}`}
        role="img"
        aria-label={alt ? `${alt} — image unavailable` : 'Image unavailable'}
      >
        <ImageOff size={20} />
        <span className="px-2 text-center text-[0.7rem] font-medium leading-tight">
          Image unavailable
        </span>
      </div>
    );
  }

  return <img src={objectUrl} alt={alt} className={className} />;
}
