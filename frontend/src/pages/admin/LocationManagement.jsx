import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Crosshair,
  ExternalLink,
  MapPin,
  Pencil,
  Plus,
  Radius,
  Trash2,
} from 'lucide-react';
import { locationApi } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingBlock,
  Modal,
  PageHeader,
  Toggle,
} from '../../components/ui';
import { formatDistance } from '../../utils/format';

const EMPTY_OFFICE = {
  name: '',
  address: '',
  latitude: '',
  longitude: '',
  geofenceRadiusMeters: 150,
  timezone: 'Asia/Kolkata',
};

export default function LocationManagement() {
  const toast = useToast();

  const [offices, setOffices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY_OFFICE);
  const [formErrors, setFormErrors] = useState({});
  const [formAlert, setFormAlert] = useState('');
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState('');

  const [geofenceTarget, setGeofenceTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteBlocked, setDeleteBlocked] = useState('');
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const res = await locationApi.list();
        if (!cancelled) setOffices(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setOffices([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const openCreate = () => {
    setEditing('new');
    setForm(EMPTY_OFFICE);
    setFormErrors({});
    setFormAlert('');
    setGeoError('');
  };

  const openEdit = (office) => {
    setEditing(office);
    setForm({
      name: office.name,
      address: office.address || '',
      latitude: String(office.latitude),
      longitude: String(office.longitude),
      geofenceRadiusMeters: office.geofenceRadiusMeters,
      timezone: office.timezone || 'Asia/Kolkata',
    });
    setFormErrors({});
    setFormAlert('');
    setGeoError('');
  };

  const useMyLocation = () => {
    setGeoError('');
    if (!navigator.geolocation) {
      setGeoError('This browser does not expose location, so enter the coordinates by hand.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setForm((f) => ({
          ...f,
          latitude: position.coords.latitude.toFixed(6),
          longitude: position.coords.longitude.toFixed(6),
        }));
        setFormErrors((e) => ({ ...e, latitude: undefined, longitude: undefined }));
        setLocating(false);
      },
      (err) => {
        // Denial is the common case and must say so plainly rather than
        // leaving the fields mysteriously empty.
        const messages = {
          1: 'Location permission was denied. Allow it in your browser settings, or type the coordinates from Google Maps.',
          2: 'Your device could not get a location fix. Try again near a window, or enter the coordinates by hand.',
          3: 'Getting your location timed out. Try again, or enter the coordinates by hand.',
        };
        setGeoError(messages[err.code] || 'Your location could not be read.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const save = useCallback(async () => {
    setSaving(true);
    setFormErrors({});
    setFormAlert('');
    const payload = {
      name: form.name.trim(),
      address: form.address.trim(),
      latitude: form.latitude,
      longitude: form.longitude,
      geofenceRadiusMeters: Number(form.geofenceRadiusMeters),
      timezone: form.timezone.trim() || 'Asia/Kolkata',
    };
    try {
      if (editing === 'new') {
        await locationApi.create(payload);
        toast.success(`${payload.name} added.`);
      } else {
        await locationApi.update(editing._id, payload);
        toast.success(`${payload.name} updated.`);
      }
      setEditing(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err.details && typeof err.details === 'object') setFormErrors(err.details);
      else setFormAlert(err.message);
    } finally {
      setSaving(false);
    }
  }, [form, editing, toast]);

  const toggleActive = useCallback(
    async (office, next) => {
      setBusyId(office._id);
      try {
        await locationApi.setActive(office._id, next);
        toast.success(`${office.name} ${next ? 'activated' : 'deactivated'}.`);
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
      await locationApi.remove(deleteTarget._id);
      toast.success(`${deleteTarget.name} removed.`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      // 409 when employees or QR codes still reference this office.
      if (err.status === 409) setDeleteBlocked(err.message);
      else toast.fromError(err);
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, toast]);

  return (
    <>
      <PageHeader
        title="Office Locations & Geofence"
        subtitle="A punch is only accepted inside the geofence around one of these coordinates."
        actions={
          <Button variant="primary" icon={Plus} onClick={openCreate}>
            Add office
          </Button>
        }
      />

      {loading ? (
        <LoadingBlock label="Loading office locations…" />
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : offices.length === 0 ? (
        <Card>
          <EmptyState
            icon={Building2}
            title="No office locations yet"
            message="Add the place your employees work. Attendance is geofenced to these coordinates, so nothing else can be set up until one exists."
            action={
              <Button variant="primary" icon={Plus} onClick={openCreate}>
                Add the first office
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-5">
          {offices.map((o) => (
            <Card key={o._id} className="p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[1rem] font-bold text-navy-900">{o.name}</h3>
                    {!o.isActive && <Badge variant="neutral">Inactive</Badge>}
                    <Badge variant="info">
                      {o.employeeCount} employee{o.employeeCount === 1 ? '' : 's'}
                    </Badge>
                  </div>
                  {o.address && (
                    <p className="mt-1 text-[0.85rem] leading-relaxed text-slateish-600">
                      {o.address}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[0.8rem]">
                    <span className="inline-flex items-center gap-1.5 text-slateish-600">
                      <MapPin size={13} className="text-slateish-400" />
                      <span className="font-mono text-[0.78rem] text-navy-900">
                        {o.latitude}, {o.longitude}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-slateish-600">
                      <Radius size={13} className="text-slateish-400" />
                      <span className="font-semibold tnum text-navy-900">
                        {formatDistance(o.geofenceRadiusMeters)}
                      </span>
                      geofence
                    </span>
                    <span className="text-slateish-500">{o.timezone}</span>
                    <a
                      href={`https://www.google.com/maps?q=${o.latitude},${o.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-accent hover:text-accent-dark"
                    >
                      Open in Google Maps
                      <ExternalLink size={12} />
                    </a>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Toggle
                    checked={o.isActive}
                    disabled={busyId === o._id}
                    onChange={(next) => toggleActive(o, next)}
                    label="Active"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={Radius}
                    onClick={() => setGeofenceTarget(o)}
                  >
                    Geofence
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={Pencil}
                    onClick={() => openEdit(o)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={Trash2}
                    onClick={() => {
                      setDeleteTarget(o);
                      setDeleteBlocked('');
                    }}
                    aria-label={`Delete ${o.name}`}
                  />
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="lg"
        title={editing === 'new' ? 'Add office location' : `Edit ${editing?.name || 'office'}`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" loading={saving} onClick={save}>
              {editing === 'new' ? 'Add office' : 'Save changes'}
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
          <Field label="Office name" required error={formErrors.name} className="sm:col-span-2">
            <Input
              value={form.name}
              error={formErrors.name}
              maxLength={120}
              placeholder="Head Office"
              onChange={(e) => {
                setForm((f) => ({ ...f, name: e.target.value }));
                setFormErrors((x) => ({ ...x, name: undefined }));
              }}
            />
          </Field>
          <Field label="Address" error={formErrors.address} className="sm:col-span-2">
            <Input
              value={form.address}
              error={formErrors.address}
              maxLength={400}
              onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
            />
          </Field>

          <div className="sm:col-span-2">
            <Button
              variant="secondary"
              icon={Crosshair}
              loading={locating}
              onClick={useMyLocation}
            >
              Use my current location
            </Button>
            {geoError && (
              <div className="mt-3">
                <Alert variant="warning">{geoError}</Alert>
              </div>
            )}
          </div>

          <Field
            label="Latitude"
            required
            error={formErrors.latitude}
            hint="Between -90 and 90, e.g. 19.0760"
          >
            <Input
              value={form.latitude}
              error={formErrors.latitude}
              inputMode="decimal"
              className="font-mono"
              onChange={(e) => {
                setForm((f) => ({ ...f, latitude: e.target.value }));
                setFormErrors((x) => ({ ...x, latitude: undefined }));
              }}
            />
          </Field>
          <Field
            label="Longitude"
            required
            error={formErrors.longitude}
            hint="Between -180 and 180, e.g. 72.8777"
          >
            <Input
              value={form.longitude}
              error={formErrors.longitude}
              inputMode="decimal"
              className="font-mono"
              onChange={(e) => {
                setForm((f) => ({ ...f, longitude: e.target.value }));
                setFormErrors((x) => ({ ...x, longitude: undefined }));
              }}
            />
          </Field>
          <Field
            label="Geofence radius (metres)"
            error={formErrors.geofenceRadiusMeters}
            hint="10 – 20,000 m. You can fine-tune this later with the geofence editor."
          >
            <Input
              type="number"
              min={10}
              max={20000}
              value={form.geofenceRadiusMeters}
              error={formErrors.geofenceRadiusMeters}
              onChange={(e) =>
                setForm((f) => ({ ...f, geofenceRadiusMeters: e.target.value }))
              }
            />
          </Field>
          <Field
            label="Timezone"
            error={formErrors.timezone}
            hint="Decides which calendar day a punch belongs to."
          >
            <Input
              value={form.timezone}
              error={formErrors.timezone}
              placeholder="Asia/Kolkata"
              onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
            />
          </Field>
        </div>
      </Modal>

      <GeofenceEditor
        office={geofenceTarget}
        onClose={() => setGeofenceTarget(null)}
        onSaved={() => {
          setGeofenceTarget(null);
          setReloadKey((k) => k + 1);
        }}
      />

      <Modal
        open={Boolean(deleteTarget) && Boolean(deleteBlocked)}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteBlocked('');
        }}
        title="This office cannot be deleted"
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
          Switch the office off with the <strong>Active</strong> toggle instead. Past
          attendance keeps pointing at it, so your records stay intact.
        </p>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget) && !deleteBlocked}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title="Delete this office location?"
        confirmLabel="Delete office"
        message={
          deleteTarget
            ? `${deleteTarget.name} will be removed. This is only possible while no employees and no QR codes reference it.`
            : ''
        }
      />
    </>
  );
}

function GeofenceEditor({ office, onClose, onSaved }) {
  const toast = useToast();
  const [radius, setRadius] = useState(150);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (office) setRadius(office.geofenceRadiusMeters);
  }, [office]);

  const save = async () => {
    setSaving(true);
    try {
      await locationApi.updateGeofence(office._id, Number(radius));
      toast.success(`${office.name} geofence set to ${radius} m.`);
      onSaved();
    } catch (err) {
      toast.fromError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(office)}
      onClose={onClose}
      title="Geofence radius"
      subtitle={office?.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={Number(radius) === office?.geofenceRadiusMeters}
            onClick={save}
          >
            Save radius
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed text-slateish-600">
        An employee&apos;s phone must report a GPS position within this many metres of the
        office coordinates, or the punch is refused. A tighter radius is stricter but will
        reject people whose phone gives a poor fix indoors; a wider one is forgiving but
        would accept a punch from the street outside.
      </p>

      <div className="mt-6 text-center">
        <p className="text-4xl font-bold tnum text-navy-900">{radius}</p>
        <p className="text-[0.78rem] font-semibold uppercase tracking-wider text-slateish-400">
          metres
        </p>
      </div>

      <input
        type="range"
        min={10}
        max={2000}
        step={10}
        value={radius}
        onChange={(e) => setRadius(Number(e.target.value))}
        className="mt-5 w-full accent-navy-900"
        aria-label="Geofence radius in metres"
      />
      <div className="mt-1 flex justify-between text-[0.72rem] tnum text-slateish-400">
        <span>10 m</span>
        <span>2,000 m</span>
      </div>

      <div className="mt-5">
        <Field label="Exact value (metres)">
          <Input
            type="number"
            min={10}
            max={2000}
            value={radius}
            onChange={(e) => setRadius(e.target.value)}
          />
        </Field>
      </div>
    </Modal>
  );
}
