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

function readFileAsImage(file, maxDimension = 1280) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('That image could not be read. Try a different file.'));
    };
    image.src = objectUrl;
  });
}

export default function Generator({ variant = 'hero', onCreated }) {
  const { user, catalog } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const restoredDraft = useRef(false);

  const models = catalog?.models ?? [];
  const durations = catalog?.durations ?? [4, 6, 8, 10, 12];
  const aspectRatios = catalog?.aspectRatios ?? ['16:9', '9:16', '1:1'];
  const videoIntegration = catalog?.integrations?.video;

  const [image, setImage] = useState(null);
  const [prompt, setPrompt] = useState('');
  const [modelId, setModelId] = useState('');
  const [duration, setDuration] = useState(6);
  const [aspect, setAspect] = useState('16:9');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const selectedModel = models.find((model) => model.id === modelId) || models[0] || null;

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
    if (duration > model.maxDuration) setDuration(model.maxDuration);
  }

  async function acceptFile(file) {
    setError('');
    if (!file) return;
    if (!/^image\/(png|jpeg|jpg|webp)$/.test(file.type)) {
      setError('Please choose a PNG, JPG or WebP image.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError('That image is over 12 MB. Please choose a smaller file.');
      return;
    }
    try {
      const dataUrl = await readFileAsImage(file);
      setImage({ dataUrl, name: file.name });
      setResult(null);
    } catch (uploadError) {
      setError(uploadError.message);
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

  function reset() {
    setImage(null);
    setPrompt('');
    setResult(null);
    setError('');
    setDuration(6);
    setAspect('16:9');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    if (!image) {
      setError('Upload a source image to continue.');
      return;
    }
    if (prompt.trim().length < 8) {
      setError('Describe the video you want in at least 8 characters.');
      return;
    }
    if (!selectedModel) {
      setError('Choose an AI model to continue.');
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
        prompt,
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
      <form className="generator-form" onSubmit={handleSubmit}>
        <div className="gen-head">
          <div>
            <span className="eyebrow">Image to video</span>
            <h2>Create your clip</h2>
          </div>
          <span className="gen-steps">4 steps</span>
        </div>

        <div className="field">
          <div className="field-label-row">
            <label htmlFor="source-image">1. Source image</label>
            <span className="field-hint">PNG, JPG or WebP · up to 12 MB</span>
          </div>

          {image ? (
            <div className="upload-preview">
              <img src={image.dataUrl} alt="Selected source" />
              <div className="upload-preview-meta">
                <strong>{image.name}</strong>
                <span>Optimised for upload</span>
              </div>
              <div className="upload-preview-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Replace
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setImage(null);
                    setResult(null);
                  }}
                >
                  Remove
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`dropzone ${dragging ? 'is-dragging' : ''}`}
              role="button"
              tabIndex={0}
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
                <UploadIcon width={22} height={22} />
              </span>
              <p>
                <strong>Drag an image here</strong> or click to browse
              </p>
              <span className="field-hint">A clear photo of a person, product or scene works best</span>
            </div>
          )}

          <input
            ref={fileInputRef}
            id="source-image"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={onFileChange}
          />
        </div>

        <div className="field">
          <div className="field-label-row">
            <label htmlFor="prompt">2. Describe the motion</label>
            <span className="field-hint">{prompt.length}/1200</span>
          </div>
          <textarea
            id="prompt"
            className="input textarea"
            rows={3}
            maxLength={1200}
            placeholder="Slow dolly-in on the subject as confetti falls, warm studio lighting, shallow depth of field…"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <div className="chip-row chip-row-wrap">
            {PROMPT_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                className="chip chip-soft"
                onClick={() => setPrompt(idea.text)}
              >
                {idea.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <div className="field-label-row">
            <span className="label-text">3. AI model</span>
            <span className="field-hint">
              {selectedModel
                ? `${formatNaira(selectedModel.nairaPerSecond * 100, { decimals: 0 })}/sec`
                : 'Loading models…'}
            </span>
          </div>
          <div className="model-grid" role="group" aria-label="AI model">
            {models.map((model) => {
              const selected = selectedModel?.id === model.id;
              return (
                <button
                  type="button"
                  key={model.id}
                  className={`model-card ${selected ? 'is-selected' : ''}`}
                  onClick={() => selectModel(model)}
                  aria-pressed={selected}
                >
                  <span className="model-card-top">
                    <strong>{model.name}</strong>
                    {selected && (
                      <span className="model-check">
                        <CheckIcon width={11} height={11} />
                      </span>
                    )}
                  </span>
                  <span className="model-vendor">{model.vendor}</span>
                  <span className="model-price">
                    {formatNaira(model.nairaPerSecond * 100, { decimals: 0 })}
                    <em>/sec</em>
                  </span>
                </button>
              );
            })}
            {models.length === 0 && (
              <p className="field-hint">Model catalogue is loading. Check your connection.</p>
            )}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <span className="label-text">4. Duration</span>
            <div className="chip-row" role="group" aria-label="Video duration">
              {durations.map((option) => {
                const disabled = selectedModel ? option > selectedModel.maxDuration : false;
                return (
                  <button
                    key={option}
                    type="button"
                    className={`chip ${duration === option ? 'is-active' : ''}`}
                    disabled={disabled}
                    aria-pressed={duration === option}
                    title={
                      disabled && selectedModel
                        ? `${selectedModel.name} supports up to ${selectedModel.maxDuration}s`
                        : undefined
                    }
                    onClick={() => setDuration(option)}
                  >
                    {option}s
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
