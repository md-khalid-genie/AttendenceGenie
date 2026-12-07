import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Ban, Plus, QrCode as QrCodeIcon, RefreshCw } from 'lucide-react';
import { locationApi, qrApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Avatar,
  Button,
  ConfirmDialog,
  DetailRow,
  EmptyState,
  ErrorState,
  Field,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
  Select,
  SkeletonRows,
  StatusPill,
  Toggle,
} from '../../components/ui';
import { formatDateTime, timeAgo } from '../../utils/format';

const STATUS_BADGE = {
  permanent: 'badge-success',
  active: 'badge-success',
  expired: 'badge-neutral',
  disabled: 'badge-warning',
  revoked: 'badge-danger',
  exhausted: 'badge-neutral',
};

const STATUS_LABEL = {
  permanent: 'Permanent',
  active: 'Active',
  expired: 'Expired',
  disabled: 'Disabled',
  revoked: 'Revoked',
  exhausted: 'Scans used up',
};

const PURPOSE_LABELS = {
  clock_in: 'Clock in',
  clock_out: 'Clock out',
  both: 'In & out',
};

const PAGE_SIZE = 25;
const POLL_MS = 30000;

export default function QrManagement() {
  const toast = useToast();

  const [status, setStatus] = useState('all');
  const [officeLocation, setOfficeLocation] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [offices, setOffices] = useState([]);
  const [detailId, setDetailId] = useState(null);
  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    setPage(1);
  }, [status, officeLocation]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await locationApi.list();
        if (!cancelled) setOffices(res.data);
      } catch {
        // Office filter is optional; the list is still usable without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const params = { status, page, limit: PAGE_SIZE };
        if (officeLocation) params.officeLocation = officeLocation;
        const res = await qrApi.list(params);
        if (cancelled) return;
        setRows(res.data);
        setMeta(res.meta);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setRows([]);
          setMeta(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status, officeLocation, page, reloadKey]);

  // Expiry is time-based, so a list left open goes stale on its own.
  useEffect(() => {
    const timer = setInterval(() => setReloadKey((k) => k + 1), POLL_MS);
    return () => clearInterval(timer);
  }, []);

  const toggleActive = useCallback(
    async (row, next) => {
      setBusyId(row.id);
      try {
        await qrApi.setActive(row.id, next);
        toast.success(`${row.code} ${next ? 'enabled' : 'disabled'}.`);
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setBusyId(null);
      }
    },
    [toast]
  );

  const regenerate = useCallback(
    async (row) => {
      setBusyId(row.id);
      try {
        const res = await qrApi.regenerate(row.id);
        toast.success(`${row.code} replaced with ${res.data.code}.`);
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setBusyId(null);
      }
    },
    [toast]
  );

  const revoke = useCallback(async () => {
    setRevoking(true);
    try {
      await qrApi.revoke(revokeTarget.id);
      toast.success(`${revokeTarget.code} has been revoked.`);
      setRevokeTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
    } finally {
      setRevoking(false);
    }
  }, [revokeTarget, toast]);

  return (
    <>
      <PageHeader
        title="QR Scan History"
        subtitle="Every code this system has issued, with who scanned it and when."
        actions={
          <>
            <Button
              variant="secondary"
              icon={RefreshCw}
              onClick={() => setReloadKey((k) => k + 1)}
              disabled={loading}
            >
              Refresh
            </Button>
            <Link to="/admin/qr" className="btn-primary">
              <QrCodeIcon size={16} />
              Attendance QR
            </Link>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem] flex-1">
          <Field label="Office">
            <Select value={officeLocation} onChange={(e) => setOfficeLocation(e.target.value)}>
              <option value="">All offices</option>
              {offices.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-slateish-200" role="tablist">
        {[
          { value: 'all', label: 'All' },
          { value: 'permanent', label: 'Permanent' },
          { value: 'active', label: 'Active' },
          { value: 'expired', label: 'Expired' },
          { value: 'disabled', label: 'Disabled' },
          { value: 'revoked', label: 'Revoked' },
        ].map((tab) => {
          const isActive = tab.value === status;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setStatus(tab.value)}
              className={`relative whitespace-nowrap px-4 py-2.5 text-sm font-semibold transition-colors ${
                isActive ? 'text-navy-900' : 'text-slateish-500 hover:text-slateish-700'
              }`}
            >
              {tab.label}
              {isActive && (
                <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-navy-900" />
              )}
            </button>
          );
        })}
      </div>

      <div className="table-wrap mt-5">
        {loading ? (
          <SkeletonRows rows={7} cols={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={QrCodeIcon}
            title={status === 'all' ? 'No QR codes yet' : `No ${status} QR codes`}
            message={
              status === 'all'
                ? "Open your office's attendance code and it will be created automatically."
                : 'Switch tabs to see codes in another state.'
            }
            action={
              <Link to="/admin/qr" className="btn-primary">
                <Plus size={16} />
                Open attendance QR
              </Link>
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Session</th>
                  <th>Office</th>
                  <th>Purpose</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th>Scans</th>
                  <th>Created by</th>
                  <th>Created</th>
                  <th>Enabled</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button
                        type="button"
                        onClick={() => setDetailId(r.id)}
                        className="font-mono text-[0.8rem] font-semibold text-accent hover:text-accent-dark"
                      >
                        {r.code}
                      </button>
                    </td>
                    <td className="max-w-[12rem] truncate">{r.sessionLabel}</td>
                    <td className="whitespace-nowrap">{r.officeLocation?.name || '—'}</td>
                    <td className="whitespace-nowrap">
                      {PURPOSE_LABELS[r.purpose] || r.purpose}
                    </td>
                    <td>
                      <StatusPill badgeClass={STATUS_BADGE[r.status] || 'badge-neutral'}>
                        {STATUS_LABEL[r.status] || r.status}
                      </StatusPill>
                    </td>
                    <td className="whitespace-nowrap">
                      {/* A permanent code has expiresAt: null, which would
                          otherwise format as an epoch date decades ago. */}
                      {r.expiresAt ? (
                        <>
                          <p className="text-[0.8rem] text-slateish-600">
                            {timeAgo(r.expiresAt)}
                          </p>
                          <p className="text-[0.72rem] tnum text-slateish-400">
                            {formatDateTime(r.expiresAt)}
                          </p>
                        </>
                      ) : (
                        <p className="text-[0.8rem] font-medium text-success-dark">Never</p>
                      )}
                    </td>
                    <td className="whitespace-nowrap tnum">
                      {r.scanCount} / {r.maxScans > 0 ? r.maxScans : '∞'}
                    </td>
                    <td className="whitespace-nowrap">{r.createdBy?.name || '—'}</td>
                    <td className="whitespace-nowrap">
                      <p className="text-[0.8rem] text-slateish-600">{timeAgo(r.createdAt)}</p>
                    </td>
                    <td>
                      <Toggle
                        checked={r.isActive}
                        disabled={Boolean(r.revokedAt) || busyId === r.id}
                        onChange={(next) => toggleActive(r, next)}
                      />
                    </td>
                    <td>
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={RefreshCw}
                          disabled={busyId === r.id}
                          onClick={() => regenerate(r)}
                        >
                          Regenerate
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          icon={Ban}
                          disabled={Boolean(r.revokedAt) || busyId === r.id}
                          onClick={() => setRevokeTarget(r)}
                        >
                          Revoke
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {meta && (
              <Pagination
                page={meta.page}
                pages={meta.pages}
                total={meta.total}
                limit={meta.limit}
                onPage={setPage}
              />
            )}
          </>
        )}
      </div>

      <QrDetailModal id={detailId} onClose={() => setDetailId(null)} />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={revoke}
        loading={revoking}
        title="Revoke this QR code?"
        confirmLabel="Revoke permanently"
        message={
          revokeTarget
            ? `${revokeTarget.code} will stop working immediately and can never be re-enabled — revoking is permanent. Anyone who photographed the code will no longer be able to use it. Generate a new code to carry on taking attendance.`
            : ''
        }
      />
    </>
  );
}

function QrDetailModal({ id, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id) {
      setData(null);
      setError('');
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await qrApi.get(id);
        if (!cancelled) setData(res.data);
      } catch (err) {
        if (!cancelled) setError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <Modal
      open={Boolean(id)}
      onClose={onClose}
      size="lg"
      title={data ? data.code : 'QR code'}
      subtitle={data?.sessionLabel}
    >
      {loading ? (
        <LoadingBlock label="Loading the code…" />
      ) : error ? (
        <ErrorState message={error} />
      ) : data ? (
        <>
          <div className="flex flex-col items-center">
            <div className="rounded-2xl border border-slateish-200 bg-white p-3">
              <img
                src={data.qrImage}
                alt={`QR code ${data.code}`}
                className="h-auto w-full max-w-[14rem]"
              />
            </div>
            <div className="mt-3">
              <StatusPill badgeClass={STATUS_BADGE[data.status] || 'badge-neutral'}>
                {STATUS_LABEL[data.status] || data.status}
              </StatusPill>
            </div>
          </div>

          <div className="mt-4">
            <DetailRow label="Office">{data.officeLocation?.name || '—'}</DetailRow>
            <DetailRow label="Purpose">
              {PURPOSE_LABELS[data.purpose] || data.purpose}
            </DetailRow>
            <DetailRow label="Validity">
              {data.isPermanent ? 'Permanent — never expires' : `${data.validityMinutes} minutes`}
            </DetailRow>
            <DetailRow label="Expires">
              {data.expiresAt ? formatDateTime(data.expiresAt) : 'Never'}
            </DetailRow>
            <DetailRow label="One use per employee">
              {data.singleUsePerEmployee ? 'Yes' : 'No'}
            </DetailRow>
            <DetailRow label="Scans used">
              {data.scanCount} / {data.maxScans > 0 ? data.maxScans : '∞'}
            </DetailRow>
            <DetailRow label="Created by">{data.createdBy?.name || '—'}</DetailRow>
            <DetailRow label="Created">{formatDateTime(data.createdAt)}</DetailRow>
            {data.revokedAt && (
              <DetailRow label="Revoked">{formatDateTime(data.revokedAt)}</DetailRow>
            )}
          </div>

          <h3 className="mb-2 mt-5 text-[0.85rem] font-bold text-navy-900">
            Who used this code
          </h3>
          {(data.usages || []).length === 0 ? (
            <p className="rounded-xl bg-slateish-50 px-4 py-6 text-center text-sm text-slateish-500">
              Nobody has scanned this code yet.
            </p>
          ) : (
            <ul className="divide-y divide-slateish-100 rounded-xl border border-slateish-200">
              {data.usages.map((u, index) => (
                <li
                  key={`${u.employee?._id || index}-${u.at}`}
                  className="flex items-center gap-3 px-3.5 py-2.5"
                >
                  <Avatar name={u.employee?.name} size={32} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.84rem] font-semibold text-navy-900">
                      {u.employee?.name || 'Unknown employee'}
                    </p>
                    <p className="truncate text-[0.74rem] text-slateish-500">
                      {u.employee?.employeeId || '—'}
                      {u.employee?.department ? ` · ${u.employee.department}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <StatusPill badgeClass="badge-neutral">
                      {u.action === 'clock_out' ? 'Clock out' : 'Clock in'}
                    </StatusPill>
                    <p className="mt-1 text-[0.72rem] tnum text-slateish-500">
                      {formatDateTime(u.at)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </Modal>
  );
}
