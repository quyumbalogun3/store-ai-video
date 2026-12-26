import { useEffect, useMemo, useRef, useState } from 'react';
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
const IN_APP_BROWSER =
  typeof navigator === 'undefined'
    ? { isInApp: false, name: '' }
    : detectInAppBrowser(navigator.userAgent);
const MAX_STUDIO_SECONDS = 600;
const DEFAULT_MAX_SCRIPT = 5000;
/* How long the studio waits for a render before leaving it to the dashboard.
   WaveSpeed keeps rendering server-side either way. */
const POLL_INTERVAL_MS = 5000;
const POLL_LIMIT = 150;

function makeKey() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatSeconds(total) {
  const value = Math.max(0, Math.round(Number(total) || 0));
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
}

export default function Generator({ variant = 'hero', onCreated }) {
  const { user, catalog } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const fileInputRef = useRef(null);
  const filesInputRef = useRef(null);
  const dropzoneRef = useRef(null);
  const scriptRef = useRef(null);
  const voiceRef = useRef(null);
  const restoredDraft = useRef(false);
  const pollTimer = useRef(null);
  const pollCount = useRef(0);
  const idemKey = useRef(makeKey());

  /* The main studio offers one model only: InfiniteTalk Fast (WaveSpeed AI). */
  const generator = catalog?.generator ?? null;
  const tts = catalog?.tts ?? null;
  const videoIntegration = catalog?.integrations?.video ?? null;
  const voices = tts?.voices ?? [];
  const languages = tts?.languages ?? [{ code: 'auto', label: 'Auto (match the script)' }];
  const styles = tts?.styles ?? [];
  const minChars = tts?.minCharacters ?? 20;
  const maxChars = tts?.maxCharacters ?? DEFAULT_MAX_SCRIPT;
  const providerConnected = Boolean(generator?.connected);
  const voiceConnected = Boolean(tts?.connected);

  const [image, setImage] = useState(null);
  const [imageFileId, setImageFileId] = useState(null);
  const [reading, setReading] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [dragging, setDragging] = useState(false);

  const [script, setScript] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [language, setLanguage] = useState('auto');
  const [styleId, setStyleId] = useState('natural');

  const [audio, setAudio] = useState(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState('');

  const [estimate, setEstimate] = useState(null);
  const [estimateError, setEstimateError] = useState('');

  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');

  const trimmedScript = script.trim();
  const scriptLength = trimmedScript.length;
  const scriptTooShort = scriptLength > 0 && scriptLength < minChars;
  const scriptTooLong = scriptLength > maxChars;
  const scriptEmpty = scriptLength === 0;

  /* Defaults from the catalogue. */
  useEffect(() => {
    if (!voiceId && voices.length > 0) {
      const preferred = voices.find((voice) => voice.id === 'bIHbv24MWmeRgasZH58o');
      setVoiceId((preferred || voices[0]).id);
    }
  }, [voices, voiceId]);

  useEffect(() => {
    if (styles.length > 0 && !styles.some((item) => item.id === styleId)) {
      setStyleId(styles[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styles]);

  /* Restore a draft saved before a sign-in redirect. */
  useEffect(() => {
    if (restoredDraft.current) return;
    restoredDraft.current = true;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      sessionStorage.removeItem(DRAFT_KEY);
      const draft = JSON.parse(raw);
      if (draft.script) setScript(draft.script);
      if (draft.voiceId) setVoiceId(draft.voiceId);
      if (draft.language) setLanguage(draft.language);
      if (draft.styleId) setStyleId(draft.styleId);
      if (draft.image?.dataUrl) setImage(draft.image);
    } catch {
      /* ignore malformed drafts */
    }
  }, []);

  /* Stop polling when the studio unmounts. */
  useEffect(
    () => () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    },
    [],
  );

  /* A guest who restored an image still needs it uploaded after signing in. */
  useEffect(() => {
    if (!user || !image || imageFileId || uploadingImage || reading) return;
    let cancelled = false;
    setUploadingImage(true);
    api
      .uploadFile({ kind: 'source_image', dataUrl: image.dataUrl, filename: image.name })
      .then((data) => {
        if (cancelled) return;
        setImageFileId(data.file.id);
        idemKey.current = makeKey();
      })
      .catch((uploadError) => {
        if (cancelled) return;
        setErrors((current) => ({ ...current, image: describeUploadError(uploadError) }));
      })
      .finally(() => {
        if (!cancelled) setUploadingImage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user, image, imageFileId, uploadingImage, reading]);

  /* Price + length estimate from the server, debounced as the script changes. */
  useEffect(() => {
    const text = script.trim();
    if (!text) {
      setEstimate(null);
      setEstimateError('');
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api.estimateGeneration(text);
        if (cancelled) return;
        setEstimate(data);
        setEstimateError('');
      } catch (estimateFailure) {
        if (cancelled) return;
        setEstimateError(estimateFailure.message);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [script]);

  /* Poll the submitted job until the provider reports it finished. */
  useEffect(() => {
    if (!job?.id) return undefined;
    const active = job.status === 'queued' || job.status === 'processing';
    if (!active) return undefined;
    if (pollCount.current >= POLL_LIMIT) return undefined;

    let cancelled = false;
    pollTimer.current = setTimeout(async () => {
      pollCount.current += 1;
      try {
        const data = await api.generation(job.id);
        if (cancelled) return;
        setJob(data.generation);
        if (data.generation?.status === 'completed') {
          notify('Your talking video is ready', 'success');
          if (typeof onCreated === 'function') onCreated(data.generation);
        } else if (data.generation?.status === 'failed') {
          notify(data.generation?.failure || 'The render failed — your wallet was refunded.', 'error');
        }
      } catch (pollFailure) {
        if (cancelled) return;
        /* Keep the last known state; the next tick tries again. */
        setError(pollFailure.message);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [job, notify, onCreated]);

  async function uploadImage(prepared) {
    if (!user) return null;
    setUploadingImage(true);
    try {
      const data = await api.uploadFile({
        kind: 'source_image',
        dataUrl: prepared.dataUrl,
        filename: prepared.name,
      });
      setImageFileId(data.file.id);
      idemKey.current = makeKey();
      return data.file.id;
    } finally {
      setUploadingImage(false);
    }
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
    setImageFileId(null);
    try {
      const { format, label } = await inspectUploadFile(file);
      const prepared = await prepareImage(file, format);
      setImage(prepared);
      setErrors((current) => ({ ...current, image: undefined }));
      setJob(null);
      idemKey.current = makeKey();
      notify(`${label} image ready · ${prepared.width}×${prepared.height}`, 'success');
      /* Signed-in users upload straight away so the image is ready for the
         render; a failed upload is reported and retried when needed. */
      if (user) {
        try {
          const previous = uploadingImage;
          void previous;
          const data = await api.uploadFile({
            kind: 'source_image',
            dataUrl: prepared.dataUrl,
            filename: prepared.name,
          });
          setImageFileId(data.file.id);
        } catch (uploadFailure) {
          setErrors((current) => ({ ...current, image: describeUploadError(uploadFailure) }));
        }
      }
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
    /* Reset both pickers so choosing the same file again still fires a change. */
    input.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
    acceptFile(file);
  }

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
    setImageFileId(null);
    setJob(null);
    idemKey.current = makeKey();
    setErrors((current) => ({ ...current, image: undefined }));
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
  }

  function saveDraftAndSignIn() {
    try {
      sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ script, voiceId, language, styleId, image }),
      );
    } catch {
      /* draft is a convenience only */
    }
    notify('Sign in to generate the voice and talking video.', 'info');
    navigate('/login?next=%2Fstudio');
  }

  function updateScript(value) {
    setScript(value);
    setErrors((current) => ({ ...current, script: undefined }));
  }

  const audioMatches =
    Boolean(audio?.fileId) &&
    audio.script === trimmedScript &&
    audio.voiceId === voiceId &&
    audio.language === language &&
    audio.styleId === styleId;

  function validateVoice() {
    const next = {};
    if (scriptEmpty) next.script = 'Type or paste the words your presenter should say.';
    else if (scriptTooShort)
      next.script = `Add a little more — at least ${minChars} characters so the voice has something to say.`;
    else if (scriptTooLong)
      next.script = `Keep the script under ${maxChars.toLocaleString()} characters.`;
    if (!voiceId) next.voice = 'Choose a voice for the narration.';
    return next;
  }

  async function handleGenerateVoice() {
    setError('');
    setAudioError('');
    const nextErrors = validateVoice();
    setErrors((current) => ({ ...current, ...nextErrors }));
    if (nextErrors.script || nextErrors.voice) {
      setError('Check the highlighted fields before generating the voice.');
      if (nextErrors.script) scriptRef.current?.focus();
      else voiceRef.current?.focus();
      return;
    }
    if (!user) {
      saveDraftAndSignIn();
      return;
    }
    if (!voiceConnected) {
      setAudioError(tts?.message || 'The text-to-speech provider is not connected.');
      return;
    }
    if (audioBusy) return;

    setAudioBusy(true);
    try {
      const data = await api.generateVoice({ script: trimmedScript, voice: voiceId, language, style: styleId });
      setAudio({
        ...data.audio,
        script: trimmedScript,
        voiceId,
        language,
        styleId,
      });
      idemKey.current = makeKey();
      notify(
        `Voice generated · ${formatSeconds(data.audio.durationSeconds)} of speech${data.audio.chunks > 1 ? ` · ${data.audio.chunks} parts joined` : ''}`,
        'success',
      );
    } catch (voiceFailure) {
      setAudio(null);
      setAudioError(voiceFailure.message);
    } finally {
      setAudioBusy(false);
    }
  }

  function validateVideo() {
    const next = {};
    if (!image) next.image = 'Add a JPG, PNG or WebP image before generating.';
    if (scriptEmpty) next.script = 'Type or paste the script your presenter should speak.';
    else if (scriptTooShort) next.script = `Add a little more — at least ${minChars} characters.`;
    else if (scriptTooLong) next.script = `Keep the script under ${maxChars.toLocaleString()} characters.`;
    if (!audio) next.audio = 'Generate the voice first — the narration is created automatically from your script.';
    else if (!audioMatches) next.audio = 'Your script or voice changed. Click Generate Voice again before generating the video.';
    return next;
  }

  const jobActive = job?.status === 'queued' || job?.status === 'processing';
  const jobComplete = job?.status === 'completed' && Boolean(job?.videoUrl);
  const jobFailed = job?.status === 'failed';

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (busy || jobActive || audioBusy) return;

    const nextErrors = validateVideo();
    setErrors(nextErrors);
    if (nextErrors.image || nextErrors.script || nextErrors.audio) {
      setError('Check the highlighted fields before generating the video.');
      if (nextErrors.image) dropzoneRef.current?.focus();
      else if (nextErrors.script) scriptRef.current?.focus();
      return;
    }
    if (!user) {
      saveDraftAndSignIn();
      return;
    }
    if (!providerConnected) {
      setError(`${generator?.message || 'The video provider is not connected.'} Nothing was submitted or charged.`);
      return;
    }

    setBusy(true);
    try {
      let fileId = imageFileId;
      if (!fileId) {
        try {
          fileId = await uploadImage(image);
        } catch (uploadFailure) {
          setErrors((current) => ({ ...current, image: describeUploadError(uploadFailure) }));
          return;
        }
      }

      const data = await api.createGeneration({
        script: trimmedScript,
        voice: voiceId,
        language,
        style: styleId,
        imageFileId: fileId,
        audioFileId: audio.fileId,
        idempotencyKey: idemKey.current,
      });
      pollCount.current = 0;
      setJob(data.generation);
      notify(
        data.duplicate
          ? 'This request was already submitted — showing the existing job'
          : `Submitted to ${data.generation?.providerName || 'WaveSpeed AI'} · ${formatNaira(data.generation?.chargedKobo || 0, { decimals: 2 })} charged`,
        'success',
      );
      if (typeof onCreated === 'function') onCreated(data.generation);
    } catch (submitError) {
      const existing = submitError?.data?.generation;
      if (existing) {
        pollCount.current = 0;
        setJob(existing);
        if (!jobActive) setError(submitError.message);
      } else {
        setError(submitError.message);
      }
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollCount.current = 0;
    setJob(null);
    setError('');
    setErrors({});
    setAudio(null);
    setAudioError('');
    setScript('');
    idemKey.current = makeKey();
  }

  const previewImage = job?.thumbnail || image?.dataUrl || null;
  const audioReady = Boolean(audio?.url);
  const estimatedSeconds = estimate?.estimatedSeconds ?? null;
  const overLimit = estimate ? estimate.withinDurationLimit === false : false;
  const totalEstimate = estimate?.totalCostKobo ?? 0;
  const canRequestVoice = !audioBusy && voiceConnected && !scriptEmpty && !scriptTooLong;
  const canRequestVideo = !busy && !jobActive && !audioBusy && !uploadingImage && providerConnected;

  return (
    <section className={`generator generator-${variant}`} aria-label="AI video generator">
      <form className="generator-form" onSubmit={handleSubmit} noValidate>
        <div className="gen-head">
          <div>
            <span className="eyebrow">Image → voice → talking video</span>
            <h2>InfiniteTalk Fast studio</h2>
          </div>
          <span className="gen-steps">InfiniteTalk Fast · WaveSpeed AI</span>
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
                  {image.width} × {image.height} px · {formatBytes(image.size)} ·{' '}
                  {uploadingImage ? 'uploading…' : imageFileId ? 'stored privately' : 'ready to upload'}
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

        {/* 2 — script */}
        <div className={`field ${errors.script ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <label htmlFor="script">2. Script — what the presenter says</label>
            <span className={`field-hint ${scriptTooLong ? 'is-warn' : ''}`}>
              {scriptLength.toLocaleString()}/{maxChars.toLocaleString()} characters
            </span>
          </div>
          <textarea
            id="script"
            ref={scriptRef}
            className="input textarea"
            rows={6}
            maxLength={maxChars}
            placeholder="Type or paste the exact words your presenter should say. The voice is generated automatically — you never upload audio."
            value={script}
            aria-invalid={Boolean(errors.script)}
            aria-describedby={errors.script ? 'script-error' : 'script-hint'}
            onChange={(event) => updateScript(event.target.value)}
          />
          <div className="prompt-tools">
            <span className="field-hint" id="script-hint">
              {scriptEmpty
                ? 'Speech is generated automatically from this script. Up to 10 minutes (600 seconds) of talking video.'
                : estimate
                  ? `${formatSeconds(estimatedSeconds)} of speech estimated · ${estimate.withinDurationLimit ? 'inside the 10-minute limit' : 'over the 10-minute limit — shorten the script'}`
                  : 'Estimating speech length…'}
            </span>
            {script && (
              <button
                type="button"
                className="link-inline link-button"
                onClick={() => {
                  updateScript('');
                  setAudio(null);
                  scriptRef.current?.focus();
                }}
              >
                Clear
              </button>
            )}
          </div>
          {overLimit && (
            <p className="field-error" role="alert">
              <AlertIcon width={14} height={14} /> This script needs about {formatSeconds(estimatedSeconds)} of
              speech, over the 10-minute (600 second) limit. Shorten it — nothing is trimmed automatically.
            </p>
          )}
          {errors.script && (
            <p className="field-error" id="script-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.script}
            </p>
          )}
        </div>

        {/* 3 — voice */}
        <div className={`field ${errors.voice ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <span className="label-text" id="voice-label">3. Voice, language &amp; style</span>
            <span className="field-hint">
              {tts?.providerName ? `Speech by ${tts.providerName}` : 'Text to speech'}
            </span>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="voice" className="label-text">Voice</label>
              <select
                id="voice"
                ref={voiceRef}
                className="input"
                value={voiceId}
                disabled={voices.length === 0}
                onChange={(event) => {
                  setVoiceId(event.target.value);
                  setErrors((current) => ({ ...current, voice: undefined }));
                }}
              >
                {voices.length === 0 && <option value="">Voices unavailable</option>}
                {voices.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name} · {voice.accent} {voice.gender} — {voice.description}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="language" className="label-text">Language / accent</label>
              <select
                id="language"
                className="input"
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
              >
                {languages.map((item) => (
                  <option key={item.code} value={item.code}>{item.label}</option>
                ))}
              </select>
            </div>
          </div>
          <span className="label-text" id="style-label">Speaking style</span>
          <div className="chip-row chip-row-wrap" role="group" aria-labelledby="style-label">
            {styles.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`chip ${styleId === item.id ? 'is-active' : ''}`}
                aria-pressed={styleId === item.id}
                title={item.description}
                onClick={() => setStyleId(item.id)}
              >
                {item.label}
              </button>
            ))}
            {styles.length === 0 && (
              <span className="field-hint">Natural style · choose a voice to hear it.</span>
            )}
          </div>
          {errors.voice && (
            <p className="field-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.voice}
            </p>
          )}
        </div>

        {/* 4 — automatic voice generation + audio preview */}
        <div className={`field ${errors.audio ? 'field-invalid' : ''}`}>
          <div className="field-label-row">
            <span className="label-text">4. Generate voice</span>
            <span className="field-hint">You never upload audio — it is created from your script</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            onClick={handleGenerateVoice}
            disabled={audioBusy || !canRequestVoice}
            aria-describedby={audioError ? 'audio-error' : undefined}
          >
            {audioBusy ? (
              <>
                <span className="spinner" /> Generating speech…
              </>
            ) : audio ? (
              'Generate Voice Again'
            ) : (
              'Generate Voice'
            )}
          </button>
          {!voiceConnected && (
            <div className="notice notice-warning" role="status">
              <InfoIcon width={18} height={18} />
              <div>
                <strong>Voice provider not connected</strong>
                <p>
                  {tts?.message ||
                    'Connect the text-to-speech provider to generate speech from your script.'}
                  {Array.isArray(tts?.missingEnv) && tts.missingEnv.length > 0
                    ? ` Required: ${tts.missingEnv.join(', ')}.`
                    : ''}
                </p>
              </div>
            </div>
          )}
          {audioError && (
            <p className="field-error" id="audio-error" role="alert">
              <AlertIcon width={14} height={14} /> {audioError}
            </p>
          )}
          {audioReady && (
            <div className="result-card audio-preview-card">
              <audio className="audio-preview" controls src={audio.url} preload="metadata">
                Your browser cannot play the generated audio.
              </audio>
              <dl className="result-meta">
                <div>
                  <dt>Measured length</dt>
                  <dd>{formatSeconds(audio.durationSeconds)}</dd>
                </div>
                <div>
                  <dt>Voice</dt>
                  <dd>{audio.voice?.name || 'Selected voice'}</dd>
                </div>
                <div>
                  <dt>Language</dt>
                  <dd>
                    {languages.find((item) => item.code === audio.language)?.label || audio.language}
                  </dd>
                </div>
                <div>
                  <dt>Parts</dt>
                  <dd>{audio.chunks > 1 ? `${audio.chunks} chunks joined in order` : 'Single pass'}</dd>
                </div>
              </dl>
              <p className="field-hint">
                Preview the narration above. The preview link is private and time-limited.
              </p>
            </div>
          )}
          {audioReady && !audioMatches && (
            <p className="field-error" role="alert">
              <AlertIcon width={14} height={14} /> The script or voice changed after this narration was
              made. Click Generate Voice again before generating the video.
            </p>
          )}
          {errors.audio && (
            <p className="field-error" role="alert">
              <AlertIcon width={14} height={14} /> {errors.audio}
            </p>
          )}
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertIcon width={18} height={18} />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          className="btn btn-primary btn-lg btn-block"
          disabled={busy || jobActive || audioBusy || !providerConnected || uploadingImage}
        >
          {jobActive ? (
            <>
              <span className="spinner" /> Rendering with {job?.providerName || 'WaveSpeed AI'}…
            </>
          ) : busy ? (
            <>
              <span className="spinner" /> Submitting to {generator?.providerName || 'WaveSpeed AI'}…
            </>
          ) : (
            <>
              <SparklesIcon width={18} height={18} /> Generate Video
            </>
          )}
        </button>
        <p className="gen-footnote">
          {user
            ? `InfiniteTalk Fast (WaveSpeed AI) · up to 10 minutes · ${
                estimate
                  ? `estimated ${formatNaira(totalEstimate, { decimals: 2 })} charged from your ₦ wallet when you click Generate Video — refunded automatically if the render fails`
                  : 'the price is shown once you type a script'
              }.`
            : 'Sign in to generate the voice and talking video. Nothing is charged until you generate.'}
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
            <span className="preview-title">InfiniteTalk Fast · talking video</span>
          </div>
          <div className="preview-stage" style={{ aspectRatio: '16 / 9' }}>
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
                alt={job ? 'Source frame for your talking video' : 'Selected source image'}
              />
            ) : (
              <div className="preview-empty">
                <span className="preview-empty-icon">
                  <FilmIcon width={26} height={26} />
                </span>
                <strong>Your talking video appears here</strong>
                <p>Upload an image, write the script and generate the voice to begin.</p>
              </div>
            )}
            {job ? (
              <div className="preview-overlay">
                <StatusBadge status={job.status} />
              </div>
            ) : audioReady ? (
              <div className="preview-overlay">
                <span className="badge badge-info">
                  <CheckIcon width={13} height={13} /> Voice ready · {formatSeconds(audio.durationSeconds)}
                </span>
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

        {job ? (
          <div className="result-card" aria-live="polite">
            {jobComplete ? (
              <div className="notice notice-success">
                <CheckIcon width={18} height={18} />
                <div>
                  <strong>Your talking video is ready</strong>
                  <p>{job.message}</p>
                </div>
              </div>
            ) : jobFailed ? (
              <div className="alert alert-danger">
                <AlertIcon width={18} height={18} />
                <span>
                  {job.failure || job.message || 'The render failed.'}
                  {Number(job.refundedKobo || 0) > 0
                    ? ` ₦${(Number(job.refundedKobo) / 100).toFixed(2)} was refunded to your wallet.`
                    : ''}
                </span>
              </div>
            ) : (
              <div className="notice notice-info">
                <ClockIcon width={18} height={18} />
                <div>
                  <strong>Rendering with {job.providerName || 'WaveSpeed AI'}</strong>
                  <p>{job.message || 'Your job is submitted. This page checks for the finished video automatically.'}</p>
                  {typeof job.progress === 'number' && (
                    <span className="field-hint">{Math.round(job.progress * 100)}% rendered</span>
                  )}
                </div>
              </div>
            )}
            <dl className="result-meta">
              <div>
                <dt>Job reference</dt>
                <dd>
                  <code>{job.id.slice(0, 8)}</code>
                </dd>
              </div>
              <div>
                <dt>Model</dt>
                <dd>{job.modelName}</dd>
              </div>
              <div>
                <dt>Length</dt>
                <dd>{job.durationSeconds ? formatSeconds(job.durationSeconds) : '—'}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <StatusBadge status={job.status} />
                </dd>
              </div>
              <div>
                <dt>Charged</dt>
                <dd>{formatNaira(Number(job.chargedKobo || 0), { decimals: 2 })}</dd>
              </div>
              {Number(job.refundedKobo || 0) > 0 && (
                <div>
                  <dt>Refunded</dt>
                  <dd>{formatNaira(Number(job.refundedKobo || 0), { decimals: 2 })}</dd>
                </div>
              )}
            </dl>
            <div className="result-actions">
              {jobComplete && (
                <a
                  className="btn btn-primary btn-sm"
                  href={`/api/generations/${job.id}/download`}
                  download
                >
                  Download Video
                </a>
              )}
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
              <strong>InfiniteTalk Fast</strong>
            </div>
            <div className="cost-row">
              <span>Provider</span>
              <strong>{generator?.providerName || 'WaveSpeed AI'}</strong>
            </div>
            <div className="cost-row">
              <span>Estimated speech</span>
              <strong>{estimatedSeconds ? formatSeconds(estimatedSeconds) : '—'}</strong>
            </div>
            <div className="cost-row">
              <span>Generated voice</span>
              <strong>{estimate ? formatNaira(estimate.audioCostKobo, { decimals: 2 }) : '—'}</strong>
            </div>
            <div className="cost-row">
              <span>Talking video</span>
              <strong>{estimate ? formatNaira(estimate.videoCostKobo, { decimals: 2 }) : '—'}</strong>
            </div>
            <div className="cost-total">
              <span>Estimated total</span>
              <strong>{estimate ? formatNaira(totalEstimate, { decimals: 2 }) : '—'}</strong>
            </div>
            <p className="field-hint">
              Prices in Naira from the providers&apos; published rates. The maximum length is 10 minutes
              (600 seconds) per generation. You are charged from your wallet when Generate Video is
              clicked, and failed renders are refunded automatically.
            </p>
          </div>
        )}

        <div className={`notice ${providerConnected ? 'notice-info' : 'notice-warning'}`}>
          <ClockIcon width={18} height={18} />
          <div>
            <strong>
              {providerConnected ? 'WaveSpeed AI connected' : 'WaveSpeed AI not connected'}
            </strong>
            <p>
              {providerConnected
                ? 'InfiniteTalk Fast renders your image with the generated speech and lip movement synchronised.'
                : `${generator?.message || 'The video provider is not connected yet.'}${
                    Array.isArray(generator?.missingEnv) && generator.missingEnv.length > 0
                      ? ` Required: ${generator.missingEnv.join(', ')}.`
                      : ''
                  }`}
            </p>
          </div>
        </div>
      </aside>
    </section>
  );
}
