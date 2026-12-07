import { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, UserRound, X } from 'lucide-react';

/**
 * Kiosk-style staff picker used when the attendance point runs in roster mode.
 *
 * A plain `<select>` is unusable past a few dozen people on a phone, so this
 * is a searchable list: type a few letters of a name, ID or department and the
 * list narrows. Everything is rendered inline rather than in a native dropdown
 * so the chosen person stays visible while the rest of the flow continues.
 */
export default function EmployeePicker({ employees, value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef(null);

  const selected = employees.find((e) => e.id === value) || null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((e) =>
      [e.name, e.employeeId, e.department, e.designation]
        .filter(Boolean)
        .some((field) => field.toLowerCase().includes(q))
    );
  }, [employees, query]);

  const initials = (name = '') =>
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() || '')
      .join('');

  // ── Chosen ──────────────────────────────────────────────────────
  if (selected && !open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          setQuery('');
          setTimeout(() => searchRef.current?.focus(), 60);
        }}
        className="flex w-full items-center gap-3 rounded-xl border-2 border-accent bg-accent-soft px-3.5 py-3 text-left transition active:scale-[0.99] disabled:opacity-60"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-[0.8rem] font-bold text-white">
          {initials(selected.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.95rem] font-bold text-navy-900">
            {selected.name}
          </span>
          <span className="block truncate text-[0.75rem] text-slateish-600">
            {selected.employeeId}
            {selected.department ? ` · ${selected.department}` : ''}
          </span>
        </span>
        <span className="shrink-0 rounded-lg bg-white/70 px-2 py-1 text-[0.68rem] font-semibold text-accent-dark">
          Change
        </span>
      </button>
    );
  }

  // ── Picking ─────────────────────────────────────────────────────
  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setOpen(true);
          setTimeout(() => searchRef.current?.focus(), 60);
        }}
        className="flex w-full items-center gap-3 rounded-xl border border-slateish-300 bg-white px-3.5 py-3 text-left transition hover:border-slateish-400 disabled:opacity-60"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-slateish-100 text-slateish-400">
          <UserRound size={20} />
        </span>
        <span className="min-w-0 flex-1 text-[0.92rem] font-medium text-slateish-400">
          Tap to find your name
        </span>
        <ChevronDown size={18} className="shrink-0 text-slateish-400" />
      </button>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border-2 border-accent bg-white">
      <div className="relative border-b border-slateish-200">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slateish-400"
        />
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, ID or department"
          autoComplete="off"
          className="w-full border-0 py-3 pl-9 pr-10 text-[0.92rem] text-navy-900 placeholder:text-slateish-400 focus:outline-none focus:ring-0"
        />
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setQuery('');
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slateish-400 transition hover:bg-slateish-100"
          aria-label="Close list"
        >
          <X size={16} />
        </button>
      </div>

      {/* Capped height so the keyboard never pushes the list off-screen. */}
      <div className="max-h-[40vh] overflow-y-auto overscroll-contain">
        {filtered.length === 0 ? (
          <p className="px-4 py-8 text-center text-[0.85rem] text-slateish-500">
            No one matches “{query}”. Check the spelling, or ask HR whether you are
            registered at this office.
          </p>
        ) : (
          <ul>
            {filtered.map((emp) => {
              const isSelected = emp.id === value;
              return (
                <li key={emp.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(emp.id);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={`flex w-full items-center gap-3 border-b border-slateish-100 px-3.5 py-2.5 text-left transition last:border-b-0 ${
                      isSelected ? 'bg-accent-soft' : 'active:bg-slateish-50'
                    }`}
                  >
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[0.72rem] font-bold ${
                        isSelected
                          ? 'bg-navy-900 text-white'
                          : 'bg-slateish-100 text-slateish-600'
                      }`}
                    >
                      {initials(emp.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.88rem] font-semibold text-navy-900">
                        {emp.name}
                      </span>
                      <span className="block truncate text-[0.72rem] text-slateish-500">
                        {emp.employeeId}
                        {emp.department ? ` · ${emp.department}` : ''}
                      </span>
                    </span>
                    {isSelected && (
                      <Check size={16} className="shrink-0 text-accent" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <p className="border-t border-slateish-200 bg-slateish-50 px-3.5 py-2 text-[0.7rem] text-slateish-500">
        {filtered.length} of {employees.length} {employees.length === 1 ? 'person' : 'people'}
      </p>
    </div>
  );
}
