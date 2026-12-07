import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import DashboardLayout from './components/layout/DashboardLayout';
import Login from './pages/auth/Login';
import { Spinner } from './components/ui';

/**
 * Routes are code-split per page. The attendance verification flow is the one
 * screen employees load on mobile data, often on a weak signal, so keeping the
 * admin bundle out of its critical path is worth the extra chunk.
 */

// Public
const AttendanceVerify = lazy(() => import('./pages/public/AttendanceVerify'));
const ScanLanding = lazy(() => import('./pages/public/ScanLanding'));
const NotFound = lazy(() => import('./pages/NotFound'));

// Shared
const ChangePassword = lazy(() => import('./pages/shared/ChangePassword'));

// Admin
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard'));
const AttendanceList = lazy(() => import('./pages/admin/AttendanceList'));
const AttendanceDetail = lazy(() => import('./pages/admin/AttendanceDetail'));
const ApprovalQueue = lazy(() => import('./pages/admin/ApprovalQueue'));
const CorrectionsAdmin = lazy(() => import('./pages/admin/CorrectionsAdmin'));
const Reports = lazy(() => import('./pages/admin/Reports'));
const AttendanceQr = lazy(() => import('./pages/admin/AttendanceQr'));
const QrManagement = lazy(() => import('./pages/admin/QrManagement'));
const EmployeeList = lazy(() => import('./pages/admin/EmployeeList'));
const EmployeeDetail = lazy(() => import('./pages/admin/EmployeeDetail'));
const LeaveAdmin = lazy(() => import('./pages/admin/LeaveAdmin'));
const Onboarding = lazy(() => import('./pages/admin/Onboarding'));
const Offboarding = lazy(() => import('./pages/admin/Offboarding'));
const Payroll = lazy(() => import('./pages/admin/Payroll'));
const ShiftManagement = lazy(() => import('./pages/admin/ShiftManagement'));
const LocationManagement = lazy(() => import('./pages/admin/LocationManagement'));
const BackgroundReferences = lazy(() => import('./pages/admin/BackgroundReferences'));
const HolidayManagement = lazy(() => import('./pages/admin/HolidayManagement'));
const UserManagement = lazy(() => import('./pages/admin/UserManagement'));
const AuditLogs = lazy(() => import('./pages/admin/AuditLogs'));

// Employee
const EmployeeDashboard = lazy(() => import('./pages/employee/EmployeeDashboard'));
const MyAttendance = lazy(() => import('./pages/employee/MyAttendance'));
const MyLeaves = lazy(() => import('./pages/employee/MyLeaves'));
const MyCorrections = lazy(() => import('./pages/employee/MyCorrections'));
const MyShift = lazy(() => import('./pages/employee/MyShift'));
const Holidays = lazy(() => import('./pages/employee/Holidays'));

function PageFallback() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Spinner size={26} />
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        {/* ── Public ───────────────────────────────────────────────── */}
        <Route path="/login" element={<Login />} />
        {/* This is where a scanned QR code lands. */}
        <Route path="/attend/:token" element={<AttendanceVerify />} />
        <Route path="/attend" element={<ScanLanding />} />

        {/* ── Admin ────────────────────────────────────────────────── */}
        <Route element={<DashboardLayout requireAdmin />}>
          <Route path="/admin" element={<AdminDashboard />} />
          <Route path="/admin/attendance" element={<AttendanceList />} />
          <Route path="/admin/attendance/:id" element={<AttendanceDetail />} />
          <Route path="/admin/approvals" element={<ApprovalQueue />} />
          <Route path="/admin/corrections" element={<CorrectionsAdmin />} />
          <Route path="/admin/reports" element={<Reports />} />
          {/* One permanent code per office lives here; the history view is
              secondary. /qr/generate is kept as a redirect because it is the
              path any existing bookmark or printed admin note points at. */}
          <Route path="/admin/qr" element={<AttendanceQr />} />
          <Route path="/admin/qr/history" element={<QrManagement />} />
          <Route path="/admin/qr/generate" element={<Navigate to="/admin/qr" replace />} />
          <Route path="/admin/employees" element={<EmployeeList />} />
          <Route path="/admin/employees/:id" element={<EmployeeDetail />} />
          <Route path="/admin/onboarding" element={<Onboarding />} />
          <Route path="/admin/offboarding" element={<Offboarding />} />
          <Route path="/admin/payroll" element={<Payroll />} />
          <Route path="/admin/leaves" element={<LeaveAdmin />} />
          <Route path="/admin/shifts" element={<ShiftManagement />} />
          <Route path="/admin/locations" element={<LocationManagement />} />
          <Route path="/admin/backgrounds" element={<BackgroundReferences />} />
          <Route path="/admin/holidays" element={<HolidayManagement />} />
          <Route path="/admin/users" element={<UserManagement />} />
          <Route path="/admin/audit" element={<AuditLogs />} />
          <Route path="/admin/change-password" element={<ChangePassword />} />
        </Route>

        {/* ── Employee ─────────────────────────────────────────────── */}
        <Route element={<DashboardLayout />}>
          <Route path="/employee" element={<EmployeeDashboard />} />
          <Route path="/employee/attendance" element={<MyAttendance />} />
          <Route path="/employee/leaves" element={<MyLeaves />} />
          <Route path="/employee/corrections" element={<MyCorrections />} />
          <Route path="/employee/shift" element={<MyShift />} />
          <Route path="/employee/holidays" element={<Holidays />} />
          <Route path="/employee/change-password" element={<ChangePassword />} />
        </Route>

        {/* DashboardLayout redirects by role, so "/" just needs somewhere
            authenticated to land. */}
        <Route path="/" element={<Navigate to="/admin" replace />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}
