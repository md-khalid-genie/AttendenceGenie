import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Pencil, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { employeeApi, locationApi, shiftApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Avatar,
  Button,
  Card,
  ConfirmDialog,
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
  Toggle,
} from '../../components/ui';
import { todayKey } from '../../utils/format';

const PAGE_SIZE = 25;

const EMPTY_FORM = {
  employeeId: '',
  name: '',
  mobile: '',
  email: '',
  department: 'General',
  designation: '',
  officeLocation: '',
  shift: '',
  joiningDate: todayKey(),
};

export default function EmployeeList() {
  const toast = useToast();

  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [activeFilter, setActiveFilter] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [departments, setDepartments] = useState([]);
  const [offices, setOffices] = useState([]);
  const [shifts, setShifts] = useState([]);

  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState({});
  const [formAlert, setFormAlert] = useState('');
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteBlocked, setDeleteBlocked] = useState('');
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchText.trim()), 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  useEffect(() => {
    setPage(1);
  }, [search, department, activeFilter]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [deps, locs, shs] = await Promise.all([
        employeeApi.departments().catch(() => null),
        locationApi.list().catch(() => null),
        shiftApi.list().catch(() => null),
      ]);
      if (cancelled) return;
      if (deps) setDepartments(deps.data);
      if (locs) setOffices(locs.data.filter((o) => o.isActive));
      if (shs) setShifts(shs.data.filter((s) => s.isActive));
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const params = { page, limit: PAGE_SIZE };
        if (search) params.search = search;
        if (department) params.department = department;
        if (activeFilter) params.isActive = activeFilter === 'active';
        const res = await employeeApi.list(params);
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
  }, [search, department, activeFilter, page, reloadKey]);

  const openCreate = () => {
    setEditing('new');
    setForm({ ...EMPTY_FORM, officeLocation: offices[0]?._id || '' });
    setFormErrors({});
    setFormAlert('');
  };

  const openEdit = (employee) => {
    setEditing(employee);
    setForm({
      employeeId: employee.employeeId || '',
      name: employee.name || '',
      mobile: employee.mobile || '',
      email: employee.email || '',
      department: employee.department || 'General',
      designation: employee.designation || '',
      officeLocation: employee.officeLocation?._id || employee.officeLocation || '',
      shift: employee.shift?._id || employee.shift || '',
      joiningDate: employee.joiningDate
        ? new Date(employee.joiningDate).toISOString().slice(0, 10)
        : '',
    });
    setFormErrors({});
    setFormAlert('');
  };

  const setFormField = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setFormErrors((e) => ({ ...e, [key]: undefined }));
    setFormAlert('');
  };

  const save = useCallback(async () => {
    setSaving(true);
    setFormErrors({});
    setFormAlert('');
    const payload = {
      employeeId: form.employeeId.trim(),
      name: form.name.trim(),
      mobile: form.mobile.trim(),
      email: form.email.trim(),
      department: form.department.trim() || 'General',
      designation: form.designation.trim(),
      officeLocation: form.officeLocation,
      shift: form.shift || null,
    };
    if (form.joiningDate) payload.joiningDate = form.joiningDate;

    try {
      if (editing === 'new') {
        await employeeApi.create(payload);
        toast.success(`${payload.name} added.`);
      } else {
        await employeeApi.update(editing._id, payload);
        toast.success(`${payload.name} updated.`);
      }
      setEditing(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      // Zod validation failures arrive as a field -> message map; conflicts
      // (duplicate employee ID, duplicate mobile) arrive as a single message.
      if (err.details && typeof err.details === 'object') setFormErrors(err.details);
      else setFormAlert(err.message);
      if (!err.details) toast.fromError(err);
    } finally {
      setSaving(false);
    }
  }, [form, editing, toast]);

  const toggleActive = useCallback(
    async (employee, next) => {
      setBusyId(employee._id);
      try {
        await employeeApi.setActive(employee._id, next);
        toast.success(
          next
            ? `${employee.name} is active again.`
            : `${employee.name} is deactivated; their login was revoked.`
        );
        setReloadKey((k) => k + 1);
      } catch (err) {
        toast.fromError(err);
      } finally {
        setBusyId(null);
      }
    },
    [toast]
  );

  const remove = useCallback(async () => {
    setDeleting(true);
    setDeleteBlocked('');
    try {
      await employeeApi.remove(deleteTarget._id);
      toast.success(`${deleteTarget.name} removed.`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      // 409 means attendance history exists and must be kept.
      if (err.status === 409) setDeleteBlocked(err.message);
      else toast.fromError(err);
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, toast]);

  return (
    <>
      <PageHeader
        title="Employee Management"
        subtitle="The people who can mark attendance, and where they report."
        actions={
          <Button variant="primary" icon={UserPlus} onClick={openCreate}>
            Add employee
          </Button>
        }
      />

      <Card className="mb-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Search" className="sm:col-span-2">
            <SearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder="Name, employee ID or department"
            />
          </Field>
          <Field label="Department">
            <Select value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.department} value={d.department}>
                  {d.department} ({d.count})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={activeFilter} onChange={(e) => setActiveFilter(e.target.value)}>
              <option value="">Active and inactive</option>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
            </Select>
          </Field>
        </div>
      </Card>

      <div className="table-wrap">
        {loading ? (
          <SkeletonRows rows={8} cols={6} />
        ) : error ? (
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No employees match this"
            message={
              search || department || activeFilter
                ? 'Clear a filter to see more people.'
                : 'Add your first employee so they can start marking attendance.'
            }
            action={
              <Button variant="primary" icon={Plus} onClick={openCreate}>
                Add employee
              </Button>
            }
          />
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Employee ID</th>
                  <th>Mobile</th>
                  <th>Department</th>
                  <th>Designation</th>
                  <th>Office</th>
                  <th>Shift</th>
                  <th>Active</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e._id}>
                    <td>
                      <Link
                        to={`/admin/employees/${e._id}`}
                        className="flex items-center gap-3 group"
                      >
                        <Avatar name={e.name} size={34} />
                        <span className="min-w-0 truncate text-[0.85rem] font-semibold text-navy-900 group-hover:text-accent">
                          {e.name}
                        </span>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap font-mono text-[0.78rem]">
                      {e.employeeId}
                    </td>
                    <td className="whitespace-nowrap tnum">{e.mobile}</td>
                    <td className="whitespace-nowrap">{e.department || '—'}</td>
                    <td className="whitespace-nowrap">{e.designation || '—'}</td>
                    <td className="whitespace-nowrap">{e.officeLocation?.name || '—'}</td>
                    <td className="whitespace-nowrap">
                      {e.shift ? `${e.shift.name}` : 'Default'}
                    </td>
                    <td>
                      <Toggle
                        checked={e.isActive}
                        disabled={busyId === e._id}
                        onChange={(next) => toggleActive(e, next)}
                      />
                    </td>
                    <td>
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={Pencil}
                          onClick={() => openEdit(e)}
                          aria-label={`Edit ${e.name}`}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={Trash2}
                          onClick={() => {
                            setDeleteTarget(e);
                            setDeleteBlocked('');
                          }}
                          aria-label={`Delete ${e.name}`}
                        />
                        <Link
                          to={`/admin/employees/${e._id}`}
                          className="btn-ghost btn-sm"
                          aria-label={`Open ${e.name}`}
                        >
                          <ChevronRight size={14} />
                        </Link>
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

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="lg"
        title={editing === 'new' ? 'Add employee' : `Edit ${editing?.name || 'employee'}`}
        subtitle="The mobile number is how attendance is confirmed, so it must be their own."
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={save}>
              {editing === 'new' ? 'Add employee' : 'Save changes'}
            </Button>
          </>
        }
      >
        {formAlert && (
          <div className="mb-4">
            <Alert variant="danger">{formAlert}</Alert>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Employee ID" required error={formErrors.employeeId}>
            <Input
              value={form.employeeId}
              error={formErrors.employeeId}
              maxLength={32}
              placeholder="EMP001"
              onChange={(e) => setFormField('employeeId', e.target.value.toUpperCase())}
            />
          </Field>
          <Field label="Full name" required error={formErrors.name}>
            <Input
              value={form.name}
              error={formErrors.name}
              maxLength={120}
              onChange={(e) => setFormField('name', e.target.value)}
            />
          </Field>
          <Field
            label="Mobile"
            required
            error={formErrors.mobile}
            hint="10–15 digits. Used for the one-time code at clock-in."
          >
            <Input
              value={form.mobile}
              error={formErrors.mobile}
              inputMode="tel"
              onChange={(e) => setFormField('mobile', e.target.value)}
            />
          </Field>
          <Field label="Email" error={formErrors.email}>
            <Input
              type="email"
              value={form.email}
              error={formErrors.email}
              onChange={(e) => setFormField('email', e.target.value)}
            />
          </Field>
          <Field label="Department" required error={formErrors.department}>
            <Input
              value={form.department}
              error={formErrors.department}
              list="employee-departments"
              onChange={(e) => setFormField('department', e.target.value)}
            />
            <datalist id="employee-departments">
              {departments.map((d) => (
                <option key={d.department} value={d.department} />
              ))}
            </datalist>
          </Field>
          <Field label="Designation" error={formErrors.designation}>
            <Input
              value={form.designation}
              error={formErrors.designation}
              onChange={(e) => setFormField('designation', e.target.value)}
            />
          </Field>
          <Field label="Office location" required error={formErrors.officeLocation}>
            <Select
              value={form.officeLocation}
              error={formErrors.officeLocation}
              onChange={(e) => setFormField('officeLocation', e.target.value)}
            >
              <option value="">Choose an office</option>
              {offices.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Shift"
            error={formErrors.shift}
            hint="Leave unset to use the default shift."
          >
            <Select
              value={form.shift}
              error={formErrors.shift}
              onChange={(e) => setFormField('shift', e.target.value)}
            >
              <option value="">Default shift</option>
              {shifts.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.name} ({s.startTime}–{s.endTime})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Joining date" error={formErrors.joiningDate}>
            <Input
              type="date"
              value={form.joiningDate}
              error={formErrors.joiningDate}
              onChange={(e) => setFormField('joiningDate', e.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget) && Boolean(deleteBlocked)}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteBlocked('');
        }}
        title="This employee cannot be deleted"
        footer={
          <Button
            variant="secondary"
            onClick={() => {
              setDeleteTarget(null);
              setDeleteBlocked('');
            }}
          >
            Close
          </Button>
        }
      >
        <Alert variant="warning">{deleteBlocked}</Alert>
        <p className="mt-4 text-sm leading-relaxed text-slateish-600">
          Use the <strong>Active</strong> toggle on their row instead. Deactivating keeps the
          attendance history intact, stops them marking attendance, and immediately revokes
          their login.
        </p>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget) && !deleteBlocked}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title="Delete this employee?"
        confirmLabel="Delete employee"
        message={
          deleteTarget
            ? `${deleteTarget.name} (${deleteTarget.employeeId}) and their login will be removed. This cannot be undone. Employees with attendance history cannot be deleted — deactivate them instead.`
            : ''
        }
      />
    </>
  );
}
