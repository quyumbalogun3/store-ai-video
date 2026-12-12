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
  GalleryIcon,
  ImageIcon,
  InfoIcon,
  SparklesIcon,
  UploadIcon,
} from './Icons.jsx';
import StatusBadge from './StatusBadge.jsx';
import {
  ACCEPT_ATTRIBUTE,
  describeUploadError,
  detectInAppBrowser,
  formatBytes,
  inspectUploadFile,
  prepareImage,
} from '../lib/imageUpload.js';

const DRAFT_KEY = 'sav_generation_draft';

/* Resolved once: an in-app WebView blocks Android file pickers, so the upload
   area shows a working route instead of failing silently. */
const IN_APP_BROWSER =
  typeof navigator === 'undefined'
    ? { isInApp: false, name: '' }
    : detectInAppBrowser(navigator.userAgent);
const MIN_PROMPT = 8;
const MAX_PROMPT = 1200;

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

/** "8" / "5 or 9" / "5, 8 or 10" — used in the duration messages people read. */
function listDurations(values) {
  const parts = (values || []).map(String);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

export default function Generator({ variant = 'hero', onCreated }) {
  const { user, catalog } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const filesInputRef = useRef(null);
  const dropzoneRef = useRef(null);
  const promptRef = useRef(null);
  const modelGroupRef = useRef(null);
  const restoredDraft = useRef(false);

  const models = catalog?.models ?? [];
  const durations = catalog?.durations ?? [5, 8, 9, 10];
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
  const pollTimer = useRef(null);
  const pollCount = useRef(0);

  const selectedModel = models.find((model) => model.id === modelId) || models[0] || null;
  /*
   * Durations belong to the selected card: Veo 3 Fast renders 8 s, Luma Ray 2
   * renders 5 s or 9 s, and Kling, Runway and Seedance render 5 s or 10 s. Only
   * that card's own options are offered, and a length carried over from another
   * card is never trimmed behind the customer's back — the selector shows the
   * length that will actually be ordered and explains why it moved.
   */
  const modelDurations = selectedModel?.durations?.length ? selectedModel.durations : durations;
  const activeDuration = modelDurations.includes(duration) ? duration : modelDurations[0];
  const durationNotice =
    selectedModel && activeDuration !== duration
      ? `${selectedModel.name} renders ${listDurations(modelDurations)} second clips, so this job is ${activeDuration} seconds. Pick a duration to change it.`
      : '';
  const promptLength = prompt.trim().length;
  const promptTooShort = promptLength > 0 && promptLength < MIN_PROMPT;

  useEffect(() => {
    if (!modelId && models.length > 0) {
      setModelId(models[0].id);
      setDuration(models[0].durations?.[0] ?? durations[0]);
    }
  }, [models, modelId, durations]);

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

  /* Polling stops on its own once the job is finished, failed or unattended. */
  useEffect(
    () => () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    },
    [],
  );

  function selectModel(model) {
    setModelId(model.id);
    setErrors((current) => ({ ...current, model: undefined, duration: undefined }));
  }

  /** Handle a picked or dropped file. Never throws: every failure becomes an
   *  actionable message in the field error slot. */
  async function acceptFile(file) {
    setError('');
    if (!file) {
      setErrors((current) => ({
        ...current,
        image:
          'No image was selected. Tap the upload area and pick a JPG, PNG or WebP from your gallery or files.',
      }));
      return;
    }

    setReading(true);
    try {
      // Validation lives in the shared module so it stays unit-tested and always
      // reports a message the user can act on.
      const { format, label } = await inspectUploadFile(file);
      const prepared = await prepareImage(file, format);
      setImage(prepared);
      setErrors((current) => ({ ...current, image: undefined }));
      setResult(null);
      notify(`${label} image ready · ${prepared.width}×${prepared.height}`, 'success');
    } catch (uploadError) {
      setImage(null);
      setErrors((current) => ({ ...current, image: describeUploadError(uploadError) }));
    } finally {
      setReading(false);
    }
  }

  function onFileChange(event) {
    const input = event.target;
    const file = input.files && input.files.length > 0 ? input.files[0] : null;
    // Reset both pickers so choosing the same file again still fires a change.
    input.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
    acceptFile(file);
  }

  /** Copy the page address so it can be reopened in a real browser. */
  async function copyPageLink() {
    const link = typeof window === 'undefined' ? '' : window.location.href;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(link);
      notify('Link copied — paste it into Chrome to upload', 'success');
    } catch {
      try {
        window.prompt('Copy this link and open it in Chrome:', link);
      } catch {
        notify(link, 'info');
      }
    }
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
    if (filesInputRef.current) filesInputRef.current.value = '';
  }

  function reset() {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollCount.current = 0;
    setImage(null);
    setPrompt('');
    setResult(null);
    setError('');
    setErrors({});
    setDuration(modelDurations[0]);
    setAspect('16:9');
  }

  function validate() {
    const next = {};
    if (!image) next.image = 'Add a JPG, PNG or WebP image before generating.';
    if (!prompt.trim()) next.prompt = 'Describe the motion you want in your video.';
    else if (prompt.trim().length < MIN_PROMPT)
      next.prompt = `Add a little more detail — at least ${MIN_PROMPT} characters.`;
    if (!selectedModel) next.model = 'Choose an AI model to continue.';
    if (!modelDurations.includes(duration)) {
      next.duration = `${selectedModel?.name ?? 'This model'} renders ${listDurations(modelDurations)} second clips. Choose a duration.`;
    }
    return next;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    const nextErrors = validate();
    setErrors(nextErrors);

    if (nextErrors.image || nextErrors.prompt || nextErrors.model || nextErrors.duration) {
      setError('Check the highlighted fields before generating.');
      if (nextErrors.image) dropzoneRef.current?.focus();
      else if (nextErrors.prompt) promptRef.current?.focus();
      else modelGroupRef.current?.focus();
      return;
    }

    if (!user) {
      try {
        sessionStorage.setItem(
          DRAFT_KEY,
          JSON.stringify({ prompt, modelId, duration: activeDuration, aspect, image }),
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
        durationSeconds: activeDuration,
        aspectRatio: aspect,
        imageDataUrl: image.dataUrl,
        imageName: image.name,
      });
      setResult(data);
      pollCount.current = 0;
      schedulePoll(data.generation);
      notify(
        data.generation?.status === 'queued'
          ? `Job submitted to ${data.generation?.providerName || 'the provider'}`
          : 'Job saved to your dashboard',
        'success',
      );
      if (typeof onCreated === 'function') onCreated(data.generation);
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setBusy(false);
    }
  }

  const estimateKobo = selectedModel ? selectedModel.nairaPerSecond * activeDuration * 100 : 0;
  const job = result?.generation || null;
  const jobIsActive = job?.status === 'queued' || job?.status === 'processing';
  const jobIsComplete = job?.status === 'completed' && Boolean(job?.videoUrl);
  const providerLabel =
    job?.providerName || result?.integration?.name || videoIntegration?.name || 'your video provider';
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
            <label htmlFor="source-image-files">1. Source image</label>
            <span className="field-hint">JPG, PNG or WebP · up to 12 MB</span>
          </div>

          {image ? (
            <div className="upload-preview">
              <div className="upload-thumb">
                <img src={image.dataUrl} alt={`Preview of ${image.name}`} />
                <span className="upload-format">{image.format}</span>
              </div>
              <div className="upload-preview-meta">
                <span className="upload-filename-label">File name</span>
                <strong className="upload-filename" title={image.name}>{image.name}</strong>
                <span>
                  {image.width} × {image.height} px · {formatBytes(image.size)} · ready to upload
                </span>
                <span className="upload-ok">
                  <CheckIcon width={12} height={12} /> Image attached
                </span>
              </div>
              <div className="upload-preview-actions">
                {/* A <label> activates the file input natively — no scripted
                    .click(), which some Android browsers refuse. Replace uses the
                    same My Files picker as the primary button, since that is the
                    path proven to work on Android. */}
                <label className="btn btn-ghost btn-sm" htmlFor="source-image-files">
                  <UploadIcon width={14} height={14} /> Replace
                </label>
                <button type="button" className="btn btn-ghost btn-sm btn-danger-ghost" onClick={removeImage}>
                  Remove
                </button>
              </div>
            </div>
          ) : (
            /* The dropzone is a <label> bound to the file input: tapping it is a
               native user gesture, so Android opens the gallery / file manager
               and never asks for camera or microphone permission. */
            <label
              ref={dropzoneRef}
              className={`dropzone ${dragging ? 'is-dragging' : ''} ${reading ? 'is-reading' : ''}`}
              htmlFor="source-image-files"
              tabIndex={0}
              aria-label="Upload an image from your files"
              aria-describedby={errors.image ? 'source-image-error' : undefined}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  try {
                    filesInputRef.current?.click();
                  } catch (keyboardError) {
                    setErrors((current) => ({
                      ...current,
                      image: describeUploadError(keyboardError),
                    }));
                  }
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
                <strong>{reading ? 'Reading your image…' : 'Upload Image'}</strong>
                {!reading && ' — tap to browse your files'}
              </p>
              <span className="field-hint">A clear photo of a person, product or scene works best</span>
              <span className="dropzone-formats">
                <em>JPG</em>
                <em>PNG</em>
                <em>WEBP</em>
              </span>
            </label>
          )}

          {/* Standard file input. `accept="image/*"` lets Android offer both the
              gallery and the file manager, and there is deliberately no `capture`
              attribute, so no camera or microphone permission is ever requested. */}
          <input
            ref={fileInputRef}
            id="source-image"
            name="source-image"
            type="file"
            accept={ACCEPT_ATTRIBUTE}
            className="file-input-hidden"
            onChange={onFileChange}
          />

          {/* Second native picker with NO `accept` attribute. Chrome on Android
              opens the system photo picker for accept="image/*", and when that
              picker is unavailable (some ROMs, managed devices, host apps) it
              fails with a media-permission error. Without `accept`, Android
              opens the document picker (My Files) instead. The selected file is
              still validated for JPG/PNG/WebP below, so nothing loosens. */}
          <input
            ref={filesInputRef}
            id="source-image-files"
            name="source-image-files"
            type="file"
            className="file-input-hidden"
            onChange={onFileChange}
          />

          <div className="upload-alt">
            <label className="btn btn-ghost btn-sm" htmlFor="source-image">
              <GalleryIcon width={14} height={14} /> Choose from Gallery
            </label>
            <span className="field-hint">
              Upload Image opens My Files. Prefer your photos app? Use Choose from Gallery.
            </span>
          </div>

          {IN_APP_BROWSER.isInApp && (
            <div className="notice notice-warning upload-notice" role="status">
              <p>
                This page is open inside {IN_APP_BROWSER.name}, which blocks Android file
                pickers. Copy the link and open it in Chrome to upload your image.
              </p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={copyPageLink}>
                Copy link
              </button>
            </div>
          )}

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
                  )} per second, ${listDurations(model.durations || [model.maxDuration])} second clips`}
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
                    <span className="model-limit">
                      {(model.durations || [model.maxDuration]).join(' / ')}s
                    </span>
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
              {modelDurations.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={activeDuration === option}
                  className={`duration-option ${activeDuration === option ? 'is-active' : ''}`}
                  title={`${option} second video with ${selectedModel?.name ?? 'this model'}`}
                  onClick={() => {
                    setDuration(option);
                    setErrors((current) => ({ ...current, duration: undefined }));
                  }}
                >
                  <strong>{option} seconds</strong>
                  <em>{option <= 5 ? 'Quick draft' : 'Full scene'}</em>
                </button>
              ))}
            </div>
            {durationNotice && (
              <p className="field-hint" role="status">
                {durationNotice}
              </p>
            )}
            {errors.duration && (
              <p className="field-error" role="alert">
                <AlertIcon width={14} height={14} /> {errors.duration}
              </p>
            )}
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
              <span className="spinner" />{' '}
              {videoIntegration?.connected ? 'Submitting to provider…' : 'Saving job…'}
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
              {aspect} · {activeDuration}s
            </span>
          </div>
          <div className="preview-stage" style={{ aspectRatio: previewAspect }}>
            {job?.videoUrl ? (
              <video
                className="preview-video"
                src={job.videoUrl}
                poster={image?.dataUrl}
                controls
                playsInline
                preload="metadata"
              />
            ) : previewImage ? (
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
            {jobIsComplete ? (
              <div className="notice notice-success">
                <CheckIcon width={18} height={18} />
                <div>
                  <strong>Your clip is ready</strong>
                  <p>{job.message}</p>
                </div>
              </div>
            ) : job?.status === 'failed' ? (
              <div className="alert alert-danger">
                <AlertIcon width={18} height={18} />
                <span>{job.failure || job.message || 'The render failed.'}</span>
              </div>
            ) : jobIsActive ? (
              <div className="notice notice-info">
                <ClockIcon width={18} height={18} />
                <div>
                  <strong>Rendering with {providerLabel}</strong>
                  <p>{job.message}</p>
                  {typeof job.progress === 'number' && (
                    <span className="field-hint">{Math.round(job.progress * 100)}% rendered</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="notice notice-warning">
                <InfoIcon width={18} height={18} />
                <div>
                  <strong>No video was generated</strong>
                  <p>
                    {job?.message ||
                      'Your job is saved as “awaiting provider”. No video was generated and nothing was charged.'}
                  </p>
                </div>
              </div>
            )}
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
              <strong>{activeDuration} seconds</strong>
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
