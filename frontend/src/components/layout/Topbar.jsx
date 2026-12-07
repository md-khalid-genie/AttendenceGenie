import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Menu,
  LogOut,
  KeyRound,
  ChevronDown,
  Wifi,
  WifiOff,
  Clock3,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Avatar } from '../ui';
import { ROLE_LABELS } from '../../utils/format';

export default function Topbar({ onMenuClick, socketConnected, title }) {
  const { user, signOut, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [now, setNow] = useState(new Date());
  const menuRef = useRef(null);

  // A live clock on an attendance system is genuinely useful, not decoration.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onClick = (e) => {
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const handleSignOut = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slateish-200 bg-white/90 px-4 backdrop-blur-md sm:px-6">
      <button
        type="button"
        onClick={onMenuClick}
        className="rounded-lg p-2 text-slateish-600 transition hover:bg-slateish-100 lg:hidden"
        aria-label="Open navigation"
      >
        <Menu size={20} />
      </button>

      <div className="min-w-0 flex-1">
        {title && (
          <p className="truncate text-sm font-semibold text-navy-900 sm:text-base">{title}</p>
        )}
      </div>

      {/* Live clock — hidden on the narrowest screens where space is tight. */}
      <div className="hidden items-center gap-2 rounded-xl bg-slateish-100 px-3 py-1.5 sm:flex">
        <Clock3 size={15} className="text-slateish-500" />
        <span className="text-[0.82rem] font-semibold tnum text-navy-900">
          {now.toLocaleTimeString('en-GB', { hour12: false })}
        </span>
        <span className="text-[0.75rem] text-slateish-500">
          {now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
        </span>
      </div>

      {/* Real-time connection state. Admins act on live data, so a silent
          disconnect would be misleading. */}
      <span
        className={`hidden items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[0.72rem] font-semibold md:flex ${
          socketConnected
            ? 'bg-success-soft text-success-dark'
            : 'bg-slateish-100 text-slateish-500'
        }`}
        title={socketConnected ? 'Live updates connected' : 'Live updates disconnected'}
      >
        {socketConnected ? <Wifi size={13} /> : <WifiOff size={13} />}
        {socketConnected ? 'Live' : 'Offline'}
      </span>

      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className="flex items-center gap-2.5 rounded-xl py-1.5 pl-1.5 pr-2.5 transition hover:bg-slateish-100"
          aria-expanded={menuOpen}
          aria-haspopup="menu"
        >
          <Avatar name={user?.name} size={32} />
          <span className="hidden min-w-0 text-left sm:block">
            <span className="block max-w-[11rem] truncate text-[0.82rem] font-semibold leading-tight text-navy-900">
              {user?.name}
            </span>
            <span className="block text-[0.7rem] text-slateish-500">
              {ROLE_LABELS[user?.role] || user?.role}
            </span>
          </span>
          <ChevronDown
            size={15}
            className={`shrink-0 text-slateish-400 transition-transform ${
              menuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {menuOpen && (
          <div
            className="absolute right-0 top-full z-40 mt-2 w-60 animate-slide-up overflow-hidden
                       rounded-2xl border border-slateish-200 bg-white shadow-pop"
            role="menu"
          >
            <div className="border-b border-slateish-100 px-4 py-3">
              <p className="truncate text-sm font-semibold text-navy-900">{user?.name}</p>
              <p className="truncate text-[0.75rem] text-slateish-500">{user?.email}</p>
              {user?.employee && (
                <p className="mt-1 text-[0.72rem] font-medium text-accent">
                  {user.employee.employeeId} · {user.employee.department}
                </p>
              )}
            </div>
            <div className="p-1.5">
              <Link
                to={isAdmin ? '/admin/change-password' : '/employee/change-password'}
                onClick={() => setMenuOpen(false)}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slateish-700 transition hover:bg-slateish-100"
                role="menuitem"
              >
                <KeyRound size={16} />
                Change password
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-danger transition hover:bg-danger-soft"
                role="menuitem"
              >
                <LogOut size={16} />
                Sign out
              </button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
