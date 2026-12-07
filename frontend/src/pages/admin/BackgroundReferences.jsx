import { useCallback, useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Info, Pencil, Plus, RefreshCcw, Trash2, Upload } from 'lucide-react';
import { backgroundApi, locationApi } from '../../services/api';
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
  Select,
  Textarea,
  Toggle,
} from '../../components/ui';
import AuthImage from '../../components/ui/AuthImage';
import { formatDateTime, formatScore } from '../../utils/format';

export default function BackgroundReferences() {
  const toast = useToast();

  const [refs, setRefs] = useState([]);
  const [offices, setOffices] = useState([]);
  const [officeFilter, setOfficeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [replaceTarget, setReplaceTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await locationApi.list();
        if (!cancelled) setOffices(res.data);
      } catch {
        // The office filter and the upload form fall back to an empty list.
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
        const params = officeFilter ? { officeLocation: officeFilter } : undefined;
        const res = await backgroundApi.list(params);
        if (!cancelled) setRefs(res.data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setRefs([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [officeFilter, reloadKey]);

  const toggleActive = useCallback(
    async (item, next) => {
      setBusyId(item._id);
      try {
        await backgroundApi.setActive(item._id, next);
        toast.success(`"${item.name}" ${next ? 'activated' : 'deactivated'}.`);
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
    try {
      await backgroundApi.remove(deleteTarget._id);
      toast.success(`"${deleteTarget.name}" removed.`);
      setDeleteTarget(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.fromError(err);
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, toast]);

  return (
    <>
      <PageHeader
        title="Workplace Reference Images"
        subtitle="Approved photos of your workplace, used to confirm a punch really happened there."
        actions={
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => setUploadOpen(true)}
            disabled={offices.length === 0}
          >
            Upload reference
          </Button>
        }
      />

      <div className="mb-5">
        <Alert variant="info" title="What these images are for" icon={Info}>
          When an employee marks attendance they photograph the space around them, and the
          system compares that photo against these approved reference images to confirm they
          are actually at the workplace. No facial recognition is performed — only the
          surroundings are compared, never the person.
        </Alert>
      </div>

      {offices.length > 1 && (
        <div className="mb-5 max-w-xs">
          <Field label="Office">
            <Select value={officeFilter} onChange={(e) => setOfficeFilter(e.target.value)}>
              <option value="">All offices</option>
              {offices.map((o) => (
                <option key={o._id} value={o._id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}

      {loading ? (
        <LoadingBlock label="Loading reference images…" />
      ) : error ? (
        <Card>
          <ErrorState message={error} onRetry={() => setReloadKey((k) => k + 1)} />
        </Card>
      ) : refs.length === 0 ? (
        <Card>
          <EmptyState
            icon={ImageIcon}
            title="No reference images yet"
            message={
              offices.length === 0
                ? 'Add an office location first — a reference image always belongs to one office.'
                : 'Upload a few clear photos of the workplace from the angles employees are likely to shoot from.'
            }
            action={
              offices.length > 0 && (
                <Button variant="primary" icon={Plus} onClick={() => setUploadOpen(true)}>
                  Upload the first reference
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {refs.map((item) => (
            <Card key={item._id} className="flex flex-col overflow-hidden">
              <AuthImage
                src={item.imageUrl}
                alt={item.name}
                className="aspect-[4/3] w-full object-cover"
              />
              <div className="flex flex-1 flex-col p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-[0.95rem] font-bold text-navy-900">
                        {item.name}
                      </h3>
                      {!item.isActive && <Badge variant="neutral">Inactive</Badge>}
                    </div>
                    <p className="mt-0.5 text-[0.78rem] text-slateish-500">
                      {item.officeLocation?.name || 'Unknown office'}
                    </p>
                  </div>
                  <Toggle
                    checked={item.isActive}
                    disabled={busyId === item._id}
                    onChange={(next) => toggleActive(item, next)}
                  />
                </div>

                {item.description && (
                  <p className="mt-2.5 text-[0.82rem] leading-relaxed text-slateish-600">
                    {item.description}
                  </p>
                )}

                <dl className="mt-3 space-y-1.5 text-[0.78rem]">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-slateish-500">Match threshold</dt>
                    <dd className="font-semibold text-navy-900">
                      {item.threshold != null ? formatScore(item.threshold) : 'Global default'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="shrink-0 text-slateish-500">Fingerprint</dt>
                    <dd className="truncate font-mono text-[0.72rem] text-slateish-600">
                      {item.fingerprint?.phash || '—'}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-slateish-500">Uploaded</dt>
                    <dd className="text-slateish-600">{formatDateTime(item.createdAt)}</dd>
                  </div>
                </dl>

                <div className="mt-auto flex flex-wrap gap-2 pt-4">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={Pencil}
                    onClick={() => setEditTarget(item)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={RefreshCcw}
                    onClick={() => setReplaceTarget(item)}
                  >
                    Replace image
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={Trash2}
                    onClick={() => setDeleteTarget(item)}
                    aria-label={`Delete ${item.name}`}
                  />
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <UploadModal
        open={uploadOpen}
        offices={offices}
        onClose={() => setUploadOpen(false)}
        onUploaded={() => {
          setUploadOpen(false);
          setReloadKey((k) => k + 1);
        }}
      />

      <EditModal
        item={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={() => {
          setEditTarget(null);
          setReloadKey((k) => k + 1);
        }}
      />

      <ReplaceModal
        item={replaceTarget}
        onClose={() => setReplaceTarget(null)}
        onReplaced={() => {
          setReplaceTarget(null);
          setReloadKey((k) => k + 1);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        loading={deleting}
        title="Delete this reference image?"
        confirmLabel="Delete reference"
        message={
          deleteTarget
            ? `"${deleteTarget.name}" and its stored photo will be removed. Punches will no longer be compared against this angle, which may send more submissions to the review queue.`
            : ''
        }
      />
    </>
  );
}

/** Local file picker with a preview, shared by the upload and replace flows. */
function ImagePicker({ file, onPick, error }) {
  const inputRef = useRef(null);
  const [preview, setPreview] = useState('');

  useEffect(() => {
    if (!file) {
      setPreview('');
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <Field
      label="Workplace photo"
      required
      error={error}
      hint="A clear, well-lit photo with plenty of detail. Blank walls cannot be matched."
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => onPick(e.target.files?.[0] || null)}
      />
      {preview ? (
        <div className="space-y-2">
          <img
            src={preview}
            alt="Selected workplace photo"
            className="aspect-[4/3] w-full rounded-xl border border-slateish-200 object-cover"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={Upload}
              onClick={() => inputRef.current?.click()}
            >
              Choose another
            </Button>
            <span className="truncate text-[0.75rem] text-slateish-500">{file.name}</span>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2
                      border-dashed bg-slateish-50 px-4 py-10 transition hover:bg-slateish-100 ${
                        error ? 'border-danger' : 'border-slateish-300'
                      }`}
        >
          <Upload size={22} className="text-slateish-400" />
          <span className="text-[0.85rem] font-semibold text-navy-900">Choose a photo</span>
          <span className="text-[0.75rem] text-slateish-500">JPEG or PNG</span>
        </button>
      )}
    </Field>
  );
}

function ThresholdField({ value, onChange }) {
  const enabled = value !== '';
  return (
    <Field
      label="Match threshold for this reference"
      hint="Leave off to use the system-wide threshold. Raise it for a distinctive angle, lower it for a plain one."
    >
      <div className="rounded-xl border border-slateish-200 bg-slateish-50 p-3.5">
        <Toggle
          checked={enabled}
          onChange={(on) => onChange(on ? '0.7' : '')}
          label={enabled ? `Custom: ${Math.round(Number(value) * 100)}%` : 'Use global default'}
        />
        {enabled && (
          <>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              className="mt-3 w-full accent-navy-900"
              aria-label="Match threshold"
            />
            <div className="flex justify-between text-[0.72rem] tnum text-slateish-400">
              <span>0%</span>
              <span>100%</span>
            </div>
          </>
        )}
      </div>
    </Field>
  );
}

function UploadModal({ open, offices, onClose, onUploaded }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', description: '', officeLocation: '', threshold: '' });
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setForm({
        name: '',
        description: '',
        officeLocation: offices[0]?._id || '',
        threshold: '',
      });
      setFile(null);
      setErrors({});
      setAlert('');
    }
  }, [open, offices]);

  const submit = async () => {
    if (!file) {
      setErrors({ image: 'Choose a photo of the workplace.' });
      return;
    }
    setSaving(true);
    setErrors({});
    setAlert('');
    try {
      await backgroundApi.create({
        name: form.name.trim(),
        description: form.description.trim(),
        officeLocation: form.officeLocation,
        threshold: form.threshold,
        image: file,
      });
      toast.success(`"${form.name.trim()}" added as a reference.`);
      onUploaded();
    } catch (err) {
      // A featureless image comes back as a 400 with an explanatory message.
      if (err.details && typeof err.details === 'object') setErrors(err.details);
      else setAlert(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Upload a workplace reference"
      subtitle="Photograph the space from an angle employees will realistically capture."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={submit}>
            Upload reference
          </Button>
        </>
      }
    >
      {alert && (
        <div className="mb-4">
          <Alert variant="danger">{alert}</Alert>
        </div>
      )}

      <div className="space-y-4">
        <Field label="Name" required error={errors.name}>
          <Input
            value={form.name}
            error={errors.name}
            maxLength={120}
            placeholder="Reception desk"
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </Field>
        <Field label="Description" error={errors.description}>
          <Textarea
            value={form.description}
            error={errors.description}
            maxLength={500}
            rows={2}
            placeholder="Facing the main entrance from behind the desk."
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </Field>
        <Field label="Office" required error={errors.officeLocation}>
          <Select
            value={form.officeLocation}
            error={errors.officeLocation}
            onChange={(e) => setForm((f) => ({ ...f, officeLocation: e.target.value }))}
          >
            <option value="">Choose an office</option>
            {offices.map((o) => (
              <option key={o._id} value={o._id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
        <ThresholdField
          value={form.threshold}
          onChange={(v) => setForm((f) => ({ ...f, threshold: v }))}
        />
        <ImagePicker file={file} onPick={setFile} error={errors.image} />
      </div>
    </Modal>
  );
}

function EditModal({ item, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ name: '', description: '', threshold: '' });
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (item) {
      setForm({
        name: item.name || '',
        description: item.description || '',
        threshold: item.threshold != null ? String(item.threshold) : '',
      });
      setErrors({});
      setAlert('');
    }
  }, [item]);

  const submit = async () => {
    setSaving(true);
    setErrors({});
    setAlert('');
    try {
      await backgroundApi.update(item._id, {
        name: form.name.trim(),
        description: form.description.trim(),
        threshold: form.threshold === '' ? null : Number(form.threshold),
      });
      toast.success(`"${form.name.trim()}" updated.`);
      onSaved();
    } catch (err) {
      if (err.details && typeof err.details === 'object') setErrors(err.details);
      else setAlert(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(item)}
      onClose={onClose}
      title="Edit reference"
      subtitle={item?.officeLocation?.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={submit}>
            Save changes
          </Button>
        </>
      }
    >
      {alert && (
        <div className="mb-4">
          <Alert variant="danger">{alert}</Alert>
        </div>
      )}
      <div className="space-y-4">
        <Field label="Name" required error={errors.name}>
          <Input
            value={form.name}
            error={errors.name}
            maxLength={120}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </Field>
        <Field label="Description" error={errors.description}>
          <Textarea
            value={form.description}
            error={errors.description}
            maxLength={500}
            rows={2}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </Field>
        <ThresholdField
          value={form.threshold}
          onChange={(v) => setForm((f) => ({ ...f, threshold: v }))}
        />
      </div>
    </Modal>
  );
}

function ReplaceModal({ item, onClose, onReplaced }) {
  const toast = useToast();
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setFile(null);
    setErrors({});
    setAlert('');
  }, [item]);

  const submit = async () => {
    if (!file) {
      setErrors({ image: 'Choose the replacement photo.' });
      return;
    }
    setSaving(true);
    setErrors({});
    setAlert('');
    try {
      await backgroundApi.replaceImage(item._id, file);
      toast.success(`The photo for "${item.name}" was replaced.`);
      onReplaced();
    } catch (err) {
      if (err.details && typeof err.details === 'object') setErrors(err.details);
      else setAlert(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(item)}
      onClose={onClose}
      title="Replace the reference photo"
      subtitle={item?.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={submit}>
            Replace photo
          </Button>
        </>
      }
    >
      {alert && (
        <div className="mb-4">
          <Alert variant="danger">{alert}</Alert>
        </div>
      )}
      <Alert variant="warning">
        The fingerprint is recomputed from the new photo, so punches will be compared against
        this angle from now on. Replace the image after the space has been rearranged.
      </Alert>
      <div className="mt-4">
        <ImagePicker file={file} onPick={setFile} error={errors.image} />
      </div>
    </Modal>
  );
}
