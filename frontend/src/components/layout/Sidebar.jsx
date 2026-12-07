import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  QrCode,
  ClipboardCheck,
  MapPin,
  Image as ImageIcon,
  CalendarDays,
  CalendarCheck2,
  Clock,
  FileBarChart2,
  ScrollText,
  History,
  PencilLine,
  Sun,
  UserCog,
  UserRoundSearch,
  UserRoundX,
  IndianRupee,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const ADMIN_NAV = [
  {
    section: 'Overview',
    items: [{ to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true }],
  },
  {
    section: 'Attendance',
    items: [
      { to: '/admin/attendance', label: 'All Attendance', icon: ClipboardCheck },
      { to: '/admin/approvals', label: 'Pending Verification', icon: CalendarCheck2, badge: 'pendingVerification' },
      { to: '/admin/corrections', label: 'Correction Requests', icon: PencilLine, badge: 'pendingCorrections' },
      { to: '/admin/reports', label: 'Reports', icon: FileBarChart2 },
    ],
  },
  {
    section: 'QR Code',
    items: [
      { to: '/admin/qr', label: 'Attendance QR', icon: QrCode, end: true },
      { to: '/admin/qr/history', label: 'Scan History', icon: History },
    ],
  },
  {
    section: 'People',
    items: [
      { to: '/admin/employees', label: 'Employees', icon: Users },
      {
        to: '/admin/onboarding',
        label: 'Onboarding',
        icon: UserRoundSearch,
        badge: 'onboardingPending',
      },
      {
        to: '/admin/offboarding',
        label: 'Offboarding',
        icon: UserRoundX,
        badge: 'exitsPending',
      },
      {
        to: '/admin/payroll',
        label: 'Payroll',
        icon: IndianRupee,
        badge: 'payrollOpen',
      },
      { to: '/admin/leaves', label: 'Leave Management', icon: CalendarDays, badge: 'pendingLeaves' },
      { to: '/admin/shifts', label: 'Shifts & Roster', icon: Clock },
    ],
  },
  {
    section: 'Configuration',
    items: [
      { to: '/admin/locations', label: 'Office & Geofence', icon: MapPin },
      { to: '/admin/backgrounds', label: 'Workplace References', icon: ImageIcon },
      { to: '/admin/holidays', label: 'Holidays', icon: Sun },
      { to: '/admin/users', label: 'User Accounts', icon: UserCog, superAdminOnly: true },
      { to: '/admin/audit', label: 'Audit Logs', icon: ScrollText },
    ],
  },
];

const EMPLOYEE_NAV = [
  {
    section: 'Overview',
    items: [{ to: '/employee', label: 'My Dashboard', icon: LayoutDashboard, end: true }],
  },
  {
    section: 'My Attendance',
    items: [
      { to: '/employee/attendance', label: 'Attendance History', icon: ClipboardCheck },
      { to: '/employee/corrections', label: 'Correction Requests', icon: PencilLine },
    ],
  },
  {
    section: 'Time Off',
    items: [
      { to: '/employee/leaves', label: 'Leave Requests', icon: CalendarDays },
      { to: '/employee/holidays', label: 'Holidays', icon: Sun },
    ],
  },
  {
    section: 'My Profile',
    items: [{ to: '/employee/shift', label: 'Shift & Roster', icon: Clock }],
  },
];

export default function Sidebar({ open, onClose, badges = {} }) {
  const { isAdmin, isSuperAdmin, user } = useAuth();
  const nav = isAdmin ? ADMIN_NAV : EMPLOYEE_NAV;

  return (
    <>
      {/* Mobile scrim. On desktop the sidebar is always visible. */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-navy-950/50 backdrop-blur-sm lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col bg-navy-900 shadow-sidebar
                    transition-transform duration-300 lg:translate-x-0 ${
                      open ? 'translate-x-0' : '-translate-x-full'
                    }`}
        aria-label="Main navigation"
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-white/10 px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-white">
              <QrCode size={18} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-[0.92rem] font-bold leading-tight text-white">
                Genie Attendance
              </p>
              <p className="truncate text-[0.68rem] font-medium uppercase tracking-wider text-navy-300">
                {isAdmin ? 'Administration' : 'Employee Portal'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-navy-200 transition hover:bg-white/10 hover:text-white lg:hidden"
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 pb-4">
          {nav.map((group) => {
            const visible = group.items.filter(
              (item) => !item.superAdminOnly || isSuperAdmin
            );
            if (!visible.length) return null;

            return (
              <div key={group.section}>
                <p className="nav-section">{group.section}</p>
                <ul className="space-y-0.5">
                  {visible.map((item) => {
                    const count = item.badge ? badges[item.badge] : 0;
                    return (
                      <li key={item.to}>
                        <NavLink
                          to={item.to}
                          end={item.end}
                          onClick={onClose}
                          className={({ isActive }) =>
                            `nav-link ${isActive ? 'nav-link-active' : ''}`
                          }
                        >
                          <item.icon size={17} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {count > 0 && (
                            <span className="shrink-0 rounded-full bg-danger px-1.5 py-0.5 text-[0.65rem] font-bold tnum text-white">
                              {count > 99 ? '99+' : count}
                            </span>
                          )}
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="shrink-0 border-t border-white/10 p-3">
          <div className="rounded-xl bg-white/5 px-3 py-2.5">
            <p className="truncate text-[0.82rem] font-semibold text-white">{user?.name}</p>
            <p className="truncate text-[0.7rem] text-navy-300">{user?.email}</p>
          </div>
        </div>
      </aside>
    </>
  );
}
