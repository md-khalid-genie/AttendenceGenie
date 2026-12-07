import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw, ScrollText } from 'lucide-react';
import { auditApi } from '../../services/api';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  SkeletonRows,
} from '../../components/ui';
import { ROLE_LABELS, formatDateTime, timeAgo } from '../../utils/format';

const PAGE_SIZE = 50;

export default function AuditLogs() {
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  const [outcome, setOutcome] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [actions, setActions] = useState([]);
  const [expanded, setExpanded] = useState(null);
  const [metaTarget, setMetaTarget] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    setPage(1);
  }, [search, action, outcome, from, to]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await auditApi.actions();
        if (!cancelled) setActions(res.data);
      } catch {
        // The action filter stays empty; free-text search still works.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const params = useMemo(() => {
    const p = { page, limit: PAGE_SIZE };
    if (search) p.search = search;
    if (action) p.action = action;
    if (outcome) p.outcome = outcome;
    if (from) p.from = from;
    if (to) p.to = to;
    return p;
  }, [page, search, action, outcome, from, to]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await auditApi.list(params);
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
  }, [params, reloadKey]);

  const reset = useCallback(() => {
    setSearchText('');
    setSearch('');
    setAction('');
    setOutcome('');
    setFrom('');
    setTo('');
  }, []);

  const hasMeta = (row) => row.meta && Object.keys(row.meta).length > 0;

  return (
    <>
      <PageHeader
        title="Audit Logs"
        subtitle="Every administrative action and every failed attempt, newest first."
        actions={
          <Button variant="secondary" icon={RotateCcw} onClick={reset}>
            Reset filters
          </Button>
        }
      />

      <Card className="mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="Search" className="sm:col-span-2">
            <SearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder="Message, actor name or entity id"
            />
          </Field>
          <Field label="Action">
            <Select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">All actions</option>
              {actions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Outcome">
            <Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
              <option value="">Success and failure</option>
              <option value="success">Success only</option>
              <option value="failure">Failures only</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="From">
              <Input
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label="To">
              <Input
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
              />
            </Field>
          </div>
        </div>
      </Card>

      <div className="table-wrap">
        {loading ? (
          <SkeletonRows rows={10} cols={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title="No audit entries match these filters"
            message="Widen the date range or clear the action and outcome filters."
            action={
              <Button variant="secondary" icon={RotateCcw} onClick={reset}>
                Reset filters
              </Button>
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Outcome</th>
                  <th>Message</th>
                  <th>IP</th>
                  <th aria-label="Detail" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const failed = row.outcome === 'failure';
                  const isOpen = expanded === row._id;
                  return (
                    <Fragment key={row._id}>
                      <tr
                        className={failed ? 'border-l-2 border-l-danger bg-danger-soft/30' : ''}
                      >
                        <td className="whitespace-nowrap">
                          <p className="text-[0.8rem] tnum font-semibold text-navy-900">
                            {formatDateTime(row.createdAt)}
                          </p>
                          <p className="text-[0.72rem] text-slateish-400">
                            {timeAgo(row.createdAt)}
                          </p>
                        </td>
                        <td className="whitespace-nowrap">
                          <p className="text-[0.82rem] font-semibold text-navy-900">
                            {row.actor?.name || row.actorName || 'system'}
                          </p>
                          <p className="text-[0.72rem] text-slateish-500">
                            {ROLE_LABELS[row.actor?.role || row.actorRole] ||
                              row.actorRole ||
                              'system'}
                          </p>
                        </td>
                        <td className="whitespace-nowrap font-mono text-[0.76rem] text-navy-900">
                          {row.action}
                        </td>
                        <td className="whitespace-nowrap">
                          {row.entity ? (
                            <>
                              <p className="text-[0.8rem] text-slateish-700">{row.entity}</p>
                              {row.entityId && (
                                <p className="font-mono text-[0.7rem] text-slateish-400">
                                  {row.entityId}
                                </p>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <Badge variant={failed ? 'danger' : 'success'}>
                            {failed ? 'Failure' : 'Success'}
                          </Badge>
                        </td>
                        <td className="max-w-[22rem]">
                          <p className="text-[0.82rem] leading-snug text-slateish-600">
                            {row.message || '—'}
                          </p>
                        </td>
                        <td className="whitespace-nowrap font-mono text-[0.74rem]">
                          {row.ip || '—'}
                        </td>
                        <td className="text-right">
                          {hasMeta(row) && (
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={isOpen ? ChevronUp : ChevronDown}
                                onClick={() => setExpanded(isOpen ? null : row._id)}
                                aria-label={isOpen ? 'Hide details' : 'Show details'}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setMetaTarget(row)}
                              >
                                JSON
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={8} className="bg-slateish-50">
                            <MetaBlock row={row} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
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

      <Modal
        open={Boolean(metaTarget)}
        onClose={() => setMetaTarget(null)}
        size="lg"
        title={metaTarget?.action}
        subtitle={metaTarget ? formatDateTime(metaTarget.createdAt) : ''}
      >
        {metaTarget && <MetaBlock row={metaTarget} />}
      </Modal>
    </>
  );
}

function MetaBlock({ row }) {
  return (
    <div className="space-y-3 py-1">
      {row.userAgent && (
        <div>
          <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
            User agent
          </p>
          <p className="mt-1 break-all font-mono text-[0.72rem] text-slateish-600">
            {row.userAgent}
          </p>
        </div>
      )}
      <div>
        <p className="text-[0.72rem] font-bold uppercase tracking-wider text-slateish-400">
          Metadata
        </p>
        <pre className="mt-1 max-h-80 overflow-auto rounded-xl bg-navy-950 p-3.5 font-mono text-[0.74rem] leading-relaxed text-navy-100">
          {JSON.stringify(row.meta ?? {}, null, 2)}
        </pre>
      </div>
    </div>
  );
}
