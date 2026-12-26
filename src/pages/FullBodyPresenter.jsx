import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertIcon,
  ArrowRightIcon,
  DownloadIcon,
  FilmIcon,
  GalleryIcon,
  ImageIcon,
  InfoIcon,
  SparklesIcon,
  UploadIcon,
  UserIcon,
} from '../components/Icons.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { api } from '../lib/api.js';
import { formatDateTime, formatNaira } from '../lib/format.js';
import {
  ACCEPT_ATTRIBUTE,
  describeUploadError,
  formatBytes,
  inspectUploadFile,
  prepareImage,
} from '../lib/imageUpload.js';
import usePageTitle from '../lib/usePageTitle.js';

const FALLBACK_LIMITS = {
  maxSeconds: 600,
  scriptMinChars: 10,
  scriptMaxChars: 5000,
  motionPromptMinChars: 5,
  motionPromptMaxChars: 1200,
};

const MOVEMENT_SUGGESTIONS = [
  {
    label: 'Stand, walk, turn and sit',
    text: 'Stand up, walk towards the camera, turn around, wave both hands and sit down.',
  },
  {
    label: 'Walk towards camera',
    text: 'Stand up confidently and walk towards the camera while speaking.',
  },
  {
    label: 'Wave both hands',
    text: 'Stand up, wave both hands naturally and smile while speaking.',
  },
  {
    label: 'Turn around',
    text: 'Stand up, turn around slowly and then face the camera again.',
  },
  {
    label: 'Smile and gesture',
    text: 'Smile warmly and use natural hand gestures while speaking.',
  },
];

function presenterStatusLabel(status) {
  switch (status) {
    case 'awaiting_provider':
      return 'Awaiting provider';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'released':
      return 'Released';
    case 'processing':
      return 'Rendering';
    case 'queued':
      return 'Queued';
    default:
      return status || 'Saved';
  }
}

function presenterStatusTone(status) {
  if (status === 'completed') return 'badge-success';
  if (status === 'failed' || status === 'released') return 'badge-danger';
  if (status === 'awaiting_provider') return 'badge-warning';
  return 'badge-info';
}

function estimateSecondsFor(script) {
  const words = String(script || '').trim().split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1, Math.round((words / 165) * 60));
}

/** One upload slot: My Files (primary) with a Gallery alternative. */
function ImageSlot({ value, uploading, error, onPick, onRemove }) {
  const filesRef = useRef(null);
  const galleryRef = useRef(null);
  const filesId = 'fbp-character-files';
  const galleryId = 'fbp-character-gallery';

  function onInputChange(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onPick(file);
  }

  return (
    <div className="field ad-slot">
      <div className="field-label-row">
        <span className="label-text">Character or person image</span>
        <span className="field-hint">JPG, PNG or WebP · up to 12 MB</span>
      </div>

      {value ? (
        <div className="upload-preview">
          <div className="upload-thumb">
            <img src={value.dataUrl} alt="Character preview" />
            <span className="upload-format">{value.format}</span>
          </div>
          <div className="upload-preview-meta">
            <span className="upload-filename-label">File name</span>
            <strong className="upload-filename" title={value.name}>
              {value.name}
            </strong>
            <span className="field-hint">
              {value.width}×{value.height} · {formatBytes(value.size)}
            </span>
            <div className="upload-preview-actions">
              <label className="btn btn-ghost btn-sm" htmlFor={filesId}>
                Replace
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-danger-ghost"
                onClick={onRemove}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="ad-drop">
          <span className="dropzone-icon">
            {uploading ? <span className="spinner" /> : <ImageIcon width={22} height={22} />}
          </span>
          <label className="btn btn-secondary ad-upload-btn" htmlFor={filesId}>
            <UploadIcon width={18} height={18} />
            {uploading ? 'Reading image…' : 'Upload Image'}
          </label>
          <p className="field-hint">Choose one clear full-body or upper-body photo of the presenter.</p>
          <p className="upload-alt">
            <label className="link-inline link-button" htmlFor={galleryId}>
              <GalleryIcon width={14} height={14} /> or choose from Gallery
            </label>
          </p>
        </div>
      )}

      {/* Primary: no accept -> Android opens My Files/DocumentsUI directly. */}
      <input
        ref={filesRef}
        id={filesId}
        name={filesId}
        type="file"
        className="file-input-hidden"
        onChange={onInputChange}
      />
      {/* Alternative: gallery picker. Never requests camera or microphone. */}
      <input
        ref={galleryRef}
        id={galleryId}
        name={galleryId}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className="file-input-hidden"
        onChange={onInputChange}
      />

      {error && (
        <p className="field-error" role="alert">
          <AlertIcon width={14} height={14} /> {error}
        </p>
      )}
    </div>
  );
}

export default function FullBodyPresenter() {
  usePageTitle('Full-Body Presenter');
  const { notify } = useToast();

  const [catalog, setCatalog] = useState(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [jobs, setJobs] = useState([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [jobsError, setJobsError] = useState('');

  const [character, setCharacter] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [script, setScript] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [language, setLanguage] = useState('en');
  const [speakingStyle, setSpeakingStyle] = useState('natural');
  const [motionPrompt, setMotionPrompt] = useState('');
  const [expressiveness, setExpressiveness] = useState('default');
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [currentJob, setCurrentJob] = useState(null);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError('');
    try {
      const data = await api.fullBodyPresenterCatalog();
      setCatalog(data);
      const voices = data.voices || [];
      const languages = data.languages || [];
      const styles = data.speakingStyles || [];
      const movements = data.motionExpressiveness || [];
      setVoiceId((current) => current || voices[0]?.id || '');
      setLanguage((current) =>
        languages.some((entry) => entry.code === current)
          ? current
          : languages.find((entry) => entry.code === 'en')?.code || languages[0]?.code || 'en',
      );
      setSpeakingStyle((current) =>
        styles.some((entry) => entry.id === current) ? current : styles[0]?.id || 'natural',
      );
      setExpressiveness((current) =>
        movements.some((entry) => entry.id === current) ? current : movements[0]?.id || 'default',
      );
    } catch (error) {
      setCatalogError(error.message || 'Could not load Full-Body Presenter settings.');
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    setJobsError('');
    try {
      const data = await api.fullBodyPresenterJobs();
      setJobs(data.jobs || []);
    } catch (error) {
      setJobsError(error.message || 'Could not load Full-Body Presenter history.');
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  useEffect(() => {
    loadCatalog();
    loadJobs();
  }, [loadCatalog, loadJobs]);

  async function onPick(file) {
    setErrors((current) => ({ ...current, character: undefined }));
    setUploading(true);
    try {
      const info = await inspectUploadFile(file);
      const prepared = await prepareImage(file, info.format);
      setCharacter(prepared);
      setCurrentJob(null);
    } catch (error) {
      setCharacter(null);
      setErrors((current) => ({
        ...current,
        character: error?.name === 'UploadError' ? error.message : describeUploadError(error),
      }));
    } finally {
      setUploading(false);
    }
  }

  function onRemove() {
    setCharacter(null);
    setErrors((current) => ({ ...current, character: undefined }));
  }

  const limits = catalog?.limits || FALLBACK_LIMITS;
  const provider = catalog?.provider || null;
  const providerReady = Boolean(provider?.ready);
  const voices = catalog?.voices || [];
  const languages = catalog?.languages || [];
  const styles = catalog?.speakingStyles || [];
  const movementOptions = catalog?.motionExpressiveness || [];
  const pricing = catalog?.pricing || null;

  const estimatedSeconds = useMemo(() => estimateSecondsFor(script), [script]);
  const scriptCharacters = script.trim().length;
  const estimateCostKobo = useMemo(() => {
    if (!pricing?.ngnPerMinuteKobo || !estimatedSeconds) return 0;
    const renderKobo = Math.round((estimatedSeconds / 60) * pricing.ngnPerMinuteKobo);
    const voiceKobo = Math.round((scriptCharacters / 1000) * (pricing.ngnPer1000CharsKobo || 0));
    return renderKobo + voiceKobo;
  }, [pricing, estimatedSeconds, scriptCharacters]);

  const selectedVoice = voices.find((entry) => entry.id === voiceId) || null;
  const selectedLanguage = languages.find((entry) => entry.code === language) || null;
  const selectedStyle = styles.find((entry) => entry.id === speakingStyle) || null;
  const selectedExpressiveness =
    movementOptions.find((entry) => entry.id === expressiveness) || null;

  function validate() {
    const next = {};
    if (!character) next.character = 'Upload one character or person image.';
    const scriptText = script.trim();
    if (scriptText.length < limits.scriptMinChars) {
      next.script = `Write at least ${limits.scriptMinChars} characters for the presenter to say.`;
    } else if (scriptText.length > limits.scriptMaxChars) {
      next.script = `Keep the script under ${limits.scriptMaxChars} characters.`;
    } else if (estimatedSeconds > limits.maxSeconds) {
      next.script = `That script would produce about ${estimatedSeconds} seconds of speech, exceeding the ${limits.maxSeconds}-second limit. Shorten it — it will not be truncated.`;
    }
    const motionText = motionPrompt.trim();
    if (motionText.length < limits.motionPromptMinChars) {
      next.motionPrompt = 'Describe the movement you want, such as standing, walking or moving hands.';
    } else if (motionText.length > limits.motionPromptMaxChars) {
      next.motionPrompt = `Keep the movement prompt under ${limits.motionPromptMaxChars} characters.`;
    }
    if (!voiceId) next.voice = 'Choose a voice.';
    if (!language) next.language = 'Choose a language.';
    if (!speakingStyle) next.speakingStyle = 'Choose a speaking style.';
    if (!expressiveness) next.expressiveness = 'Choose a movement expressiveness level.';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitError('');
    if (submitting) return;
    if (!character) {
      setErrors((current) => ({ ...current, character: 'Upload one character or person image.' }));
      return;
    }
    if (!validate()) return;
    if (!providerReady) {
      setSubmitError(
        provider?.message ||
          'Provider not connected: HeyGen Avatar 6 Turbo generation is disabled until its server-side integration is connected. No video was generated and no wallet funds were reserved.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const upload = await api.uploadFile({
        kind: 'source_image',
        dataUrl: character.dataUrl,
        filename: character.name,
      });
      const data = await api.createFullBodyPresenterJob({
        characterFileId: upload.file.id,
        script: script.trim(),
        voiceId,
        language,
        speakingStyle,
        motionPrompt: motionPrompt.trim(),
        motionExpressiveness: expressiveness,
      });
      const saved = data.job || null;
      setCurrentJob(saved);
      notify(
        saved?.status === 'awaiting_provider'
          ? 'Request saved. It will render once the provider is connected.'
          : 'Full-Body Presenter request submitted.',
        'info',
      );
      await loadJobs();
    } catch (error) {
      setSubmitError(error.message || 'Could not submit the Full-Body Presenter request.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="section ad-page">
      <div className="container">
        <div className="page-head">
          <span className="eyebrow">HeyGen Avatar 6 Turbo · 1080p</span>
          <h1>
            Full-Body <span className="gradient-text">Presenter</span>
          </h1>
          <p>
            Upload one presenter image, write the script, describe how the character should move,
            preview the request and see its estimated cost before generating.
          </p>
        </div>

        <div
          className={`notice ${providerReady ? 'notice-success' : 'ad-provider-notice'}`}
          role="status"
        >
          <InfoIcon width={18} height={18} />
          <div>
            <strong>
              {loadingCatalog
                ? 'Checking provider status…'
                : providerReady
                  ? 'Provider connected'
                  : 'Provider not connected'}
            </strong>
            <p>
              {catalogError ||
                provider?.message ||
                'HeyGen Avatar 6 Turbo is being prepared. No real HeyGen request will be sent in Phase 1.'}
            </p>
            {provider?.missingEnv?.length > 0 && (
              <p className="ad-env-list">
                {provider.missingEnv.map((name) => (
                  <code key={name}>{name}</code>
                ))}
              </p>
            )}
          </div>
        </div>

        <form className="fbp-form" onSubmit={handleSubmit} noValidate>
          <div className="ad-layout">
            <div className="ad-form">
              <div className="card fbp-card">
                <div className="gen-head">
                  <div>
                    <span className="eyebrow">Step 1</span>
                    <h2>Presenter image</h2>
                  </div>
                  <span className="badge badge-soft">One image</span>
                </div>

                <ImageSlot
                  value={character}
                  uploading={uploading}
                  error={errors.character}
                  onPick={onPick}
                  onRemove={onRemove}
                />
              </div>

              <div className="card fbp-card">
                <div className="gen-head">
                  <div>
                    <span className="eyebrow">Step 2</span>
                    <h2>Script and delivery</h2>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label-row">
                    <label htmlFor="fbp-script">What the presenter should say</label>
                    <span className="field-hint">
                      {script.trim().length}/{limits.scriptMaxChars}
                    </span>
                  </div>
                  <textarea
                    id="fbp-script"
                    name="fbp-script"
                    className="input textarea"
                    value={script}
                    maxLength={limits.scriptMaxChars}
                    placeholder="Write the exact words the presenter speaks, e.g. “Hello, welcome to our store. Today I want to show you how easy it is to get started.”"
                    onChange={(event) => {
                      setScript(event.target.value);
                      if (errors.script) setErrors((current) => ({ ...current, script: undefined }));
                    }}
                  />
                  {errors.script ? (
                    <p className="field-error" role="alert">
                      <AlertIcon width={14} height={14} /> {errors.script}
                    </p>
                  ) : (
                    <p className="field-hint">
                      Estimated speech length:{' '}
                      <strong>{estimatedSeconds ? `${estimatedSeconds} seconds` : '—'}</strong> · maximum{' '}
                      {limits.maxSeconds} seconds. Scripts are never silently truncated.
                    </p>
                  )}
                </div>

                <div className="field-row">
                  <div className="field">
                    <label htmlFor="fbp-voice">Voice</label>
                    <select
                      id="fbp-voice"
                      name="fbp-voice"
                      className="input"
                      value={voiceId}
                      onChange={(event) => {
                        setVoiceId(event.target.value);
                        if (errors.voice) setErrors((current) => ({ ...current, voice: undefined }));
                      }}
                    >
                      {voices.map((voice) => (
                        <option key={voice.id} value={voice.id}>
                          {voice.name} · {voice.accent}
                        </option>
                      ))}
                    </select>
                    {errors.voice && (
                      <p className="field-error" role="alert">
                        {errors.voice}
                      </p>
                    )}
                    {selectedVoice?.description && (
                      <p className="field-hint">{selectedVoice.description}</p>
                    )}
                  </div>

                  <div className="field">
                    <label htmlFor="fbp-language">Language</label>
                    <select
                      id="fbp-language"
                      name="fbp-language"
                      className="input"
                      value={language}
                      onChange={(event) => {
                        setLanguage(event.target.value);
                        if (errors.language) {
                          setErrors((current) => ({ ...current, language: undefined }));
                        }
                      }}
                    >
                      {languages.map((entry) => (
                        <option key={entry.code} value={entry.code}>
                          {entry.label}
                        </option>
                      ))}
                    </select>
                    {errors.language && (
                      <p className="field-error" role="alert">
                        {errors.language}
                      </p>
                    )}
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="fbp-style">Speaking style</label>
                  <select
                    id="fbp-style"
                    name="fbp-style"
                    className="input"
                    value={speakingStyle}
                    onChange={(event) => {
                      setSpeakingStyle(event.target.value);
                      if (errors.speakingStyle) {
                        setErrors((current) => ({ ...current, speakingStyle: undefined }));
                      }
                    }}
                  >
                    {styles.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  {selectedStyle?.description && <p className="field-hint">{selectedStyle.description}</p>}
                  {errors.speakingStyle && (
                    <p className="field-error" role="alert">
                      {errors.speakingStyle}
                    </p>
                  )}
                </div>
              </div>

              <div className="card fbp-card">
                <div className="gen-head">
                  <div>
                    <span className="eyebrow">Step 3</span>
                    <h2>Character Movement Instructions</h2>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label-row">
                    <label htmlFor="fbp-motion">Describe the movement</label>
                    <span className="field-hint" aria-live="polite">
                      {motionPrompt.length}/{limits.motionPromptMaxChars}
                    </span>
                  </div>
                  <textarea
                    id="fbp-motion"
                    name="fbp-motion"
                    rows={4}
                    className="input textarea"
                    value={motionPrompt}
                    maxLength={limits.motionPromptMaxChars}
                    placeholder="Example: Stand up, walk towards the camera, turn around, wave both hands and sit down."
                    onChange={(event) => {
                      setMotionPrompt(event.target.value);
                      if (errors.motionPrompt) {
                        setErrors((current) => ({ ...current, motionPrompt: undefined }));
                      }
                    }}
                  />
                  {errors.motionPrompt ? (
                    <p className="field-error" role="alert">
                      <AlertIcon width={14} height={14} /> {errors.motionPrompt}
                    </p>
                  ) : (
                    <p className="field-hint">
                      No movement-reference video is needed. Describe standing, walking, turning,
                      hand gestures and facial expressions in words.
                    </p>
                  )}
                  <p className="field-hint" style={{ marginTop: 10 }}>
                    Example movement suggestions — tap one to fill the box:
                  </p>
                  <div
                    className="chip-row"
                    role="group"
                    aria-label="Example movement suggestions"
                    style={{ marginTop: 8 }}
                  >
                    {MOVEMENT_SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion.label}
                        type="button"
                        className={`chip ${motionPrompt === suggestion.text ? 'is-active' : ''}`}
                        onClick={() => {
                          setMotionPrompt(suggestion.text);
                          if (errors.motionPrompt) {
                            setErrors((current) => ({ ...current, motionPrompt: undefined }));
                          }
                        }}
                      >
                        {suggestion.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="field">
                  <span className="label-text" id="fbp-expressiveness-label">
                    Movement expressiveness
                  </span>
                  <div
                    className="mode-row"
                    role="radiogroup"
                    aria-labelledby="fbp-expressiveness-label"
                  >
                    {movementOptions.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={expressiveness === option.id}
                        className={`mode-card ${expressiveness === option.id ? 'is-active' : ''}`}
                        onClick={() => setExpressiveness(option.id)}
                      >
                        <strong>{option.label}</strong>
                        <span>{option.description}</span>
                      </button>
                    ))}
                  </div>
                  {errors.expressiveness && (
                    <p className="field-error" role="alert">
                      {errors.expressiveness}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <aside className="ad-side">
              <div className="card ad-preview-card fbp-preview-card">
                <div className="gen-head">
                  <div>
                    <span className="eyebrow">Preview</span>
                    <h2>Request summary</h2>
                  </div>
                  <SparklesIcon width={18} height={18} />
                </div>

                {character ? (
                  <div className="fbp-preview-image">
                    <img src={character.dataUrl} alt="Selected presenter preview" />
                  </div>
                ) : (
                  <div className="ad-preview-empty">
                    <UserIcon width={28} height={28} />
                    <p>Your selected presenter image will appear here.</p>
                  </div>
                )}

                <dl className="ad-meta">
                  <div>
                    <dt>Model</dt>
                    <dd>{catalog?.model?.name || 'HeyGen Avatar 6 Turbo 1080p'}</dd>
                  </div>
                  <div>
                    <dt>Provider</dt>
                    <dd>{catalog?.model?.providerName || 'HeyGen'}</dd>
                  </div>
                  <div>
                    <dt>Resolution</dt>
                    <dd>{catalog?.model?.resolution || '1080p'}</dd>
                  </div>
                  <div>
                    <dt>Voice</dt>
                    <dd>{selectedVoice ? `${selectedVoice.name} · ${selectedVoice.accent}` : '—'}</dd>
                  </div>
                  <div>
                    <dt>Language</dt>
                    <dd>{selectedLanguage?.label || '—'}</dd>
                  </div>
                  <div>
                    <dt>Speaking style</dt>
                    <dd>{selectedStyle?.label || '—'}</dd>
                  </div>
                  <div>
                    <dt>Expressiveness</dt>
                    <dd>{selectedExpressiveness?.label || '—'}</dd>
                  </div>
                  <div>
                    <dt>Estimated length</dt>
                    <dd>{estimatedSeconds ? `${estimatedSeconds} seconds` : '—'}</dd>
                  </div>
                </dl>

                {motionPrompt.trim() && (
                  <div className="fbp-preview-block">
                    <span>Movement prompt</span>
                    <p>{motionPrompt.trim()}</p>
                  </div>
                )}
                {script.trim() && (
                  <div className="fbp-preview-block">
                    <span>Script preview</span>
                    <p>{script.trim()}</p>
                  </div>
                )}

                <div className="fbp-cost">
                  <div>
                    <span>Estimated cost (estimate only)</span>
                    <small>
                      {estimatedSeconds
                        ? `${estimatedSeconds}s render at ${formatNaira(
                            pricing?.ngnPerMinuteKobo || 0,
                          )}/min + voice for ${scriptCharacters} characters`
                        : 'Enter a script to estimate speech length'}
                    </small>
                  </div>
                  <strong>{estimatedSeconds ? formatNaira(estimateCostKobo) : '₦0.00'}</strong>
                </div>

                {pricing && (
                  <p className="ad-preview-note">
                    Estimate only: includes HeyGen Avatar 6 Turbo render
                    (${pricing.usdPerMinute?.toFixed(2)} per minute) and ElevenLabs voice
                    (${Number(pricing.speechUsdPer1000Chars || 0).toFixed(2)} per 1,000 characters) at ₦
                    {Number(pricing.ngnPerUsd || 0).toLocaleString('en-NG')}/$. The provider confirms
                    the final billed duration; the estimated amount is held and captured only after a
                    verified video is archived. Mock test jobs never touch your wallet.
                  </p>
                )}

                {catalog?.wallet && (
                  <p className="ad-preview-note">
                    Wallet balance: <strong>{formatNaira(catalog.wallet.balanceKobo)}</strong>
                  </p>
                )}

                {submitError && (
                  <div className="notice fbp-error" role="alert">
                    <AlertIcon width={18} height={18} />
                    <p>{submitError}</p>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary btn-lg btn-block"
                  disabled={submitting || uploading || loadingCatalog || !providerReady}
                >
                  <FilmIcon width={18} height={18} />
                  {submitting
                    ? 'Submitting…'
                    : providerReady
                      ? 'Generate Full-Body Video'
                      : 'Provider not connected'}
                </button>
                <p className="ad-preview-note">
                  No charge is captured until a real completed video is delivered and verified.
                </p>
              </div>
            </aside>
          </div>
        </form>

        {currentJob && (
          <div className="card fbp-job-result">
            <div className="gen-head">
              <div>
                <span className="eyebrow">Latest request</span>
                <h2>Generation status</h2>
              </div>
              <span className={`badge ${presenterStatusTone(currentJob.status)}`}>
                {presenterStatusLabel(currentJob.status)}
              </span>
            </div>
            <p className="muted">{currentJob.message || 'Request saved.'}</p>
            {currentJob.isMock && (
              <p className="field-hint">
                Test-only mock job. No paid API call was made and no wallet funds were reserved.
              </p>
            )}
          </div>
        )}

        <div className="card fbp-history">
          <div className="gen-head">
            <div>
              <span className="eyebrow">History</span>
              <h2>Your Full-Body Presenter jobs</h2>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={loadJobs}
              disabled={loadingJobs}
            >
              Refresh
            </button>
          </div>

          {loadingJobs ? (
            <p className="muted">Loading history…</p>
          ) : jobsError ? (
            <div className="notice fbp-error" role="alert">
              <AlertIcon width={18} height={18} />
              <p>{jobsError}</p>
            </div>
          ) : jobs.length === 0 ? (
            <div className="ad-preview-empty">
              <FilmIcon width={26} height={26} />
              <p>No Full-Body Presenter jobs yet.</p>
            </div>
          ) : (
            <ul className="ad-job-list fbp-job-list">
              {jobs.map((job) => (
                <li key={job.id}>
                  {job.characterUrl ? (
                    <img className="ad-job-thumb" src={job.characterUrl} alt="" />
                  ) : (
                    <span className="ad-job-thumb fbp-thumb-placeholder">
                      <UserIcon width={18} height={18} />
                    </span>
                  )}
                  <div className="ad-job-actions">
                    <strong>{job.script?.slice(0, 64) || 'Full-Body Presenter'}</strong>
                    <span>
                      {formatDateTime(job.createdAt)} · {job.durationSeconds || job.estimatedSeconds}s ·{' '}
                      {formatNaira(job.capturedAmountKobo || job.estimatedCostKobo || 0)}
                    </span>
                    <div className="fbp-job-actions">
                      <span className={`badge ${presenterStatusTone(job.status)}`}>
                        {presenterStatusLabel(job.status)}
                      </span>
                      {job.isMock && <span className="badge badge-soft">Mock · not charged</span>}
                      {job.status === 'completed' && job.videoUrl && (
                        <a
                          className="btn btn-secondary btn-sm"
                          href={job.videoUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <DownloadIcon width={15} height={15} /> Download video
                        </a>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="ad-preview-note fbp-footnote">
          Need a talking photo instead? Use the <Link to="/studio">AI Video Generator</Link>. The
          existing Advertising Maker and AI Drama Studio are separate and unchanged.
        </p>
      </div>
    </section>
  );
}
