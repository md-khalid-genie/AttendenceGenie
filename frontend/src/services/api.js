import axios from 'axios';

/**
 * Single axios instance for the whole app.
 *
 * In dev, requests go to a relative `/api` and Vite proxies them to the API
 * server — that keeps the browser on one origin, which matters because the
 * mobile verification flow must be served over HTTPS for camera and
 * geolocation to work, and a mixed-content XHR to http://localhost:5000 would
 * be blocked.
 */

const TOKEN_KEY = 'genie.auth.token';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token) => {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
};
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 45000, // image upload + processing can legitimately take a while
  headers: { Accept: 'application/json' },
});

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

/** Called by AuthContext so a 401 can clear app state, not just the token. */
let onUnauthorized = null;
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};

/**
 * Normalise every failure into `{ message, code, details, status }`.
 * UI code should never have to inspect an axios error shape.
 */
export class ApiClientError extends Error {
  constructor({ message, code, details, status }) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

api.interceptors.response.use(
  (res) => res.data,
  (error) => {
    // No response at all: offline, DNS failure, or the API isn't running.
    if (!error.response) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return Promise.reject(
        new ApiClientError({
          message: offline
            ? 'You appear to be offline. Check your connection and try again.'
            : error.code === 'ECONNABORTED'
            ? 'The server took too long to respond. Please try again.'
            : 'Could not reach the server. Make sure the API is running and try again.',
          code: offline ? 'OFFLINE' : error.code || 'NETWORK_ERROR',
          status: 0,
        })
      );
    }

    const { status, data } = error.response;
    const payload = data?.error || {};

    // An expired or revoked session anywhere should drop the user to sign-in,
    // except on the public verification routes which have no session at all.
    const isPublicRoute = String(error.config?.url || '').includes('/public/');
    if (status === 401 && !isPublicRoute) {
      clearToken();
      if (onUnauthorized) onUnauthorized(payload.code);
    }

    return Promise.reject(
      new ApiClientError({
        message: payload.message || `Request failed (${status}).`,
        code: payload.code || 'REQUEST_FAILED',
        details: payload.details,
        status,
      })
    );
  }
);

export default api;

// ── Endpoint helpers ─────────────────────────────────────────────────────
// Thin wrappers so pages never hard-code URL strings.

export const authApi = {
  login: (email, password) => api.post('/auth/login', { email, password }),
  me: () => api.get('/auth/me'),
  logout: () => api.post('/auth/logout'),
  changePassword: (currentPassword, newPassword) =>
    api.post('/auth/change-password', { currentPassword, newPassword }),
  listUsers: () => api.get('/auth/users'),
  createUser: (payload) => api.post('/auth/users', payload),
  setUserActive: (id, isActive) => api.patch(`/auth/users/${id}/active`, { isActive }),
};

export const dashboardApi = {
  admin: () => api.get('/dashboard/admin'),
  employee: () => api.get('/dashboard/employee'),
};

export const employeeApi = {
  list: (params) => api.get('/employees', { params }),
  get: (id) => api.get(`/employees/${id}`),
  create: (payload) => api.post('/employees', payload),
  update: (id, payload) => api.put(`/employees/${id}`, payload),
  setActive: (id, isActive) => api.patch(`/employees/${id}/active`, { isActive }),
  remove: (id) => api.delete(`/employees/${id}`),
  departments: () => api.get('/employees/departments'),
  uploadPhoto: (id, file) => {
    const fd = new FormData();
    fd.append('photo', file);
    return api.post(`/employees/${id}/photo`, fd);
  },
};

export const qrApi = {
  /**
   * The office's single permanent attendance code. Created on first ask.
   *
   * `host` names which of the server's own addresses the code should point at.
   * Omit it and the server picks the one a phone is most likely to reach.
   */
  primary: (officeLocation, host) =>
    api.get('/qr/primary', { params: host ? { officeLocation, host } : { officeLocation } }),
  /** The addresses this server answers on, and which one the code carries. */
  hosts: () => api.get('/qr/hosts'),
  /** Retire the current permanent code and issue a replacement. */
  rotatePrimary: (officeLocation) => api.post('/qr/primary/rotate', { officeLocation }),
  list: (params) => api.get('/qr', { params }),
  get: (id) => api.get(`/qr/${id}`),
  generate: (payload) => api.post('/qr/generate', payload),
  setActive: (id, isActive) => api.patch(`/qr/${id}/active`, { isActive }),
  regenerate: (id, validityMinutes) =>
    api.post(`/qr/${id}/regenerate`, validityMinutes ? { validityMinutes } : {}),
  revoke: (id) => api.delete(`/qr/${id}`),
  downloadUrl: (id) => `${api.defaults.baseURL}/qr/${id}/png`,
};

export const attendanceApi = {
  list: (params) => api.get('/attendance', { params }),
  get: (id) => api.get(`/attendance/${id}`),
  today: (params) => api.get('/attendance/today', { params }),
  summary: (params) => api.get('/attendance/summary', { params }),
  history: (params) => api.get('/attendance/history', { params }),
  pending: (params) => api.get('/attendance/pending', { params }),
  review: (id, decision, note) => api.post(`/attendance/${id}/review`, { decision, note }),
  manual: (payload) => api.post('/attendance/manual', payload),
  remove: (id) => api.delete(`/attendance/${id}`),
  report: (params) => api.get('/attendance/report', { params }),
};

export const locationApi = {
  list: () => api.get('/locations'),
  get: (id) => api.get(`/locations/${id}`),
  create: (payload) => api.post('/locations', payload),
  update: (id, payload) => api.put(`/locations/${id}`, payload),
  updateGeofence: (id, geofenceRadiusMeters) =>
    api.patch(`/locations/${id}/geofence`, { geofenceRadiusMeters }),
  setActive: (id, isActive) => api.patch(`/locations/${id}/active`, { isActive }),
  remove: (id) => api.delete(`/locations/${id}`),
};

export const backgroundApi = {
  list: (params) => api.get('/backgrounds', { params }),
  get: (id) => api.get(`/backgrounds/${id}`),
  create: ({ name, description, officeLocation, threshold, image }) => {
    const fd = new FormData();
    fd.append('name', name);
    if (description) fd.append('description', description);
    fd.append('officeLocation', officeLocation);
    if (threshold != null && threshold !== '') fd.append('threshold', threshold);
    fd.append('image', image);
    return api.post('/backgrounds', fd);
  },
  update: (id, payload) => api.put(`/backgrounds/${id}`, payload),
  replaceImage: (id, image) => {
    const fd = new FormData();
    fd.append('image', image);
    return api.post(`/backgrounds/${id}/image`, fd);
  },
  setActive: (id, isActive) => api.patch(`/backgrounds/${id}/active`, { isActive }),
  remove: (id) => api.delete(`/backgrounds/${id}`),
};

export const leaveApi = {
  listMine: () => api.get('/leaves/mine'),
  list: (params) => api.get('/leaves', { params }),
  create: (payload) => api.post('/leaves', payload),
  review: (id, status, reviewNote) => api.post(`/leaves/${id}/review`, { status, reviewNote }),
  cancel: (id) => api.post(`/leaves/${id}/cancel`),
};

export const shiftApi = {
  list: () => api.get('/shifts'),
  get: (id) => api.get(`/shifts/${id}`),
  create: (payload) => api.post('/shifts', payload),
  update: (id, payload) => api.put(`/shifts/${id}`, payload),
  setActive: (id, isActive) => api.patch(`/shifts/${id}/active`, { isActive }),
  remove: (id) => api.delete(`/shifts/${id}`),
  assign: (shift, employeeIds) => api.post('/shifts/assign', { shift, employeeIds }),
};

export const correctionApi = {
  listMine: () => api.get('/corrections/mine'),
  list: (params) => api.get('/corrections', { params }),
  create: (payload) => api.post('/corrections', payload),
  review: (id, status, reviewNote) =>
    api.post(`/corrections/${id}/review`, { status, reviewNote }),
};

export const holidayApi = {
  list: (params) => api.get('/holidays', { params }),
  create: (payload) => api.post('/holidays', payload),
  update: (id, payload) => api.put(`/holidays/${id}`, payload),
  remove: (id) => api.delete(`/holidays/${id}`),
};

/**
 * Onboarding. Entirely admin-side: a candidate has no login, so there is no
 * "mine" variant of any of these.
 */
export const offboardingApi = {
  stats: () => api.get('/offboarding/stats'),
  list: (params) => api.get('/offboarding/requests', { params }),
  get: (id) => api.get(`/offboarding/requests/${id}`),
  create: (payload) => api.post('/offboarding/requests', payload),
  update: (id, payload) => api.put(`/offboarding/requests/${id}`, payload),
  decide: (id, payload) => api.patch(`/offboarding/requests/${id}/decision`, payload),
  setStage: (id, payload) => api.patch(`/offboarding/requests/${id}/stage`, payload),
  /** The irreversible one: deactivates the employee and kills live sessions. */
  complete: (id, payload) => api.post(`/offboarding/requests/${id}/complete`, payload),
  remove: (id) => api.delete(`/offboarding/requests/${id}`),
  resetChecklist: (id) => api.post(`/offboarding/requests/${id}/reset-checklist`),

  setClearance: (id, department, payload) =>
    api.put(`/offboarding/requests/${id}/clearances/${department}`, payload),
  setDocument: (id, docType, payload) =>
    api.put(`/offboarding/requests/${id}/documents/${docType}`, payload),
  uploadDocument: (id, { file, docType, referenceNo, issuedOn }) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('docType', docType);
    if (referenceNo) fd.append('referenceNo', referenceNo);
    if (issuedOn) fd.append('issuedOn', issuedOn);
    return api.post(`/offboarding/requests/${id}/documents`, fd);
  },

  setSettlement: (id, payload) => api.put(`/offboarding/requests/${id}/settlement`, payload),
  pullDues: (id) => api.post(`/offboarding/requests/${id}/settlement/pull-dues`),

  /** The CSV endpoint needs the bearer token, so it goes through the client. */
  exportCsv: (params) => api.get('/offboarding/requests.csv', { params, responseType: 'blob' }),
};

/**
 * Payroll. Every endpoint is admin-only — there is no "my payslip" call,
 * because an employee receives theirs through the distribution step rather
 * than from an endpoint that would also have to be proved incapable of
 * returning somebody else's.
 */
export const payrollApi = {
  stats: () => api.get('/payroll/stats'),

  listStructures: (params) => api.get('/payroll/structures', { params }),
  getStructure: (id) => api.get(`/payroll/structures/${id}`),
  createStructure: (payload) => api.post('/payroll/structures', payload),
  updateStructure: (id, payload) => api.put(`/payroll/structures/${id}`, payload),
  /** Activating one retires whichever structure held that place before it. */
  setStructureStatus: (id, payload) => api.patch(`/payroll/structures/${id}/status`, payload),
  removeStructure: (id) => api.delete(`/payroll/structures/${id}`),

  listRuns: (params) => api.get('/payroll/runs', { params }),
  getRun: (id) => api.get(`/payroll/runs/${id}`),
  createRun: (payload) => api.post('/payroll/runs', payload),
  updateRun: (id, payload) => api.put(`/payroll/runs/${id}`, payload),
  /** Builds the payslips from each employee's live structure and attendance. */
  generate: (id, payload) => api.post(`/payroll/runs/${id}/generate`, payload || {}),
  setRunStatus: (id, payload) => api.patch(`/payroll/runs/${id}/status`, payload),
  /** The outward-facing one: this sends people their salary figures. */
  distributeRun: (id, payload) => api.post(`/payroll/runs/${id}/distribute`, payload || {}),
  removeRun: (id) => api.delete(`/payroll/runs/${id}`),

  listPayslips: (params) => api.get('/payroll/payslips', { params }),
  getPayslip: (id) => api.get(`/payroll/payslips/${id}`),
  updatePayslip: (id, payload) => api.put(`/payroll/payslips/${id}`, payload),
  setPayslipStatus: (id, payload) => api.patch(`/payroll/payslips/${id}/status`, payload),
  distributePayslip: (id, payload) =>
    api.post(`/payroll/payslips/${id}/distribute`, payload || {}),

  listLogs: (params) => api.get('/payroll/logs', { params }),

  /** The CSV endpoints need the bearer token, so they go through the client. */
  exportStructures: (params) =>
    api.get('/payroll/structures.csv', { params, responseType: 'blob' }),
  exportRuns: (params) => api.get('/payroll/runs.csv', { params, responseType: 'blob' }),
  exportPayslips: (params) => api.get('/payroll/payslips.csv', { params, responseType: 'blob' }),
  exportLogs: (params) => api.get('/payroll/logs.csv', { params, responseType: 'blob' }),
};

export const onboardingApi = {
  stats: () => api.get('/onboarding/stats'),
  list: (params) => api.get('/onboarding/candidates', { params }),
  get: (id) => api.get(`/onboarding/candidates/${id}`),
  create: (payload) => api.post('/onboarding/candidates', payload),
  update: (id, payload) => api.put(`/onboarding/candidates/${id}`, payload),
  setStage: (id, payload) => api.patch(`/onboarding/candidates/${id}/stage`, payload),
  convert: (id, payload) => api.post(`/onboarding/candidates/${id}/convert`, payload),
  remove: (id) => api.delete(`/onboarding/candidates/${id}`),
  resetChecklist: (id) => api.post(`/onboarding/candidates/${id}/reset-checklist`),

  uploadDocument: (id, { file, docType, label, expiresOn }) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('docType', docType);
    if (label) fd.append('label', label);
    if (expiresOn) fd.append('expiresOn', expiresOn);
    return api.post(`/onboarding/candidates/${id}/documents`, fd);
  },
  reviewDocument: (docId, status, reviewNote) =>
    api.post(`/onboarding/documents/${docId}/review`, { status, reviewNote }),
  removeDocument: (docId) => api.delete(`/onboarding/documents/${docId}`),

  setCheck: (id, type, payload) => api.put(`/onboarding/candidates/${id}/checks/${type}`, payload),
  setTask: (id, task, payload) => api.put(`/onboarding/candidates/${id}/tasks/${task}`, payload),

  /** The CSV endpoint needs the bearer token, so it goes through the client. */
  exportCsv: (params) =>
    api.get('/onboarding/candidates.csv', { params, responseType: 'blob' }),
};

export const auditApi = {
  list: (params) => api.get('/audit', { params }),
  actions: () => api.get('/audit/actions'),
};

/**
 * Public verification flow — no auth token, and deliberately kept separate so
 * a 401 here never bounces the employee to the admin sign-in page.
 */
export const verifyApi = {
  session: (token) => api.get(`/public/session/${encodeURIComponent(token)}`),
  /** Roster mode only — the staff picker list for this QR's office. */
  roster: (token) => api.get(`/public/session/${encodeURIComponent(token)}/employees`),
  /** Roster mode only — exchanges a chosen employee for a verification token. */
  identify: (token, employee) => api.post('/public/identify', { token, employee }),
  requestOtp: (token, identifier) => api.post('/public/otp/request', { token, identifier }),
  verifyOtp: (token, identifier, otp) =>
    api.post('/public/otp/verify', { token, identifier, otp }),
  submit: (formData, onUploadProgress) =>
    api.post('/public/attendance/submit', formData, { onUploadProgress }),
};
