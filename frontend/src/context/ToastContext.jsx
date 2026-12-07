import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from 'lucide-react';

const ToastContext = createContext(null);

let nextId = 1;

const VARIANTS = {
  success: {
    icon: CheckCircle2,
    wrap: 'border-success/30 bg-white',
    iconClass: 'text-success',
    bar: 'bg-success',
  },
  error: {
    icon: XCircle,
    wrap: 'border-danger/30 bg-white',
    iconClass: 'text-danger',
    bar: 'bg-danger',
  },
  warning: {
    icon: AlertTriangle,
    wrap: 'border-warning/30 bg-white',
    iconClass: 'text-warning',
    bar: 'bg-warning',
  },
  info: {
    icon: Info,
    wrap: 'border-accent/30 bg-white',
    iconClass: 'text-accent',
    bar: 'bg-accent',
  },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const dismiss = useCallback((id) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((variant, message, { title, duration } = {}) => {
    const id = nextId++;
    // Errors stay longer — the user may need to read and act on them.
    const ms = duration ?? (variant === 'error' ? 7000 : 4000);
    setToasts((list) => [...list.slice(-4), { id, variant, message, title, duration: ms }]);
    return id;
  }, []);

  const toast = useMemo(
    () => ({
      success: (msg, opts) => push('success', msg, opts),
      error: (msg, opts) => push('error', msg, opts),
      warning: (msg, opts) => push('warning', msg, opts),
      info: (msg, opts) => push('info', msg, opts),
      /** Pass an ApiClientError straight through — it already carries a
       *  user-safe message from the server. */
      fromError: (err, fallback = 'Something went wrong.') =>
        push('error', err?.message || fallback),
      dismiss,
    }),
    [push, dismiss]
  );

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 top-4 z-[60] flex flex-col items-center gap-2 px-4
                   sm:inset-x-auto sm:right-5 sm:items-end"
        role="region"
        aria-label="Notifications"
      >
        {toasts.map((t) => (
          <Toast key={t.id} toast={t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function Toast({ toast, onDismiss }) {
  const variant = VARIANTS[toast.variant] || VARIANTS.info;
  const Icon = variant.icon;

  useEffect(() => {
    const timer = setTimeout(() => onDismiss(toast.id), toast.duration);
    return () => clearTimeout(timer);
  }, [toast.id, toast.duration, onDismiss]);

  return (
    <div
      className={`pointer-events-auto relative w-full max-w-sm overflow-hidden rounded-xl border
                  shadow-pop animate-slide-in-right ${variant.wrap}`}
      role={toast.variant === 'error' ? 'alert' : 'status'}
      aria-live={toast.variant === 'error' ? 'assertive' : 'polite'}
    >
      <div className={`absolute inset-y-0 left-0 w-1 ${variant.bar}`} />
      <div className="flex items-start gap-3 py-3 pl-4 pr-3">
        <Icon size={18} className={`mt-0.5 shrink-0 ${variant.iconClass}`} />
        <div className="min-w-0 flex-1">
          {toast.title && (
            <p className="text-sm font-semibold text-navy-900">{toast.title}</p>
          )}
          <p className="text-sm leading-snug text-slateish-700">{toast.message}</p>
        </div>
        <button
          type="button"
          onClick={() => onDismiss(toast.id)}
          className="-mr-1 shrink-0 rounded-lg p-1 text-slateish-400 transition hover:bg-slateish-100 hover:text-slateish-700"
          aria-label="Dismiss notification"
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside a <ToastProvider>');
  return ctx;
}
