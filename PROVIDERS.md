# Store AI Video — provider architecture

Every studio card keeps its original name, vendor and Naira price. Each one is
routed to the **official API of the exact version printed on the card**. Nothing
is substituted silently: if a provider cannot serve the card's version, or a
requested length is not one the card offers, the request is refused with the
reason instead of being quietly re-pointed at a newer model or shortened.

Approved durations per card: **Veo 3 Fast 8 s**, **Luma Ray 2 5 s or 9 s**,
**Kling 2.1 / Runway Gen-4 / Seedance 1.0 5 s or 10 s**.

All credentials are read only inside `server/services/providers/*` and
`server/services/runway.js`. `GET /api/catalog` returns a redacted
`integrations.video` block (which providers are connected, which env var each
one needs, which cards are ready) and never a key.

| Card | Vendor on card | Provider API | Exact model ID | Durations sold / served | State |
| --- | --- | --- | --- | --- | --- |
| Veo 3 Fast | Google | Vertex AI (Veo) | `veo-3.0-fast-generate-001` | **8 s** (approved) — Google serves 4, 6 or 8 s | ready once keys are set |
| Kling 2.1 | Kling | Kling API | `kling-v2-1` (`KLING_MODE=std`) | 5 s / 10 s — 5 s / 10 s | ready once keys are set |
| Runway Gen-4 | Runway | Runway Dev API | `gen4_turbo` | 5 s / 10 s — 5 s / 10 s | ready once key is set |
| Luma Ray 2 | Luma | Luma Dream Machine API | `ray-2` | **5 s / 9 s** (approved) — Luma serves 5 s or 9 s | ready once key is set |
| Seedance 1.0 | Seedance (BytePlus) | BytePlus ModelArk | `seedance-1-0-pro-250528` | 5 s / 10 s — 5 s / 10 s | ready once key is set |

## Expected cost per render (provider list prices, before your margin)

| Card | Billing unit | 5 s | 9 s / 10 s | Source |
| --- | --- | --- | --- | --- |
| Veo 3 Fast | $0.10 / s silent, $0.15 / s with audio | n/a | 8 s only: ≈ $0.80 silent | Google Veo pricing |
| Kling 2.1 | per-second units in the Kling console | confirm in console | confirm in console | Kling moved its public sheet to 4.0-era units; the 2.1 rate must be read from your own account |
| Runway Gen-4 | 5 credits / s × $0.01 | $0.25 | $0.50 | Runway pricing page |
| Luma Ray 2 | credits / s by resolution (legacy model) | confirm in API dashboard | 9 s: confirm in API dashboard | Luma's public sheet now lists Ray3.2 / Ray3.14 tiers |
| Seedance 1.0 Pro | $2.50 per 1 M video tokens | ≈ $0.26 (720p) | ≈ $0.51 (720p) | BytePlus ModelArk pricing |

Two figures are deliberately marked *confirm*: the providers changed their
public sheets, so the exact legacy rate for `kling-v2-1` and `ray-2` has to be
read from the account that will be billed. No number here is invented.

## Setup still required per provider

1. **Google Veo** — a Google Cloud project with the Vertex AI API enabled and a
   service account that has `roles/aiplatform.user`. Paste the JSON on one line
   as `GOOGLE_SERVICE_ACCOUNT_JSON`, plus `GOOGLE_CLOUD_PROJECT` (and
   `GOOGLE_CLOUD_LOCATION`, default `us-central1`). Veo 3 Fast also needs
   billing/allow-list approval on the project. The approved length for this card
   is **8 s** — the only length Google also serves at 1080p — so 4 s and 6 s are
   not offered and any other requested length is refused.
2. **Kling 2.1** — an access key + secret key from the Kling developer console
   (`KLING_ACCESS_KEY`, `KLING_SECRET_KEY`; `KLING_MODE=std|pro`, base URL
   `KLING_API_BASE_URL`, default Singapore). The adapter signs a short-lived
   HS256 JWT per request; the raw secret never leaves the server.
3. **Runway Gen-4** — one `RUNWAYML_API_SECRET` from the Runway Dev portal
   (`RUNWAY_API_VERSION` defaults to `2024-11-06`).
4. **Luma Ray 2** — `LUMA_API_KEY` **and** `PUBLIC_BASE_URL` (the deployed https
   origin). Luma accepts a public image URL only, so the uploaded frame is
   served from `/media/<file>`; without `PUBLIC_BASE_URL` the Luma submit is
   refused rather than sent with a base64 frame Luma would reject. This card
   offers the 5 s and 9 s lengths Luma renders; any other length is refused
   instead of being trimmed.
5. **Seedance 1.0** — `ARK_API_KEY` from BytePlus ModelArk. The adapter sends the
   frame as a base64 data URL and the parameters in ModelArk's command text.

## How a job flows

1. `POST /api/generations` validates image, prompt, card and duration, then
   resolves the card's route. A card that is disabled or whose provider has no
   key is refused with the exact env var to add — no charge, no fake render.
2. The adapter submits and returns a real task id; the job becomes `queued`.
3. `GET /api/generations/:id` polls the same provider, normalises its states
   (`queued / processing / completed / failed`) and stores the clip URL.
4. Google returns base64, so the finished clip is written to `/media/<file>`
   and the job stores that URL. Nothing is ever marked completed without a real
   video URL.

## Tests

`npm test` runs four suites; the provider suite stubs `fetch`, so it proves the
request shape and the honesty rules without spending a credit:

- `scripts/verify-api.mjs` — 46 checks (catalogue, auth, jobs, wallet honesty)
- `scripts/verify-upload.mjs` — 12 checks (Android file picker, formats)
- `scripts/verify-runway-adapter.mjs` — 39 checks (Runway contract)
- `scripts/verify-providers.mjs` — 64 checks (all five routes, all four new
  adapters, redaction, refused durations)

## Caveats before real traffic

- On the Free plan there is no persistent disk: `DATA_DIR` and `/media` reset on
  redeploy, so rendered clips must move to object storage before production.
- Luma needs the deployed https origin in `PUBLIC_BASE_URL`; a local sandbox
  origin is not reachable by Luma.
- Wallet pricing, top-ups and Paystack remain unwired; jobs are saved without
  charging until payments are connected.
