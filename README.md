# Store AI Video

An AI image-to-video studio for Nigerian creators: upload a photo, describe the
motion, pick a model and duration, and manage every job from a dashboard with a
Naira (₦) wallet.

Built with React + Vite on the front end and a small Express API on the back end
(same server serves the built app and `/api`).

## What works today

- **Marketing homepage** — dark purple/blue design, hero, workflow, model
  catalogue, Naira pricing table, and an honest "what works in this version" panel.
- **Studio generator** — image upload with drag & drop and preview, prompt box,
  model selection, duration selection, aspect ratio, live Naira cost estimate,
  generate button, and a preview area.
- **Accounts** — registration and login against the API. Passwords are hashed
  with scrypt, sessions are signed `httpOnly` cookies.
- **Dashboard** — stats, status filters, full generation history, and download
  actions.
- **Wallet** — ₦ balance in kobo, transaction ledger, funding modal and
  top-up flow that reports the provider state truthfully.
- **Responsive** — tested at desktop and 390px mobile widths.

## What is deliberately NOT connected yet

The app never fakes these. Every screen that touches them shows the real state
returned by the API (`GET /api/catalog` → `integrations`).

| Capability | Current behaviour |
| --- | --- |
| AI video rendering | Job is saved with status `awaiting_provider`. No video URL, no charge, no fake preview. |
| Wallet funding | `POST /api/wallet/topup` returns `503 payments_not_connected`. Balance is never credited. |
| Video download | `GET /api/generations/:id/download` returns `409 no_video_file` until a real render exists. |

## Connecting the real integrations

1. **AI video provider** — `server/services/videoProviders.js` is the single
   boundary. Set `AI_VIDEO_PROVIDER` (`replicate` / `runway` / `fal` / `luma`) and
   `AI_VIDEO_API_KEY` in Settings → Environment variables, then implement
   `submitJob()` and `fetchJob()` there. Map each provider model id into
   `providerModel` in `server/models.js`. Jobs are already created before
   submission and polled afterwards, so the UI needs no changes.
2. **Nigerian payments** — `server/services/payments.js`. Add
   `PAYSTACK_SECRET_KEY` (and `PAYSTACK_PUBLIC_KEY` for the checkout widget),
   implement `initiateTopUp()` to create the transaction, and verify the
   webhook signature before crediting the wallet ledger. Balances are stored in
   kobo integers so Naira amounts stay exact.
3. **Database** — `server/store.js` is a JSON document store kept behind
   `readDb()` / `mutate()`. Swap it for Postgres/Supabase before real traffic;
   note that AppJet's free plan has no persistent disk, so JSON data resets on
   redeploy.

Never hard-code provider keys in source; add them as environment variables.

## Local development

```bash
npm install
npm run build       # build the client into dist/
npm start           # http://localhost:3001  (serves dist + /api)
```

For UI work with hot reload, run the API and Vite together:

```bash
npm run dev:server   # API on :3001
npm run dev          # Vite on :5173, proxies /api to :3001
```

## Checks

```bash
npm test            # 28 API assertions: auth, sessions, jobs, wallet honesty
npm run build       # production client build
```

`npm test` starts its own server on a temporary data directory, so it never
touches your local data.

## Project layout

```
server/
  index.js              Express app, security headers, static dist + SPA fallback
  api.js                routes: auth, catalog, generations, wallet
  auth.js               scrypt hashing, signed session cookies
  models.js             model catalogue, durations, Naira pricing
  store.js              JSON persistence (swap for a real database)
  services/videoProviders.js   AI video adapter boundary
  services/payments.js         Paystack/Flutterwave adapter boundary
src/
  pages/                Home, Studio, Dashboard, Wallet, Login, Register, NotFound
  components/           Navbar, Footer, Generator, AuthShell, Modal, icons
  context/              AuthContext, ToastContext
  lib/                  api client, ₦ formatting, page titles
scripts/verify-api.mjs  end-to-end API check
```

## Pricing model

Prices are Naira per rendered second and are shown as an estimate before
generation. Adjust `pricePerSecondKobo` in `server/models.js`.
