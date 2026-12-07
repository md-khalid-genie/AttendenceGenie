import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useSocket } from '../../hooks/useSocket';
import { dashboardApi } from '../../services/api';
import { Spinner } from '../ui';

/** Titles for the topbar, keyed by the longest matching path prefix. */
const TITLES = {
  '/admin/attendance': 'All Attendance',
  '/admin/approvals': 'Pending Verification',
  '/admin/corrections': 'Correction Requests',
  '/admin/reports': 'Attendance Reports',
  '/admin/qr/history': 'QR Scan History',
  '/admin/qr': 'Attendance QR',
  '/admin/employees': 'Employee Management',
  '/admin/leaves': 'Leave Management',
  '/admin/onboarding': 'Onboarding',
  '/admin/offboarding': 'Exit Management',
  '/admin/payroll': 'Payroll Management',
  '/admin/shifts': 'Shifts & Roster',
  '/admin/locations': 'Office Locations & Geofence',
  '/admin/backgrounds': 'Workplace Reference Images',
  '/admin/holidays': 'Holiday Calendar',
  '/admin/users': 'User Accounts',
  '/admin/audit': 'Audit Logs',
  '/admin/change-password': 'Change Password',
  '/admin': 'Admin Dashboard',
  '/employee/attendance': 'My Attendance',
  '/employee/corrections': 'Correction Requests',
  '/employee/leaves': 'My Leave Requests',
  '/employee/holidays': 'Holiday Calendar',
  '/employee/shift': 'My Shift & Roster',
  '/employee/change-password': 'Change Password',
  '/employee': 'My Dashboard',
};

function titleFor(pathname) {
  const match = Object.keys(TITLES)
    .filter((p) => pathname === p || pathname.startsWith(`${p}/`))
    .sort((a, b) => b.length - a.length)[0];
  return TITLES[match] || '';
}

export default function DashboardLayout({ requireAdmin = false }) {
  const { loading, isAuthenticated, isAdmin, homePath } = useAuth();
  const toast = useToast();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [badges, setBadges] = useState({});

  // Sidebar counts come from the admin overview, so the nav shows how much
  // work is waiting without opening each screen.
  const loadBadges = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await dashboardApi.admin();
      const k = res.data.kpis;
      setBadges({
        pendingVerification: k.pendingVerification,
        pendingLeaves: k.pendingLeaves,
        pendingCorrections: k.pendingCorrections,
        onboardingPending: k.onboardingPending,
        exitsPending: k.exitsPending,
        payrollOpen: k.payrollOpen,
      });
    } catch {
      // A failed badge refresh must not break the page the user is on.
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isAuthenticated) loadBadges();
  }, [isAuthenticated, loadBadges]);

  // Close the mobile drawer whenever the route changes.
  useEffect(() => setSidebarOpen(false), [location.pathname]);

  const { connected } = useSocket(
    {
      'attendance:clock_in': (p) => {
        if (isAdmin) toast.info(`${p.employeeName} clocked in`, { title: 'Live attendance' });
        loadBadges();
      },
      'attendance:clock_out': (p) => {
        if (isAdmin) toast.info(`${p.employeeName} clocked out`, { title: 'Live attendance' });
        loadBadges();
      },
      'attendance:reviewed': loadBadges,
      'attendance:updated': loadBadges,
    },
    { enabled: isAuthenticated }
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slateish-100">
        <div className="flex flex-col items-center gap-3">
          <Spinner size={28} />
          <p className="text-sm font-medium text-slateish-500">Restoring your session…</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    // Remember where they were headed so sign-in can return them there.
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  // An employee landing on an /admin route goes to their own dashboard
  // rather than seeing a bare 403.
  if (requireAdmin && !isAdmin) return <Navigate to={homePath} replace />;

  return (
    <div className="min-h-screen bg-slateish-100">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} badges={badges} />

      <div className="lg:pl-64">
        <Topbar
          onMenuClick={() => setSidebarOpen(true)}
          socketConnected={connected}
          title={titleFor(location.pathname)}
        />
        <main className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6 lg:px-8">
          <Outlet context={{ refreshBadges: loadBadges }} />
        </main>
      </div>
    </div>
  );
}
