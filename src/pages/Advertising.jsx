import { useCallback, useEffect, useRef, useState } from 'react';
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
import StatusBadge from '../components/StatusBadge.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { api } from '../lib/api.js';
import { formatDateTime, formatNaira, formatNairaShort } from '../lib/format.js';
import {
  ACCEPT_ATTRIBUTE,
  describeUploadError,
  formatBytes,
  inspectUploadFile,
  prepareImage,
} from '../lib/imageUpload.js';
import usePageTitle from '../lib/usePageTitle.js';

const TITLE_MAX = 120;
const PROMPT_MIN = 8;
const PROMPT_MAX = 800;
const SCRIPT_MIN = 10;
const SCRIPT_MAX = 1500;
const POLL_MS = 8000;

const AD_MODE_PRODUCT = 'product_advertisement';
const AD_MODE_GENERAL = 'general_explanation';

const AI_APPEARANCE_MIN = 4;
const AI_APPEARANCE_MAX = 400;
const AI_DETAIL_MAX = 240;

function adStatusLabel(status) {
  if (status === 'awaiting_provider') return 'Awaiting provider';
  return null;
}

function adModeLabel(mode) {
  return mode === AD_MODE_GENERAL ? 'General Explanation' : 'Product Advertisement';
}

/** One upload slot: My Files (primary) with a Gallery alternative. */
function ImageSlot({ kind, label, hint, value, uploading, error, onPick, onRemove, uploadLabel }) {
  const filesRef = useRef(null);
  const galleryRef = useRef(null);
  const filesId = `ad-${kind}-files`;
  const galleryId = `ad-${kind}-gallery`;

  function onInputChange(event) {
    const file = event.target.files?.[0];
    /* Reset so picking the same file again still fires change. */
    event.target.value = '';
    if (file) onPick(file);
  }

  return (
    <div className="field ad-slot">
      <div className="field-label-row">
        <span className="label-text">{label}</span>
        <span className="field-hint">JPG, PNG or WebP · up to 12 MB</span>
      </div>

      {value ? (
        <div className="upload-preview">
          <div className="upload-thumb">
            <img src={value.dataUrl} alt={`${label} preview`} />
            <span className="upload-format">{value.format}</span>
          </div>
          <div className="upload-preview-meta">
            <span className="upload-filename-label">File name</span>
            <strong className="upload-filename" title={value.name}>
              {value.name}
            </strong>
            <span className="field-hint">
              {value.source === 'ai'
                ? `AI-generated${value.providerName ? ` with ${value.providerName}` : ''}`
                : `${value.width}×${value.height} · ${formatBytes(value.size)}`}
            </span>
            <div className="upload-preview-actions">
              {value.source !== 'ai' && (
                <label className="btn btn-ghost btn-sm" htmlFor={filesId}>
                  Replace
                </label>
              )}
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
            {uploading
              ? 'Reading image…'
              : uploadLabel || `Upload ${kind === 'avatar' ? 'Avatar' : 'Product'} Image`}
          </label>
          <p className="field-hint">{hint}</p>
          <p className="upload-alt">
            <label className="link-inline link-button" htmlFor={galleryId}>
              <GalleryIcon width={14} height={14} /> or choose from Gallery
            </label>
          </p>
        </div>
      )}

      {/* Primary: no `accept` -> Android opens My Files/DocumentsUI directly. */}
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

export default function Advertising() {
  usePageTitle('AI Advertising Maker');
  const { notify } = useToast();

  const [catalog, setCatalog] = useState(null);
  const [catalogError, setCatalogError] = useState('');
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  /* Step 1 — Create Your Presenter */
  const [step, setStep] = useState('presenter');
  const [presenterChoice, setPresenterChoice] = useState('');
  const [someoneMethod, setSomeoneMethod] = useState('');
  const [aiForm, setAiForm] = useState({
    appearance: '',
    clothing: '',
    background: '',
    presentationStyle: '',
  });
  const [aiError, setAiError] = useState('');
  const [generatingAvatar, setGeneratingAvatar] = useState(false);
  const [generatedAvatars, setGeneratedAvatars] = useState([]);
  const [usingAvatarId, setUsingAvatarId] = useState('');

  /* Step 2 — Advertisement details */
  const [adMode, setAdMode] = useState(AD_MODE_PRODUCT);
  const [avatar, setAvatar] = useState(null);
  const [product, setProduct] = useState(null);
  const [uploading, setUploading] = useState({ avatar: false, product: false });

  const [title, setTitle] = useState('');
  const [adPrompt, setAdPrompt] = useState('');
  const [script, setScript] = useState('');
  const [duration, setDuration] = useState(null);
  const [voiceId, setVoiceId] = useState('');

  const [voices, setVoices] = useState([]);
  const [voicesNote, setVoicesNote] = useState('');
  const [loadingVoices, setLoadingVoices] = useState(false);

  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [currentJob, setCurrentJob] = useState(null);

  const [jobs, setJobs] = useState([]);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [jobsError, setJobsError] = useState('');

  const provider = catalog?.provider || null;
  const providerReady = Boolean(provider?.ready);
  const avatarProvider = catalog?.avatarProvider || null;
  const avatarProviderReady = Boolean(avatarProvider?.configured);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    setCatalogError('');
    try {
      const data = await api.advertisingCatalog();
      setCatalog(data);
      setDuration((current) => current ?? data.durations?.[0] ?? null);
    } catch (error) {
      setCatalogError(error.message);
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadJobs = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setJobsLoading(true);
    setJobsError('');
    try {
      const data = await api.advertisingJobs();
      setJobs(data.jobs || []);
      return data;
    } catch (error) {
      if (!silent) setJobsError(error.message);
      return null;
    } finally {
      if (!silent) setJobsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCatalog();
    loadJobs();
  }, [loadCatalog, loadJobs]);

  /* Voices can only be listed once HeyGen is configured on the server. */
  useEffect(() => {
    let cancelled = false;
    if (!providerReady) {
      setVoices([]);
      setVoicesNote('Voice selection unlocks when HeyGen is connected.');
      return undefined;
    }
    setLoadingVoices(true);
    setVoicesNote('');
    api
      .advertisingVoices()
      .then((data) => {
        if (cancelled) return;
        const list = data.voices || [];
        setVoices(list);
        if (list.length === 0) setVoicesNote('HeyGen returned no voices for your account.');
      })
      .catch((error) => {
        if (cancelled) return;
        setVoicesNote(error.message || 'Could not load HeyGen voices.');
      })
      .finally(() => {
        if (!cancelled) setLoadingVoices(false);
      });
    return () => {
      cancelled = true;
    };
  }, [providerReady]);

  /* Poll while any advertisement is still with the provider. */
  const activeCount = jobs.filter((job) => job.status === 'queued' || job.status === 'processing').length;
  const currentActive = currentJob && (currentJob.status === 'queued' || currentJob.status === 'processing');

  useEffect(() => {
    if (activeCount === 0 && !currentActive) return undefined;
    const timer = setInterval(async () => {
      const data = await loadJobs({ silent: true });
      if (data && currentJob) {
        const fresh = (data.jobs || []).find((item) => item.id === currentJob.id);
        if (fresh) setCurrentJob(fresh);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [activeCount, currentActive, currentJob, loadJobs]);

  /* Presenter choice — switching type clears the previously selected presenter. */
  function choosePresenter(choice) {
    if (choice === presenterChoice) return;
    setPresenterChoice(choice);
    if (choice !== 'someone_else') setSomeoneMethod('');
    setAvatar(null);
    setUsingAvatarId('');
    setAiError('');
    setErrors((current) => ({ ...current, avatar: undefined }));
  }

  function chooseSomeoneMethod(method) {
    if (method === someoneMethod) return;
    setSomeoneMethod(method);
    setAvatar(null);
    setUsingAvatarId('');
    setAiError('');
    setErrors((current) => ({ ...current, avatar: undefined }));
  }

  async function onPick(kind, file) {
    const setter = kind === 'avatar' ? setAvatar : setProduct;
    setErrors((current) => ({ ...current, [kind]: undefined }));
    setUploading((current) => ({ ...current, [kind]: true }));
    try {
      const info = await inspectUploadFile(file);
      const prepared = await prepareImage(file, info.format);
      setter({ ...prepared, source: 'upload' });
      if (kind === 'avatar') setUsingAvatarId('');
    } catch (error) {
      setter(null);
      setErrors((current) => ({
        ...current,
        [kind]: error?.name === 'UploadError' ? error.message : describeUploadError(error),
      }));
    } finally {
      setUploading((current) => ({ ...current, [kind]: false }));
    }
  }

  function onRemove(kind) {
    const setter = kind === 'avatar' ? setAvatar : setProduct;
    setter(null);
    if (kind === 'avatar') setUsingAvatarId('');
    setErrors((current) => ({ ...current, [kind]: undefined }));
  }

  function setAiField(name, value) {
    setAiForm((current) => ({ ...current, [name]: value }));
    if (aiError) setAiError('');
  }

  /* Real AI avatar generation — only runs when the server reports a connected
     image-generation provider. No placeholder image is ever produced. */
  async function handleGenerateAvatar() {
    if (generatingAvatar) return;
    setAiError('');
    if (!avatarProviderReady) {
      setAiError(
        avatarProvider?.message ||
          'Provider not connected: AI avatar generation is unavailable until an image-generation provider is connected on the server.',
      );
      return;
    }
    if (aiForm.appearance.trim().length < AI_APPEARANCE_MIN) {
      setAiError('Describe the avatar you want (appearance) in at least 4 characters.');
      return;
    }
    setGeneratingAvatar(true);
    try {
      const data = await api.generateAdvertisingAvatar({
        appearance: aiForm.appearance.trim(),
        clothing: aiForm.clothing.trim(),
        background: aiForm.background.trim(),
        presentationStyle: aiForm.presentationStyle.trim(),
      });
      const item = data.avatar;
      setGeneratedAvatars((list) => [item, ...list.filter((entry) => entry.id !== item.id)].slice(0, 6));
      notify('AI avatar image generated. Preview it and choose Use this avatar.', 'success');
    } catch (error) {
      setAiError(error.message || 'The AI avatar could not be generated.');
    } finally {
      setGeneratingAvatar(false);
    }
  }

  function useGeneratedAvatar(item) {
    const mime = item.mimeType || '';
    const format = mime.includes('png') ? 'PNG' : mime.includes('webp') ? 'WEBP' : 'JPG';
    setAvatar({
      fileId: item.id,
      dataUrl: item.url,
      name: item.name,
      format,
      size: item.sizeBytes,
      source: 'ai',
      providerName: item.providerName,
    });
    setUsingAvatarId(item.id);
    setErrors((current) => ({ ...current, avatar: undefined }));
  }

  function changeAdMode(mode) {
    setAdMode(mode);
    if (mode === AD_MODE_GENERAL) {
      setProduct(null);
      setErrors((current) => ({ ...current, product: undefined }));
    }
  }

  function validate() {
    const next = {};
    if (!avatar) next.avatar = 'Choose a presenter first.';
    if (adMode === AD_MODE_PRODUCT && !product) {
      next.product = 'Upload a product image the avatar should present.';
    }
    const promptText = adPrompt.trim();
    if (promptText.length < PROMPT_MIN) {
      next.adPrompt = 'Describe the advertisement in at least 8 characters.';
    } else if (promptText.length > PROMPT_MAX) {
      next.adPrompt = 'Keep the advertisement description under 800 characters.';
    }
    const scriptText = script.trim();
    if (scriptText.length < SCRIPT_MIN) {
      next.script = 'Write what the avatar should say (at least 10 characters).';
    } else if (scriptText.length > SCRIPT_MAX) {
      next.script = 'Keep the avatar script under 1,500 characters.';
    }
    if (!duration) next.duration = 'Choose an available advertisement duration.';
    if (providerReady && !voiceId) next.voice = 'Choose a voice for the avatar.';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitError('');
    if (!avatar) {
      setErrors((current) => ({ ...current, avatar: 'Choose a presenter first.' }));
      setStep('presenter');
      return;
    }
    if (!validate() || submitting) return;

    setSubmitting(true);
    try {
      /* An AI-generated avatar is already stored privately on the server; an
         uploaded photo is stored now. The product image is only uploaded for
         Product Advertisement — General Explanation does not use one. */
      const requiresProduct = adMode === AD_MODE_PRODUCT;
      const [avatarFileId, productFileId] = await Promise.all([
        avatar.fileId
          ? Promise.resolve(avatar.fileId)
          : api
              .uploadFile({ kind: 'avatar_image', dataUrl: avatar.dataUrl, filename: avatar.name })
              .then((upload) => upload.file.id),
        requiresProduct
          ? api
              .uploadFile({ kind: 'product_image', dataUrl: product.dataUrl, filename: product.name })
              .then((upload) => upload.file.id)
          : Promise.resolve(undefined),
      ]);

      const data = await api.createAdvertisingJob({
        title: title.trim() || undefined,
        adPrompt: adPrompt.trim(),
        script: script.trim(),
        durationSeconds: duration,
        voiceId: voiceId || undefined,
        adMode,
        presenterMode: presenterChoice || undefined,
        avatarFileId,
        productFileId,
      });

      const saved = data.job || null;
      setCurrentJob(saved);
      if (saved?.status === 'queued' || saved?.status === 'processing') {
        notify('Advertisement submitted to HeyGen. Status will update automatically.', 'info');
      } else if (saved?.status === 'failed') {
        notify('The advertisement was saved but not generated.', 'info');
      } else {
        notify('Advertisement saved. It can render once the provider is connected.', 'info');
      }

      await loadJobs({ silent: true });
    } catch (error) {
      setSubmitError(error.message || 'Could not create the advertisement. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  const price = catalog?.price || provider?.price || null;
  const durations = catalog?.durations || [];
  const requiresProduct = adMode === AD_MODE_PRODUCT;
  const promptPlaceholder = requiresProduct
    ? 'Describe the advert: the setting, the mood, how the avatar presents the product, and who it is for.'
    : 'Describe the explanation: the tone, setting, who it is for and the message the avatar should deliver.';

  const presenterLabel =
    avatar?.source === 'ai'
      ? `AI-generated presenter${avatar.providerName ? ` · ${avatar.providerName}` : ''}`
      : presenterChoice === 'myself'
        ? 'Your own photo'
        : 'Uploaded avatar image';

  return (
    <section className="section ad-page">
      <div className="container">
        <div className="page-head">
          <span className="eyebrow">AI Advertising Maker</span>
          <h1>Talking-avatar adverts</h1>
          <p>
            Create your presenter, choose Product Advertisement or General Explanation, write the
            script and select a voice and duration. The avatar speaks your script on camera and is
            rendered through HeyGen with synchronized lip movement.
          </p>
        </div>

        {loadingCatalog ? (
          <div className="dash-loading">
            <span className="spinner spinner-lg" />
            <p>Loading the Advertising Maker…</p>
          </div>
        ) : catalogError ? (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{catalogError}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={loadCatalog}>
              Try again
            </button>
          </div>
        ) : (
          <>
            {provider && !provider.ready && (
              <div className="notice notice-warning ad-provider-notice" role="status">
                <InfoIcon width={18} height={18} />
                <div>
                  <strong>Provider not connected</strong>
                  <p>
                    {provider.message} No video will be generated until HeyGen is connected on the
                    server, and no wallet balance is charged.
                  </p>
                  {provider.missingEnv?.length > 0 && (
                    <p className="ad-env-list">
                      Required server settings:{' '}
                      {provider.missingEnv.map((name) => (
                        <code key={name}>{name}</code>
                      )).reduce((acc, node, index) => (index === 0 ? node : <>{acc} {node} </>), null)}
                    </p>
                  )}
                </div>
              </div>
            )}

            {provider && provider.ready && (
              <div className="notice notice-info ad-provider-notice" role="status">
                <InfoIcon width={18} height={18} />
                <div>
                  <strong>{provider.providerName} is connected</strong>
                  <p>
                    {provider.providerModel} · {catalog.aspectRatio} · {catalog.resolution}. A job is
                    marked queued or completed only after HeyGen really answers.
                  </p>
                </div>
              </div>
            )}

            {step === 'presenter' ? (
              <div className="presenter-screen">
                <div className="gen-head">
                  <div>
                    <span className="eyebrow">Avatar Creation · Step 1 of 2</span>
                    <h2>Create Your Presenter</h2>
                  </div>
                  <span className="gen-steps">Choose one</span>
                </div>

                <div className="presenter-cards" role="radiogroup" aria-label="Presenter type">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={presenterChoice === 'myself'}
                    className={`presenter-card ${presenterChoice === 'myself' ? 'is-active' : ''}`}
                    onClick={() => choosePresenter('myself')}
                  >
                    <span className="presenter-card-icon">
                      <UserIcon width={26} height={26} />
                    </span>
                    <strong className="presenter-card-title">MYSELF</strong>
                    <span className="presenter-card-desc">
                      Use your own image to become the presenter.
                    </span>
                    <span className="presenter-card-cta">
                      {presenterChoice === 'myself' ? 'Selected' : 'Use my photo'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={presenterChoice === 'someone_else'}
                    className={`presenter-card ${presenterChoice === 'someone_else' ? 'is-active' : ''}`}
                    onClick={() => choosePresenter('someone_else')}
                  >
                    <span className="presenter-card-icon">
                      <SparklesIcon width={26} height={26} />
                    </span>
                    <strong className="presenter-card-title">SOMEONE ELSE</strong>
                    <span className="presenter-card-desc">
                      Create a fictional AI presenter or use an image of someone who has given
                      permission.
                    </span>
                    <span className="presenter-card-cta">
                      {presenterChoice === 'someone_else' ? 'Selected' : 'Upload or generate'}
                    </span>
                  </button>
                </div>

                {presenterChoice === 'myself' && (
                  <div className="presenter-panel">
                    <ImageSlot
                      kind="avatar"
                      label="Your photo"
                      hint="A clear, front-facing photo of you — you will be the presenter in the advert."
                      uploadLabel="Upload Your Photo"
                      value={avatar}
                      uploading={uploading.avatar}
                      error={errors.avatar}
                      onPick={(file) => onPick('avatar', file)}
                      onRemove={() => onRemove('avatar')}
                    />
                  </div>
                )}

                {presenterChoice === 'someone_else' && (
                  <div className="presenter-panel">
                    <div className="presenter-methods" role="radiogroup" aria-label="Someone else options">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={someoneMethod === 'upload'}
                        className={`method-card ${someoneMethod === 'upload' ? 'is-active' : ''}`}
                        onClick={() => chooseSomeoneMethod('upload')}
                      >
                        <ImageIcon width={20} height={20} />
                        <strong>Upload an existing avatar image</strong>
                        <span>Use a photo of someone who has given you permission.</span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={someoneMethod === 'generate'}
                        className={`method-card ${someoneMethod === 'generate' ? 'is-active' : ''}`}
                        onClick={() => chooseSomeoneMethod('generate')}
                      >
                        <SparklesIcon width={20} height={20} />
                        <strong>Generate a new AI avatar</strong>
                        <span>Describe a fictional presenter and create their image.</span>
                      </button>
                    </div>

                    {someoneMethod === 'upload' && (
                      <ImageSlot
                        kind="avatar"
                        label="Avatar image"
                        hint="A clear, front-facing photo of the person who will present (with their permission)."
                        value={avatar}
                        uploading={uploading.avatar}
                        error={errors.avatar}
                        onPick={(file) => onPick('avatar', file)}
                        onRemove={() => onRemove('avatar')}
                      />
                    )}

                    {someoneMethod === 'generate' && (
                      <div className="ai-avatar-panel">
                        {avatarProviderReady ? (
                          <div className="notice notice-info" role="status">
                            <InfoIcon width={18} height={18} />
                            <div>
                              <strong>
                                {avatarProvider?.providerName || 'Image provider'} is connected
                              </strong>
                              <p>
                                {avatarProvider?.providerModel} generates a new fictional presenter
                                image from your description. Only a real provider response produces an
                                image.
                              </p>
                            </div>
                          </div>
                        ) : (
                          <div className="notice notice-warning" role="status">
                            <InfoIcon width={18} height={18} />
                            <div>
                              <strong>Provider not connected</strong>
                              <p>
                                {avatarProvider?.message ||
                                  'Provider not connected: AI avatar generation is unavailable until an image-generation provider is connected on the server. No image is generated until then.'}
                              </p>
                              {avatarProvider?.missingEnv?.length > 0 && (
                                <p className="ad-env-list">
                                  Required server settings:{' '}
                                  {avatarProvider.missingEnv.map((name, index) => (
                                    <span key={name}>
                                      {index > 0 ? ' ' : null}
                                      <code>{name}</code>
                                    </span>
                                  ))}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        <div className="field">
                          <div className="field-label-row">
                            <label htmlFor="ai-appearance">Appearance</label>
                            <span className="field-hint">
                              {aiForm.appearance.trim().length}/{AI_APPEARANCE_MAX}
                            </span>
                          </div>
                          <textarea
                            id="ai-appearance"
                            name="ai-appearance"
                            className="input textarea"
                            value={aiForm.appearance}
                            maxLength={AI_APPEARANCE_MAX}
                            placeholder="e.g. A confident woman in her early 30s with short natural hair and a warm smile"
                            onChange={(event) => setAiField('appearance', event.target.value)}
                          />
                        </div>

                        <div className="field-row">
                          <div className="field">
                            <div className="field-label-row">
                              <label htmlFor="ai-clothing">Clothing</label>
                              <span className="field-hint">
                                {aiForm.clothing.trim().length}/{AI_DETAIL_MAX}
                              </span>
                            </div>
                            <input
                              id="ai-clothing"
                              name="ai-clothing"
                              className="input"
                              type="text"
                              value={aiForm.clothing}
                              maxLength={AI_DETAIL_MAX}
                              placeholder="e.g. A tailored navy blazer over a white blouse"
                              onChange={(event) => setAiField('clothing', event.target.value)}
                            />
                          </div>
                          <div className="field">
                            <div className="field-label-row">
                              <label htmlFor="ai-background">Background</label>
                              <span className="field-hint">
                                {aiForm.background.trim().length}/{AI_DETAIL_MAX}
                              </span>
                            </div>
                            <input
                              id="ai-background"
                              name="ai-background"
                              className="input"
                              type="text"
                              value={aiForm.background}
                              maxLength={AI_DETAIL_MAX}
                              placeholder="e.g. A bright modern studio with soft purple lighting"
                              onChange={(event) => setAiField('background', event.target.value)}
                            />
                          </div>
                        </div>

                        <div className="field">
                          <div className="field-label-row">
                            <label htmlFor="ai-style">Presentation style</label>
                            <span className="field-hint">
                              {aiForm.presentationStyle.trim().length}/{AI_DETAIL_MAX}
                            </span>
                          </div>
                          <input
                            id="ai-style"
                            name="ai-style"
                            className="input"
                            type="text"
                            value={aiForm.presentationStyle}
                            maxLength={AI_DETAIL_MAX}
                            placeholder="e.g. Friendly and energetic, speaking directly to camera"
                            onChange={(event) => setAiField('presentationStyle', event.target.value)}
                          />
                        </div>

                        {aiError && (
                          <p className="field-error" role="alert">
                            <AlertIcon width={14} height={14} /> {aiError}
                          </p>
                        )}

                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={handleGenerateAvatar}
                          disabled={generatingAvatar || !avatarProviderReady}
                        >
                          {generatingAvatar ? (
                            <>
                              <span className="spinner" /> Generating image…
                            </>
                          ) : (
                            <>
                              <SparklesIcon width={18} height={18} />{' '}
                              {avatarProviderReady ? 'Generate AI Avatar' : 'Provider not connected'}
                            </>
                          )}
                        </button>

                        {generatedAvatars.length > 0 && (
                          <div className="ai-results">
                            <span className="label-text">Generated avatars — preview and select</span>
                            <div className="ai-results-grid">
                              {generatedAvatars.map((item) => (
                                <div
                                  key={item.id}
                                  className={`ai-result-card ${
                                    usingAvatarId === item.id ? 'is-selected' : ''
                                  }`}
                                >
                                  <img src={item.url} alt="AI-generated presenter preview" />
                                  <div className="ai-result-meta">
                                    <strong>{item.name}</strong>
                                    <span className="field-hint">
                                      {item.providerName} · {item.providerModel}
                                    </span>
                                    <button
                                      type="button"
                                      className={`btn btn-sm ${
                                        usingAvatarId === item.id ? 'btn-secondary' : 'btn-primary'
                                      }`}
                                      onClick={() => useGeneratedAvatar(item)}
                                    >
                                      {usingAvatarId === item.id ? 'Selected' : 'Use this avatar'}
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {avatar && (
                  <div className="presenter-continue">
                    <div className="presenter-chosen">
                      <img src={avatar.dataUrl} alt="Selected presenter preview" />
                      <div>
                        <strong>{avatar.name}</strong>
                        <span className="field-hint">{presenterLabel} · ready to use</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setStep('advert')}
                    >
                      Continue to advertisement <ArrowRightIcon width={18} height={18} />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="ad-layout">
                <form className="generator-form ad-form" onSubmit={handleSubmit} noValidate>
                  <div className="gen-head">
                    <div>
                      <span className="eyebrow">Create an advert · Step 2 of 2</span>
                      <h2>{requiresProduct ? 'Product, script and voice' : 'Explanation, script and voice'}</h2>
                    </div>
                    <span className="gen-steps">{adModeLabel(adMode)}</span>
                  </div>

                  {avatar && (
                    <div className="ad-presenter-summary">
                      <img src={avatar.dataUrl} alt="Selected presenter" />
                      <div>
                        <span className="eyebrow">Presenter</span>
                        <strong>{avatar.name}</strong>
                        <span className="field-hint">{presenterLabel}</span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setStep('presenter')}
                      >
                        Change presenter
                      </button>
                    </div>
                  )}

                  <div className="field">
                    <span className="label-text" id="ad-mode-label">
                      Advertisement type
                    </span>
                    <div className="mode-row" role="radiogroup" aria-labelledby="ad-mode-label">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={adMode === AD_MODE_PRODUCT}
                        className={`mode-card ${adMode === AD_MODE_PRODUCT ? 'is-active' : ''}`}
                        onClick={() => changeAdMode(AD_MODE_PRODUCT)}
                      >
                        <strong>Product Advertisement</strong>
                        <span>Present a product image with the avatar. A product image is required.</span>
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={adMode === AD_MODE_GENERAL}
                        className={`mode-card ${adMode === AD_MODE_GENERAL ? 'is-active' : ''}`}
                        onClick={() => changeAdMode(AD_MODE_GENERAL)}
                      >
                        <strong>General Explanation</strong>
                        <span>Explain any topic or message. No product image required.</span>
                      </button>
                    </div>
                  </div>

                  {requiresProduct && (
                    <ImageSlot
                      kind="product"
                      label="Product image"
                      hint="A clear photo of the product the avatar should show and talk about."
                      value={product}
                      uploading={uploading.product}
                      error={errors.product}
                      onPick={(file) => onPick('product', file)}
                      onRemove={() => onRemove('product')}
                    />
                  )}

                  <div className="field">
                    <div className="field-label-row">
                      <label htmlFor="ad-title">Advertisement name</label>
                      <span className="field-hint">Optional · {title.length}/{TITLE_MAX}</span>
                    </div>
                    <input
                      id="ad-title"
                      name="ad-title"
                      className="input"
                      type="text"
                      value={title}
                      maxLength={TITLE_MAX}
                      placeholder={requiresProduct ? 'e.g. New season skincare promo' : 'e.g. How our service works'}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                  </div>

                  <div className="field">
                    <div className="field-label-row">
                      <label htmlFor="ad-prompt">
                        {requiresProduct ? 'Describe the advertisement' : 'Describe the explanation'}
                      </label>
                      <span className="field-hint">
                        {adPrompt.trim().length}/{PROMPT_MAX}
                      </span>
                    </div>
                    <textarea
                      id="ad-prompt"
                      name="ad-prompt"
                      className="input textarea"
                      value={adPrompt}
                      maxLength={PROMPT_MAX}
                      placeholder={promptPlaceholder}
                      onChange={(event) => {
                        setAdPrompt(event.target.value);
                        if (errors.adPrompt) setErrors((current) => ({ ...current, adPrompt: undefined }));
                      }}
                    />
                    {errors.adPrompt && (
                      <p className="field-error" role="alert">
                        {errors.adPrompt}
                      </p>
                    )}
                  </div>

                  <div className="field">
                    <div className="field-label-row">
                      <label htmlFor="ad-script">What the avatar should say</label>
                      <span className="field-hint">
                        {script.trim().length}/{SCRIPT_MAX}
                      </span>
                    </div>
                    <textarea
                      id="ad-script"
                      name="ad-script"
                      className="input textarea"
                      value={script}
                      maxLength={SCRIPT_MAX}
                      placeholder="Write the exact words the avatar speaks, e.g. “Meet our new glow serum — lightweight, fast-absorbing, and made for Lagos weather. Order today.”"
                      onChange={(event) => {
                        setScript(event.target.value);
                        if (errors.script) setErrors((current) => ({ ...current, script: undefined }));
                      }}
                    />
                    {errors.script && (
                      <p className="field-error" role="alert">
                        {errors.script}
                      </p>
                    )}
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <span className="label-text" id="ad-duration-label">
                        Advertisement duration
                      </span>
                      <div
                        className="chip-row"
                        role="radiogroup"
                        aria-labelledby="ad-duration-label"
                      >
                        {durations.map((seconds) => (
                          <button
                            key={seconds}
                            type="button"
                            role="radio"
                            aria-checked={duration === seconds}
                            className={`chip ${duration === seconds ? 'is-active' : ''}`}
                            onClick={() => {
                              setDuration(seconds);
                              if (errors.duration) {
                                setErrors((current) => ({ ...current, duration: undefined }));
                              }
                            }}
                          >
                            {seconds} seconds
                          </button>
                        ))}
                      </div>
                      {errors.duration ? (
                        <p className="field-error" role="alert">
                          {errors.duration}
                        </p>
                      ) : (
                        <p className="field-hint">
                          Available lengths: 15, 30 or 60 seconds. {catalog?.aspectRatio} vertical ·{' '}
                          {catalog?.resolution}.
                        </p>
                      )}
                    </div>

                    <div className="field">
                      <div className="field-label-row">
                        <label htmlFor="ad-voice">Avatar voice</label>
                        {loadingVoices && <span className="field-hint">Loading voices…</span>}
                      </div>
                      <select
                        id="ad-voice"
                        name="ad-voice"
                        className="input"
                        value={voiceId}
                        disabled={!providerReady || loadingVoices}
                        onChange={(event) => {
                          setVoiceId(event.target.value);
                          if (errors.voice) setErrors((current) => ({ ...current, voice: undefined }));
                        }}
                      >
                        <option value="">
                          {providerReady ? 'Choose a voice…' : 'Available once HeyGen is connected'}
                        </option>
                        {voices.map((voice) => (
                          <option key={voice.voiceId} value={voice.voiceId}>
                            {voice.name}
                            {voice.language ? ` · ${voice.language}` : ''}
                            {voice.gender ? ` · ${voice.gender}` : ''}
                          </option>
                        ))}
                      </select>
                      {errors.voice ? (
                        <p className="field-error" role="alert">
                          {errors.voice}
                        </p>
                      ) : (
                        <p className="field-hint">
                          {providerReady
                            ? voicesNote || 'Voices come live from your HeyGen account.'
                            : voicesNote}
                        </p>
                      )}
                    </div>
                  </div>

                  {submitError && (
                    <div className="alert alert-danger" role="alert">
                      <AlertIcon width={18} height={18} />
                      <span>{submitError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    className="btn btn-primary btn-lg btn-block"
                    disabled={submitting || uploading.avatar || uploading.product}
                  >
                    {submitting ? (
                      <>
                        <span className="spinner" /> Submitting…
                      </>
                    ) : (
                      <>
                        <SparklesIcon width={18} height={18} /> Generate Advertisement
                      </>
                    )}
                  </button>

                  <p className="gen-footnote">
                    {price?.amountKobo !== null && price?.amountKobo !== undefined ? (
                      <>
                        Price: <strong>{formatNaira(price.amountKobo)}</strong> per advertisement.
                      </>
                    ) : (
                      <>
                        Price: <strong>not set yet</strong> — {price?.note || 'the Naira price is shown only after provider costs are established.'}
                      </>
                    )}{' '}
                    Rendering runs on {provider?.providerName || 'HeyGen'} ({provider?.providerModel || 'Avatar Video v2'}).
                  </p>
                </form>

                <div className="ad-side">
                  <div className="ad-preview-card">
                    <div className="gen-head">
                      <div>
                        <span className="eyebrow">Video preview</span>
                        <h2>Your advertisement</h2>
                      </div>
                      {currentJob && <StatusBadge status={currentJob.status} />}
                    </div>

                    {!currentJob ? (
                      <div className="ad-preview-empty">
                        <span className="dash-empty-icon">
                          <FilmIcon width={24} height={24} />
                        </span>
                        <p>
                          Fill in the form and generate an advertisement. When a real video file is
                          returned it plays here with a download button.
                        </p>
                      </div>
                    ) : (
                      <>
                        {currentJob.status === 'completed' && currentJob.videoUrl ? (
                          <div className="ad-video-wrap">
                            <video
                              key={currentJob.id}
                              className="ad-video"
                              controls
                              playsInline
                              preload="metadata"
                              poster={currentJob.thumbnailUrl || undefined}
                            >
                              <source src={currentJob.videoUrl} type="video/mp4" />
                            </video>
                          </div>
                        ) : (
                          <div
                            className={`notice ${
                              currentJob.failureCode === 'provider_not_connected'
                                ? 'notice-warning'
                                : currentJob.status === 'failed'
                                  ? 'notice-warning'
                                  : 'notice-muted'
                            } ad-preview-note`}
                            role="status"
                          >
                            <InfoIcon width={18} height={18} />
                            <div>
                              <strong>
                                {adStatusLabel(currentJob.status) ||
                                  (currentJob.status === 'failed'
                                    ? 'Advertisement failed'
                                    : currentJob.status === 'queued' || currentJob.status === 'processing'
                                      ? 'HeyGen is rendering'
                                      : 'No video file yet')}
                              </strong>
                              <p>
                                {currentJob.message ||
                                  (currentJob.status === 'awaiting_provider'
                                    ? 'No provider is connected, so no video file exists yet.'
                                    : 'The provider has not returned a video file yet.')}
                              </p>
                            </div>
                          </div>
                        )}

                        <dl className="ad-meta">
                          <div>
                            <dt>Avatars</dt>
                            <dd className="ad-thumbs">
                              {currentJob.avatarUrl && (
                                <img src={currentJob.avatarUrl} alt="Avatar source" />
                              )}
                              {currentJob.productUrl && (
                                <img src={currentJob.productUrl} alt="Product source" />
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt>Type</dt>
                            <dd>{adModeLabel(currentJob.adMode)}</dd>
                          </div>
                          <div>
                            <dt>Duration</dt>
                            <dd>{currentJob.durationSeconds}s target · {currentJob.aspectRatio}</dd>
                          </div>
                          <div>
                            <dt>Script</dt>
                            <dd>{currentJob.script}</dd>
                          </div>
                          <div>
                            <dt>Price</dt>
                            <dd>
                              {currentJob.priceKobo !== null && currentJob.priceKobo !== undefined
                                ? formatNaira(currentJob.priceKobo)
                                : 'Not set yet (provider costs pending)'}
                            </dd>
                          </div>
                        </dl>

                        {currentJob.videoUrl && (
                          <a
                            className="btn btn-primary btn-block"
                            href={currentJob.downloadUrl}
                            download
                          >
                            <DownloadIcon width={18} height={18} /> Download video
                          </a>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="recent-block">
              <div className="recent-head">
                <h2>Your advertisements</h2>
                <span className="field-hint">
                  {jobs.length} total{jobs.length >= 50 ? ' · showing latest 50' : ''}
                </span>
              </div>

              {jobsLoading ? (
                <div className="dash-loading">
                  <span className="spinner spinner-lg" />
                  <p>Loading your advertisements…</p>
                </div>
              ) : jobsError ? (
                <div className="alert alert-danger" role="alert">
                  <AlertIcon width={18} height={18} />
                  <span>{jobsError}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadJobs()}>
                    Try again
                  </button>
                </div>
              ) : jobs.length === 0 ? (
                <div className="empty-inline">
                  <FilmIcon width={20} height={20} />
                  <p>No advertisements yet. Your first one will appear here with its status.</p>
                </div>
              ) : (
                <ul className="recent-list ad-job-list">
                  {jobs.map((job) => (
                    <li key={job.id}>
                      {job.avatarUrl ? (
                        <img src={job.avatarUrl} alt="" />
                      ) : (
                        <span className="ad-job-thumb">
                          <FilmIcon width={16} height={16} />
                        </span>
                      )}
                      <div>
                        <strong>{job.title || job.adPrompt}</strong>
                        <span>
                          {job.durationSeconds}s · {adModeLabel(job.adMode)} · {job.providerName} ·{' '}
                          {formatDateTime(job.createdAt)}
                          {job.priceKobo !== null && job.priceKobo !== undefined
                            ? ` · ${formatNairaShort(job.priceKobo)}`
                            : ''}
                        </span>
                      </div>
                      <div className="ad-job-actions">
                        <StatusBadge status={job.status} />
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            setCurrentJob(job);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                        >
                          View
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="notice notice-info ad-help">
              <InfoIcon width={18} height={18} />
              <div>
                <strong>How the Advertising Maker works</strong>
                <p>
                  Your presenter and product images are stored privately in your account. The secure
                  server-side adapter sends them to HeyGen, which renders an avatar that presents the
                  product or explains your topic with lip-synced speech. If HeyGen is not connected
                  or declines the job, the advertisement stays visibly unrendered and nothing is
                  charged. <Link to="/studio">Create a standard AI video</Link> instead.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
