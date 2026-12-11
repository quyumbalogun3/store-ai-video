import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { api } from '../lib/api.js';
import { formatNaira } from '../lib/format.js';
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  FilmIcon,
  ImageIcon,
  InfoIcon,
  SparklesIcon,
  UploadIcon,
} from './Icons.jsx';
import StatusBadge from './StatusBadge.jsx';

const DRAFT_KEY = 'sav_generation_draft';
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MIN_PROMPT = 8;
const MAX_PROMPT = 1200;
const MAX_DIMENSION = 1600;

/* Accepted source formats. `label` is what the user sees, `encode` is what the
   canvas re-encodes to — PNG and WebP stay in their own format so transparency
   survives the upload pipeline. */
const FORMATS = {
  'image/jpeg': { label: 'JPG', encode: 'image/jpeg', quality: 0.86 },
  'image/png': { label: 'PNG', encode: 'image/png' },
  'image/webp': { label: 'WEBP', encode: 'image/webp', quality: 0.9 },
};

const PROMPT_IDEAS = [
  {
    label: 'Cinematic push-in',
    text: 'Slow cinematic push-in on the subject, soft rim lighting, shallow depth of field, gentle handheld motion.',
  },
  {
    label: 'Fashion walk',
    text: 'The subject turns toward the camera and walks forward confidently, fabric moving naturally, studio lighting, 35mm film look.',
  },
  {
    label: 'Product reveal',
    text: 'Camera orbits the product slowly while light sweeps across its surface, glossy reflections, dark premium backdrop.',
  },
  {
    label: 'Golden hour',
    text: 'Warm golden-hour sunlight drifts across the scene, dust particles in the air, subtle camera drift, dreamy atmosphere.',
  },
];

/** Resolve the real image format, falling back to the file extension when the
 *  browser reports an empty or non-standard MIME type. */
function resolveFormat(file) {
  const type = String(file.type || '').toLowerCase();
  if (type === 'image/jpg') return 'image/jpeg';
  if (FORMATS[type]) return type;

  const name = String(file.name || '').toLowerCase();
  if (/\.jpe?g$/.test(name)) return 'image/jpeg';
  if (/\.png$/.test(name)) return 'image/png';
  if (/\.webp$/.test(name)) return 'image/webp';
  return null;
}

function formatBytes(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Decode, downscale and re-encode the chosen file, keeping its format. */
function prepareImage(file, format) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      try {
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        if (!width || !height) throw new Error('That image appears to be empty.');

        const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));

        const context = canvas.getContext('2d');
        if (!context) throw new Error('Your browser could not process that image.');

        const spec = FORMATS[format];
        // JPEG has no alpha channel; paint a dark backdrop so transparency does
        // not turn into white blocks. PNG/WebP keep their alpha.
        if (spec.encode === 'image/jpeg') {
          context.fillStyle = '#0a0a18';
          context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        const dataUrl = spec.quality
          ? canvas.toDataURL(spec.encode, spec.quality)
          : canvas.toDataURL(spec.encode);

        resolve({
          dataUrl,
          name: file.name || `upload.${spec.label.toLowerCase()}`,
          size: file.size,
          width,
          height,
          format: spec.label,
          encodedBytes: Math.round((dataUrl.length * 3) / 4),
        });
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('That file could not be read as an image. Try another JPG, PNG or WebP.'));
    };

    image.src = objectUrl;
  });
}

export default function Generator({ variant = 'hero', onCreated }) {
  const { user, catalog } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const promptRef = useRef(null);
  const modelGroupRef = useRef(null);
  const restoredDraft = useRef(false);

  const models = catalog?.models ?? [];
  const durations = catalog?.durations ?? [5, 10];
  const aspectRatios = catalog?.aspectRatios ?? ['16:9', '9:16', '1:1'];
  const videoIntegration = catalog?.integrations?.video;

  const [image, setImage] = useState(null);
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState('');
  const [duration, setDuration] = useState(durations[0]);
  const [aspect, setAspect] = useState('16:9');
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const selectedModel = models.find((model) => model.id === modelId) || models[0] || null;
  const promptLength = prompt.trim().length;
  const promptTooShort = promptLength > 0 && promptLength < MIN_PROMPT;

  useEffect(() => {
    if (!modelId && models.length > 0) setModelId(models[0].id);
  }, [models, modelId]);

  useEffect(() => {
    if (restoredDraft.current) return;
    restoredDraft.current = true;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      sessionStorage.removeItem(DRAFT_KEY);
      const draft = JSON.parse(raw);
      if (draft.prompt) setPrompt(draft.prompt);
      if (draft.modelId) setModelId(draft.modelId);
      if (draft.duration) setDuration(draft.duration);
      if (draft.aspect) setAspect(draft.aspect);
      if (draft.image?.dataUrl) setImage(draft.image);
    } catch {
      /* ignore malformed drafts */
    }
  }, []);

  function selectModel(model) {
    setModelId(model.id);
    setErrors((current) => ({ ...current, model: undefined }));
    if (duration > model.maxDuration) setDuration(model.maxDuration);
  }

  async function acceptFile(file) {
    setError('');
    if (!file) return;

    const format = resolveFormat(file);
    if (!format) {
      setErrors((current) => ({
        ...current,
        image: 'Unsupported file. Please choose a JPG, PNG or WebP image.',
      }));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrors((current) => ({
        ...current,
        image: `That image is ${formatBytes(file.size)}. Please choose a file under 12 MB.`,
      }));
      return;
    }

    setReading(true);
    try {
      const prepared = await prepareImage(file, format);
      setImage(prepared);
      setErrors((current) => ({ ...current, image: undefined }));
      setResult(null);
      notify(`${prepared.format} image ready · ${prepared.width}×${prepared.height}`, 'success');
    } catch (uploadError) {
      setErrors((current) => ({ ...current, image: uploadError.message }));
    } finally {
      setReading(false);
    }
  }

  function onFileChange(event) {
    acceptFile(event.target.files?.[0]);
    event.target.value = '';
  }

  function onDrop(event) {
    event.preventDefault();
    setDragging(false);
    acceptFile(event.dataTransfer.files?.[0]);
  }

  function removeImage() {
    setImage(null);
    setResult(null);
    setErrors((current) => ({ ...current, image: undefined }));
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function reset() {
    setImage(null);
    setPrompt('');
    setResult(null);
    setError('');
    setErrors({});
    setDuration(durations[0]);
    setAspect('16:9');
  }

  function validate() {
    const next = {};
    if (!image) next.image = 'Add a JPG, PNG or WebP image before generating.';
    if (!prompt.trim()) next.prompt = 'Describe the motion you want in your video.';
    else if (prompt.trim().length < MIN_PROMPT)
      next.prompt = `Add a little more detail — at least ${MIN_PROMPT} characters.`;
    if (!selectedModel) next.model = 'Choose an AI model to continue.';
    return next;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    const nextErrors = validate();
    setErrors(nextErrors);

    if (nextErrors.image || nextErrors.prompt || nextErrors.model) {
      setError('Check the highlighted fields before generating.');
      if (nextErrors.image) fileInputRef.current?.click();
      else if (nextErrors.prompt) promptRef.current?.focus();
      else modelGroupRef.current?.focus();
      return;
    }

    if (!user) {
      try {
        sessionStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({ prompt, modelId, duration, aspect, image }),
        );
      } catch {
        /* draft is a convenience only */
      }
      notify('Sign in to save your job and generate.', 'info');
      navigate('/login?next=%2Fstudio');
      return;
    }

    setBusy(true);
    try {
      const data = await api.createGeneration({
        prompt: prompt.trim(),
        modelId,
        durationSeconds: duration,
        aspectRatio: aspect,
        imageDataUrl: image.dataUrl,
        imageName: image.name,
      });
      setResult(data);
      notify('Job saved to your dashboard', 'success');
      if (typeof onCreated === 'function') onCreated(data.generation);
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  }

  const estimateKobo = selectedModel ? selectedModel.nairaPerSecond * duration * 100 : 0;
  const previewAspect = aspect.replace(':', ' / ');
  const previewImage = result?.generation?.thumbnail || image?.dataUrl;

  return (
    <section className={`generator generator-${variant}`} aria-label="AI video generator">
      <form className="generator-form" onSubmit={handleSubmit} noValidate>
        <div className="gen-head">
          <div>
            <span className="eyebrow">Image to video</span>
            <h2>Create your clip</h2>
          </div>
          <span className="gen-steps">4 steps</span>
        </div>

        {/* 1 — source image */}
        <div className={`field ${errors.image ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <label htmlFor="source-image">1. Source image</label>
            <span className="field-hint">JPG, PNG or WebP · up to 12 MB</span>
          </div>

          {image ? (
            <div className="upload-preview">
              <div className="upload-thumb">
                <img src={image.dataUrl} alt={`Preview of ${image.name}`} />
                <span className="upload-format">{image.format}</span>
              </div>
              <div className="upload-preview-meta">
                <strong title={image.name}>{image.name}</strong>
                <span>
                  {image.width} × {image.height} px · {formatBytes(image.size)} · ready to upload
                </span>
                <span className="upload-ok">
                  <CheckIcon width={12} height={12} /> Image attached
                </span>
              </div>
              <div className="upload-preview-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadIcon width={14} height={14} /> Replace
                </button>
                <button type="button" className="btn btn-ghost btn-sm btn-danger-ghost" onClick={removeImage}>
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`dropzone ${dragging ? 'is-dragging' : ''} ${reading ? 'is-reading' : ''}`}
              role="button"
              tabIndex={0}
              aria-label="Upload a source image"
              aria-describedby={errors.image ? 'source-image-error' : undefined}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <span className="dropzone-icon">
                {reading ? <span className="spinner" /> : <UploadIcon width={22} height={22} />}
              </span>
              <p>
                <strong>{reading ? 'Reading your image…' : 'Drag an image here'}</strong>
                {!reading && ' or click to browse'}
              </p>
              <span className="field-hint">A clear photo of a person, product or scene works best</span>
              <span className="dropzone-formats">
                <em>JPG</em>
                <em>PNG</em>
                <em>WEBP</em>
              </span>
            </div>
          )}

          <input
            ref={fileInputRef}
            id="source-image"
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
            className="sr-only"
            onChange={onFileChange}
          />

          {errors.image && (
            <p className="field-error" id="source-image-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.image}
            </p>
          )}
        </div>

        {/* 2 — prompt */}
        <div className={`field ${errors.prompt ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <label htmlFor="prompt">2. Describe the motion</label>
            <span className={`field-hint ${promptTooShort ? 'is-warn' : ''}`}>
              {prompt.length}/{MAX_PROMPT}
            </span>
          </div>
          <textarea
            id="prompt"
            ref={promptRef}
            className="input textarea"
            rows={3}
            maxLength={MAX_PROMPT}
            placeholder="Slow dolly-in on the subject as confetti falls, warm studio lighting, shallow depth of field…"
            value={prompt}
            aria-invalid={Boolean(errors.prompt)}
            aria-describedby={errors.prompt ? 'prompt-error' : 'prompt-hint'}
            onChange={(event) => {
              setPrompt(event.target.value);
              setErrors((current) => ({ ...current, prompt: undefined }));
            }}
          />
          <div className="prompt-tools">
            <span className="field-hint" id="prompt-hint">
              {prompt.trim()
                ? `${promptLength} characters · camera move, lighting and mood work best`
                : 'Tip: name the camera move, lighting and mood.'}
            </span>
            {prompt && (
              <button
                type="button"
                className="link-inline link-button"
                onClick={() => {
                  setPrompt('');
                  promptRef.current?.focus();
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="chip-row chip-row-wrap">
            {PROMPT_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                className="chip chip-soft"
                onClick={() => {
                  setPrompt(idea.text);
                  setErrors((current) => ({ ...current, prompt: undefined }));
                }}
              >
                {idea.label}
              </button>
            ))}
          </div>
          {errors.prompt && (
            <p className="field-error" id="prompt-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.prompt}
            </p>
          )}
        </div>

        {/* 3 — model */}
        <div className={`field ${errors.model ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <span className="label-text" id="model-label">
              3. AI model
            </span>
            <span className="field-hint">
              {selectedModel
                ? `Selected: ${selectedModel.name}`
                : models.length
                  ? 'Choose a model'
                  : 'Loading models…'}
            </span>
          </div>
          <div
            className="model-grid"
            role="radiogroup"
            aria-labelledby="model-label"
            aria-describedby={errors.model ? 'model-error' : undefined}
            ref={modelGroupRef}
            tabIndex={-1}
          >
            {models.map((model) => {
              const selected = selectedModel?.id === model.id;
              return (
                <button
                  type="button"
                  key={model.id}
                  role="radio"
                  aria-checked={selected}
                  aria-label={`${model.name} by ${model.vendor}, ${model.badge}, ${formatNaira(
                    model.nairaPerSecond * 100,
                    { decimals: 0 },
                  )} per second, up to ${model.maxDuration} seconds`}
                  className={`model-card ${selected ? 'is-selected' : ''}`}
                  onClick={() => selectModel(model)}
                >
                  <span className="model-card-top">
                    <strong>{model.name}</strong>
                    <span className={`model-check ${selected ? 'is-on' : ''}`}>
                      {selected ? <CheckIcon width={11} height={11} /> : null}
                    </span>
                  </span>
                  <span className="model-vendor">
                    {model.vendor}
                    <em className="model-badge">{model.badge}</em>
                  </span>
                  <span className="model-tagline">{model.tagline}</span>
                  <span className="model-meta">
                    <span className="model-price">
                      {formatNaira(model.nairaPerSecond * 100, { decimals: 0 })}
                      <em>/sec</em>
                    </span>
                    <span className="model-limit">up to {model.maxDuration}s</span>
                  </span>
                </button>
              );
            })}
            {models.length === 0 && (
              <p className="field-hint">Model catalogue is loading. Check your connection.</p>
            )}
          </div>
          {errors.model && (
            <p className="field-error" id="model-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.model}
            </p>
          )}
        </div>

        {/* 4 — duration + aspect */}
        <div className="field-row">
          <div className="field">
            <span className="label-text" id="duration-label">
              4. Duration
            </span>
            <div className="duration-row" role="radiogroup" aria-labelledby="duration-label">
              {durations.map((option) => {
                const disabled = selectedModel ? option > selectedModel.maxDuration : false;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={duration === option}
                    className={`duration-option ${duration === option ? 'is-active' : ''}`}
                    disabled={disabled}
                    title={
                      disabled && selectedModel
                        ? `${selectedModel.name} supports up to ${selectedModel.maxDuration}s`
                        : `${option} second video`
                    }
                    onClick={() => setDuration(option)}
                  >
                    <strong>{option} seconds</strong>
                    <em>{option === 5 ? 'Quick draft' : 'Full scene'}</em>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="field">
            <span className="label-text">Aspect ratio</span>
            <div className="chip-row" role="group" aria-label="Aspect ratio">
              {aspectRatios.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chip ${aspect === option ? 'is-active' : ''}`}
                  aria-pressed={aspect === option}
                  onClick={() => setAspect(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{error}</span>
          </div>
        )}

        <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
          {busy ? (
            <>
              <span className="spinner" /> Saving job…
            </>
          ) : (
            <>
              <SparklesIcon width={18} height={18} /> Generate Video
            </>
          )}
        </button>
        <p className="gen-footnote">
          {user
            ? `Estimated ${formatNaira(estimateKobo, { decimals: 0 })} · no charge is made until rendering is connected.`
            : 'Sign in to save jobs to your dashboard. Nothing is charged today.'}
        </p>
      </form>

      <aside className="generator-preview">
        <div className="preview-shell">
          <div className="preview-topbar">
            <span className="preview-dots">
              <i />
              <i />
              <i />
            </span>
            <span className="preview-title">
              {aspect} · {duration}s
            </span>
          </div>
          <div className="preview-stage" style={{ aspectRatio: previewAspect }}>
            {previewImage ? (
              <img
                src={previewImage}
                alt={result ? 'Source frame for your video job' : 'Selected source image'}
              />
            ) : (
              <div className="preview-empty">
                <span className="preview-empty-icon">
                  <FilmIcon width={26} height={26} />
                </span>
                <strong>Your preview appears here</strong>
                <p>Upload an image and generate to see your clip preview.</p>
              </div>
            )}
            {result ? (
              <div className="preview-overlay">
                <StatusBadge status={result.generation.status} />
              </div>
            ) : (
              previewImage && (
                <div className="preview-overlay">
                  <span className="badge badge-info">
                    <ImageIcon width={13} height={13} /> Source ready
                  </span>
                </div>
              )
            )}
          </div>
        </div>

        {result ? (
          <div className="result-card" aria-live="polite">
            <div className="notice notice-warning">
              <InfoIcon width={18} height={18} />
              <div>
                <strong>Video rendering is not connected yet</strong>
                <p>
                  {result.generation.message ||
                    'Your job is saved as “awaiting provider”. No video was generated and nothing was charged.'}
                </p>
              </div>
            </div>
            <dl className="result-meta">
              <div>
                <dt>Job reference</dt>
                <dd>
                  <code>{result.generation.id.slice(0, 8)}</code>
                </dd>
              </div>
              <div>
                <dt>Model</dt>
                <dd>{result.generation.modelName}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <StatusBadge status={result.generation.status} />
                </dd>
              </div>
            </dl>
            <div className="result-actions">
              <Link to="/dashboard" className="btn btn-secondary btn-sm">
                Open dashboard
              </Link>
              <button type="button" className="btn btn-ghost btn-sm" onClick={reset}>
                Start over
              </button>
            </div>
          </div>
        ) : (
          <div className="cost-card">
            <div className="cost-row">
              <span>Model</span>
              <strong>{selectedModel?.name ?? '—'}</strong>
            </div>
            <div className="cost-row">
              <span>Duration</span>
              <strong>{duration} seconds</strong>
            </div>
            <div className="cost-row">
              <span>Rate</span>
              <strong>
                {selectedModel
                  ? `${formatNaira(selectedModel.nairaPerSecond * 100, { decimals: 0 })}/sec`
                  : '—'}
              </strong>
            </div>
            <div className="cost-total">
              <span>Estimated cost</span>
              <strong>{formatNaira(estimateKobo, { decimals: 0 })}</strong>
            </div>
            <p className="field-hint">
              Estimates in Naira. You are only charged when a provider renders your clip.
            </p>
          </div>
        )}

        <div className={`notice ${videoIntegration?.connected ? 'notice-info' : 'notice-muted'}`}>
          <ClockIcon width={18} height={18} />
          <div>
            <strong>{videoIntegration?.connected ? 'Provider connected' : 'Rendering not connected'}</strong>
            <p>
              {videoIntegration?.note ||
                'AI video rendering is not connected yet. Jobs are saved for when the provider goes live.'}
            </p>
          </div>
        </div>
      </aside>
    </section>
  );
}
