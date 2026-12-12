# Permanent storage: Supabase + Cloudflare R2

The app runs on two interchangeable adapters, chosen by environment variables at
boot. Nothing in the browser ever sees a database password, an R2 key, an object
key or a permanent file URL.

| Layer | Configured | Without credentials |
| --- | --- | --- |
| Database | `SUPABASE_DB_URL` → PostgreSQL repository | temporary `data/db.json` (wiped on redeploy) |
| Files | `R2_*` → private R2 bucket, presigned GET URLs | local disk + HMAC-signed URLs (wiped on redeploy) |

`/api/health` reports which mode is live, whether it actually connected, and which
variables are missing. A **configured but unreachable** database is never
downgraded to the JSON file: data routes answer `503 database_unavailable`
instead of quietly writing customer records somewhere else.

## 1. Create the Supabase project

1. Create a project at <https://supabase.com> (or use **Connect Supabase** in
   AppJet settings, which fills the values for you).
2. Copy the connection string: **Project Settings → Database → Connection
   string → URI**. Use the **Session pooler** URI for a long-running Node server.
3. Set it as `SUPABASE_DB_URL` in **Settings → Environment variables** (never in
   the repository).
4. Apply the schema, either way:

   ```bash
   SUPABASE_DB_URL="postgresql://postgres.<ref>:<password>@<host>:5432/postgres" npm run db:migrate
   ```

   or paste `server/db/migrations/0001_init.sql` into the Supabase SQL editor.

5. Verify:

   ```bash
   npm run db:check
   ```

The runner records each file in `public.schema_migrations`, so re-running is safe.
Migrations run in a transaction and roll back as a unit on failure.

## 2. Create the R2 bucket

1. Cloudflare dashboard → **R2 → Create bucket**, e.g. `store-ai-video-media`.
   Leave it **private** — do not enable public access or an `r2.dev` domain.
2. **R2 → Manage API tokens → Create API token**, permission **Object Read &
   Write** scoped to that bucket. Note the Access Key ID, Secret Access Key and
   your Account ID.
3. Set these in **Settings → Environment variables**:

   | Variable | Value |
   | --- | --- |
   | `R2_ACCOUNT_ID` | Cloudflare account ID |
   | `R2_ACCESS_KEY_ID` | token access key id |
   | `R2_SECRET_ACCESS_KEY` | token secret access key |
   | `R2_BUCKET` | bucket name |

4. Optional: `MEDIA_URL_TTL_SECONDS` (default `300`) shortens or extends the life
   of a signed download link. `MEDIA_SIGNING_SECRET` only affects the local
   fallback's signatures.

`npm run db:check` prints whether the bucket is reachable.

## 3. Schema

| Table | Purpose |
| --- | --- |
| `profiles` | one row per customer: name, email, password hash, Naira balance (kobo) |
| `sessions` | hashed session tokens, expiry; server-only, deny-all to clients |
| `media_files` | uploaded images and rendered videos: `storage_key`, `mime_type`, `size_bytes`, owner |
| `generations` | jobs: prompt, model id/name, duration, aspect ratio, status, provider task ids, linked source/video file |
| `wallet_transactions` | the ledger: top-ups, spends, refunds with running balance |
| `schema_migrations` | applied migration versions |

Access control is enforced twice:

* **In the server** — every query is scoped by `user_id` (`getGeneration(id,
  userId)`, `deleteFile(id, userId)`, …), so a wrong id returns `404`, not another
  customer's row.
* **In the database** — Row Level Security is enabled on every table with
  `auth.uid() = user_id` policies, so a browser holding the anon key still cannot
  read another customer's rows. `sessions` and `schema_migrations` have no client
  policy at all (deny-all), and column grants keep `password_hash` and
  `wallet_balance_kobo` out of reach of client sessions.

## 4. Files and downloads

* Object keys look like `users/<userId>/<kind>/<uuid>.<ext>` — never derived from
  the uploaded filename.
* The MIME type is sniffed from the file's magic bytes; the declared type and
  extension are not trusted. Images must be PNG/JPEG/WebP ≤ 4 MB, video MP4 ≤ 200 MB.
* Downloads are time-limited: R2 presigned GET (default 300 s) or an HMAC-signed
  `/api/files/local` link. Deleting a file removes both the object and its row.
* Finished provider videos are copied into private storage and served through a
  signed URL; the provider's own URL is never handed to the browser.

## 5. What still needs your account

Neither service is connected until the variables above are set and `npm run
db:check` reports ready. Until then the site keeps working on the temporary
fallbacks and says so on `/api/health`, and AI generation and payments stay
unconnected.
