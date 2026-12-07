import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { initials } from '../../utils/format';

/* ── Buttons ──────────────────────────────────────────────────────────── */

export function Button({
  variant = 'primary',
  size,
  loading = false,
  icon: Icon,
  iconRight: IconRight,
  block = false,
  className = '',
  children,
  disabled,
  ...rest
}) {
  const variants = {
    primary: 'btn-primary',
    accent: 'btn-accent',
    secondary: 'btn-secondary',
    ghost: 'btn-ghost',
    danger: 'btn-danger',
    success: 'btn-success',
  };
  const sizes = { sm: 'btn-sm', lg: 'btn-lg' };

  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={`${variants[variant] || variants.primary} ${sizes[size] || ''} ${
        block ? 'btn-block' : ''
      } ${className}`}
      {...rest}
    >
      {loading ? (
        <Loader2 size={16} className="animate-spin" aria-hidden="true" />
      ) : (
        Icon && <Icon size={16} aria-hidden="true" />
      )}
      {children}
      {IconRight && !loading && <IconRight size={16} aria-hidden="true" />}
    </button>
  );
}

/* ── Surfaces ─────────────────────────────────────────────────────────── */

export function Card({ className = '', children, ...rest }) {
  return (
    <div className={`card ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action, icon: Icon }) {
  return (
    <div className="card-header">
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-navy-50 text-navy-700">
            <Icon size={17} />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="card-title truncate">{title}</h3>
          {subtitle && (
            <p className="mt-0.5 truncate text-[0.78rem] text-slateish-500">{subtitle}</p>
          )}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, breadcrumb }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {breadcrumb && (
          <p className="mb-1 text-[0.72rem] font-semibold uppercase tracking-wider text-slateish-400">
            {breadcrumb}
          </p>
        )}
        <h1 className="text-xl font-bold text-navy-900 sm:text-2xl">{title}</h1>
        {subtitle && (
          <p className="mt-1 max-w-2xl text-sm text-slateish-500 text-balance">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ── Stat tile ────────────────────────────────────────────────────────── */

/**
 * The dashboard KPI card. `tone` colours only the icon chip, never the card
 * body — a wall of coloured cards reads as a warning, not information.
 */
export function StatCard({
  label,
  value,
  sublabel,
  icon: Icon,
  tone = 'navy',
  trend,
  loading = false,
  onClick,
}) {
  const tones = {
    navy: 'bg-navy-50 text-navy-700',
    accent: 'bg-accent-soft text-accent-dark',
    success: 'bg-success-soft text-success-dark',
    warning: 'bg-warning-soft text-warning-dark',
    danger: 'bg-danger-soft text-danger-dark',
    neutral: 'bg-slateish-100 text-slateish-600',
  };

  const Wrapper = onClick ? 'button' : 'div';

  return (
    <Wrapper
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`card p-5 text-left transition-all duration-200 ${
        onClick ? 'hover:shadow-card-hover hover:-translate-y-0.5 cursor-pointer' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            {label}
          </p>
          {loading ? (
            <div className="skeleton mt-2 h-8 w-20" />
          ) : (
            <p className="mt-1.5 text-2xl font-bold tnum text-navy-900">{value}</p>
          )}
          {sublabel && !loading && (
            <p className="mt-1 truncate text-[0.78rem] text-slateish-500">{sublabel}</p>
          )}
          {trend != null && !loading && (
            <p
              className={`mt-1.5 text-[0.75rem] font-semibold ${
                trend >= 0 ? 'text-success' : 'text-danger'
              }`}
            >
              {trend >= 0 ? '▲' : '▼'} {Math.abs(trend)}% vs last period
            </p>
          )}
        </div>
        {Icon && (
          <span
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
              tones[tone] || tones.navy
            }`}
          >
            <Icon size={20} />
          </span>
        )}
      </div>
    </Wrapper>
  );
}

/* ── Badges ───────────────────────────────────────────────────────────── */

export function Badge({ variant = 'neutral', icon: Icon, children, className = '' }) {
  const variants = {
    success: 'badge-success',
    warning: 'badge-warning',
    danger: 'badge-danger',
    info: 'badge-info',
    neutral: 'badge-neutral',
  };
  return (
    <span className={`${variants[variant] || variants.neutral} ${className}`}>
      {Icon && <Icon size={12} />}
      {children}
    </span>
  );
}

/** Pass a pre-resolved class from format.js's STATUS_BADGE / VERIFICATION_BADGE. */
export function StatusPill({ badgeClass = 'badge-neutral', children, icon: Icon }) {
  return (
    <span className={badgeClass}>
      {Icon && <Icon size={12} />}
      {children}
    </span>
  );
}

/* ── Forms ────────────────────────────────────────────────────────────── */

export function Field({ label, error, hint, required, children, className = '' }) {
  return (
    <div className={className}>
      {label && (
        <label className="label">
          {label}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </label>
      )}
      {children}
      {error && <p className="field-error">{error}</p>}
      {hint && !error && <p className="hint">{hint}</p>}
    </div>
  );
}

// forwardRef so callers can focus the field — the OTP step autofocuses it.
export const Input = forwardRef(function Input({ error, className = '', ...rest }, ref) {
  return (
    <input ref={ref} className={`input ${error ? 'input-error' : ''} ${className}`} {...rest} />
  );
});

export function Textarea({ error, className = '', rows = 3, ...rest }) {
  return (
    <textarea
      rows={rows}
      className={`input resize-y ${error ? 'input-error' : ''} ${className}`}
      {...rest}
    />
  );
}

export function Select({ error, className = '', children, ...rest }) {
  return (
    <select className={`select ${error ? 'input-error' : ''} ${className}`} {...rest}>
      {children}
    </select>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search…', className = '' }) {
  return (
    <div className={`relative ${className}`}>
      <Search
        size={16}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
      />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="input pl-9"
      />
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={`inline-flex items-center gap-2.5 ${
        disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
      }`}
    >
      <span className="relative inline-flex">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={Boolean(checked)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span
          className="h-6 w-11 rounded-full bg-slateish-300 transition-colors
                     peer-checked:bg-success peer-focus-visible:ring-2
                     peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2"
        />
        <span
          className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white
                     shadow transition-transform peer-checked:translate-x-5"
        />
      </span>
      {label && <span className="text-sm font-medium text-slateish-700">{label}</span>}
    </label>
  );
}

/* ── Modal ────────────────────────────────────────────────────────────── */

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }) {
  const panelRef = useRef(null);

  // Escape to close, and keep the page behind from scrolling under the dialog.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const sizes = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-navy-950/50
                 p-0 backdrop-blur-sm animate-fade-in sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        // Close on backdrop click, but not when a drag started inside.
        if (!panelRef.current?.contains(e.target)) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`w-full ${sizes[size]} animate-slide-up rounded-t-3xl bg-white shadow-pop
                    sm:rounded-2xl`}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slateish-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-navy-900">{title}</h2>
            {subtitle && <p className="mt-0.5 text-sm text-slateish-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="-mr-1 rounded-lg p-1.5 text-slateish-400 transition hover:bg-slateish-100 hover:text-slateish-700"
            aria-label="Close dialog"
          >
            <X size={18} />
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-slateish-200 px-5 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  variant = 'danger',
  loading = false,
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant={variant} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
          <AlertTriangle size={18} />
        </span>
        <p className="text-sm leading-relaxed text-slateish-700">{message}</p>
      </div>
    </Modal>
  );
}

/* ── State placeholders ───────────────────────────────────────────────── */

export function EmptyState({ icon: Icon = Inbox, title, message, action }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slateish-100 text-slateish-400">
        <Icon size={24} />
      </span>
      <h3 className="mt-4 text-base font-semibold text-navy-900">{title}</h3>
      {message && (
        <p className="mt-1.5 max-w-sm text-sm text-slateish-500 text-balance">{message}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-danger-soft text-danger">
        <AlertTriangle size={24} />
      </span>
      <h3 className="mt-4 text-base font-semibold text-navy-900">Could not load this</h3>
      <p className="mt-1.5 max-w-sm text-sm text-slateish-500 text-balance">{message}</p>
      {onRetry && (
        <Button variant="secondary" className="mt-5" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Spinner({ size = 20, className = '' }) {
  return <Loader2 size={size} className={`animate-spin text-accent ${className}`} />;
}

export function LoadingBlock({ label = 'Loading…', className = '' }) {
  return (
    <div className={`flex items-center justify-center gap-3 py-14 ${className}`}>
      <Spinner />
      <span className="text-sm font-medium text-slateish-500">{label}</span>
    </div>
  );
}

export function SkeletonRows({ rows = 5, cols = 4 }) {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex gap-3">
          {Array.from({ length: cols }).map((__, c) => (
            <div key={c} className="skeleton h-9 flex-1" />
          ))}
        </div>
      ))}
    </div>
  );
}

/* ── Avatar ───────────────────────────────────────────────────────────── */

export function Avatar({ name, src, size = 36, className = '' }) {
  const [failed, setFailed] = useState(false);
  const showImage = src && !failed;

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full
                  bg-navy-100 font-semibold text-navy-700 ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      title={name}
    >
      {showImage ? (
        <img
          src={src}
          alt={name || ''}
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        initials(name)
      )}
    </span>
  );
}

/* ── Pagination ───────────────────────────────────────────────────────── */

export function Pagination({ page, pages, total, limit, onPage }) {
  if (!pages || pages <= 1) {
    return total ? (
      <p className="px-4 py-3 text-[0.78rem] text-slateish-500">
        {total} record{total === 1 ? '' : 's'}
      </p>
    ) : null;
  }

  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slateish-200 px-4 py-3">
      <p className="text-[0.78rem] text-slateish-500">
        Showing <span className="font-semibold text-slateish-700 tnum">{from}</span>–
        <span className="font-semibold text-slateish-700 tnum">{to}</span> of{' '}
        <span className="font-semibold text-slateish-700 tnum">{total}</span>
      </p>
      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="sm"
          icon={ChevronLeft}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          Prev
        </Button>
        <span className="px-3 text-[0.8rem] font-semibold text-slateish-600 tnum">
          {page} / {pages}
        </span>
        <Button
          variant="secondary"
          size="sm"
          iconRight={ChevronRight}
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

/* ── Tabs ─────────────────────────────────────────────────────────────── */

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="mb-5 flex gap-1 overflow-x-auto border-b border-slateish-200" role="tablist">
      {tabs.map((tab) => {
        const isActive = tab.value === active;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(tab.value)}
            className={`relative whitespace-nowrap px-4 py-2.5 text-sm font-semibold transition-colors ${
              isActive ? 'text-navy-900' : 'text-slateish-500 hover:text-slateish-700'
            }`}
          >
            {tab.label}
            {tab.count != null && (
              <span
                className={`ml-2 rounded-full px-1.5 py-0.5 text-[0.68rem] tnum ${
                  isActive ? 'bg-navy-100 text-navy-700' : 'bg-slateish-200 text-slateish-600'
                }`}
              >
                {tab.count}
              </span>
            )}
            {isActive && (
              <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-navy-900" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ── Misc ─────────────────────────────────────────────────────────────── */

/** Inline key/value row used throughout the detail drawers. */
export function DetailRow({ label, children, mono = false }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-slateish-100 py-2.5 last:border-b-0">
      <span className="shrink-0 text-[0.78rem] font-medium text-slateish-500">{label}</span>
      <span
        className={`min-w-0 text-right text-[0.85rem] font-semibold text-navy-900 ${
          mono ? 'font-mono text-[0.78rem]' : ''
        }`}
      >
        {children ?? '—'}
      </span>
    </div>
  );
}

export function ProgressBar({ value, max = 100, tone = 'accent', showLabel = false }) {
  const pct = Math.max(0, Math.min(100, (Number(value) / max) * 100));
  const tones = {
    accent: 'bg-accent',
    success: 'bg-success',
    warning: 'bg-warning',
    danger: 'bg-danger',
    navy: 'bg-navy-700',
  };
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slateish-200">
        <div
          className={`h-full rounded-full transition-all duration-500 ${tones[tone] || tones.accent}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {showLabel && (
        <span className="w-10 shrink-0 text-right text-[0.75rem] font-semibold tnum text-slateish-600">
          {Math.round(pct)}%
        </span>
      )}
    </div>
  );
}

export function Alert({ variant = 'info', title, children, icon: Icon, onDismiss }) {
  const variants = {
    info: 'border-accent/25 bg-accent-soft text-accent-dark',
    success: 'border-success/25 bg-success-soft text-success-dark',
    warning: 'border-warning/25 bg-warning-soft text-warning-dark',
    danger: 'border-danger/25 bg-danger-soft text-danger-dark',
  };
  return (
    <div className={`relative rounded-xl border px-4 py-3 ${variants[variant]}`} role="alert">
      <div className="flex gap-3">
        {Icon && <Icon size={17} className="mt-0.5 shrink-0" />}
        <div className="min-w-0 flex-1">
          {title && <p className="text-sm font-bold">{title}</p>}
          <div className="text-[0.85rem] leading-relaxed">{children}</div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="-mr-1 -mt-1 shrink-0 rounded p-1 opacity-60 transition hover:opacity-100"
            aria-label="Dismiss"
          >
            <X size={15} />
          </button>
        )}
      </div>
    </div>
  );
}
