# Public Waste Collection Monitoring System

A responsive HTML/CSS/JavaScript client and Express REST API using Supabase Auth, PostgreSQL, and private Supabase Storage. Residents submit geolocated waste reports, administrators assign crews, and workers submit GPS-stamped completion photos for resident review.

## Project structure

- `frontend/` — static pages for home, authentication, resident report/dashboard, admin, worker, and review.
- `backend/` — Express API, authentication/role middleware, Supabase integration, and upload/task/review routes.
- `database/schema.sql` — PostgreSQL tables, enums, account trigger, indexes, RLS policies, and private storage buckets.
- `.env.example` — backend and local frontend configuration placeholders.

The supplied workspace was empty before implementation, so these files establish the project rather than replacing an existing application.

## Supabase setup

1. Create a Supabase project.
2. In **Project Settings → API**, copy the project URL, anon/publishable key, and service-role/secret key.
3. Run `database/schema.sql` once in the Supabase SQL Editor. It creates all seven application tables and two private image buckets.
4. In Supabase **Authentication → Providers → Email**, decide whether email confirmation is required. If it is on, users must confirm their email before password sign-in succeeds.
5. In **Authentication → URL Configuration**, set the site URL and allowed redirect URLs for your local frontend and deployed Vercel domain.
6. Never put the service-role key in the frontend or commit it. The API process is the only service that needs it.
7. Create the first admin by registering a normal account, then run this trusted-owner operation in the SQL Editor using that account's exact email:

   ```sql
   update public.profiles
   set role = 'admin'
   where email = 'admin@example.com';

   update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
   where email = 'admin@example.com';
   ```

   Have that account sign out and back in so the JWT includes its new app-metadata role. Do not expose an admin-registration option in the public frontend.

## Run locally

Requirements: Node.js 20+ and npm.

1. In `backend/`, install dependencies and create a local environment file:

   ```powershell
   cd backend
   npm install
   Copy-Item ..\.env.example .env
   ```

2. Edit `backend/.env` and set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and `FRONTEND_ORIGIN`. For local static hosting the origin is typically `http://localhost:5500`.
3. Start the API:

   ```powershell
   npm run dev
   ```

   Check `http://localhost:3000/health` for `{"status":"ok"}`.
4. Set `frontend/js/config.js` to `window.APP_CONFIG = { API_BASE_URL: 'http://localhost:3000/api' };`.
5. Serve `frontend/` with VS Code Live Server (or another static web server) and open `index.html`. Use a localhost origin rather than opening the file directly; browser geolocation requires a secure context (localhost qualifies).

## Deploy

### Backend

Deploy `backend/` to a Node-compatible host such as Render, Railway, or Fly.io. Configure the start command as `npm start`, Node 20+, and the environment variables from `.env.example` (only the backend section). Set `FRONTEND_ORIGIN` to your exact Vercel production origin; comma-separated origins can be used for additional preview/local domains. Confirm the deployed `/health` endpoint responds successfully.

### Frontend on Vercel

1. Import the repository in Vercel and set **Root Directory** to `frontend`.
2. Set `frontend/js/config.js`'s `API_BASE_URL` to the deployed API origin ending in `/api` (for example `https://your-api.example.com/api`) before deployment. Static HTML does not automatically receive Vercel environment variables at runtime; do not assume an environment-variable entry alone rewrites this JavaScript value.
3. Deploy. `frontend/vercel.json` is included; the `.html` pages are directly addressable.
4. Add the final Vercel origin to the backend's `FRONTEND_ORIGIN` and Supabase Auth's allowed URLs. Redeploy/restart the API after changing its environment.

## Feature flow

- **Resident:** register as Resident, sign in, submit a description/photo, permit fresh GPS capture, and track reports on the dashboard. Open a complaint in `Review` when proof arrives; compare original/completion photos and both map links; accept or reject with a reason.
- **Administrator:** use the admin account provisioned in Supabase, sign in, open the admin dashboard, inspect report evidence/worker coordinates and feedback, assign or reassign a registered worker, and review counts/notifications.
- **Worker:** register as Cleanup worker, sign in, inspect assigned report details and map, then submit an after photo with fresh GPS. Completion is not accepted by the API without both.

All API routes except registration/login/health require a valid Supabase access token. The API checks database roles and complaint ownership/assignment before management operations. Private image reads are short-lived signed URLs generated by the backend. The schema enables RLS; direct client reads are limited to record participants, while protected writes are performed through the authenticated, role-checked API.

## Validation and operational notes

- Image uploads accept JPG, PNG, or WebP up to 10 MB.
- Browser GPS permission and a current location are required at report and completion submission; no fallback or fixed coordinates are used.
- Notifications and review history are stored in PostgreSQL.
- Validate the database migration in a non-production Supabase project first. This repository does not include credentials, so live Auth, storage, and RLS behavior must be exercised against the project you configure.
- Before production, configure Supabase email delivery, database backups, rate limits, monitoring, and an HTTPS backend. The browser must use HTTPS for geolocation outside localhost.
