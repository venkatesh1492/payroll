# SVTVP Payroll

Payroll for S V T V P & Associates LLP: employees, consultants (TDS deducted or Form 149) and CA/CMA articles; attendance, leave, advances, PF/ESI/PT under the Code on Wages, monthly runs with finalise/reopen, registers, payslips, bank file and audit log.

## Hosting on Vercel (current)

- `vercel.json` builds the server version (`VITE_BACKEND=server`) and routes `/srv/*` to the function `api/srv.ts`.
- Connect a Postgres database (Vercel Marketplace, e.g. Neon) so the project gets `DATABASE_URL`. Tables are created on first use.
- Add the environment variable `PAYROLL_SETUP_CODE`, redeploy, open the site and create the Admin account.
- The server logic lives in `server/core.ts` and is shared with the Netlify wrapper.

## How it runs on Netlify

- **Sign-in:** everyone signs in with an email and password. Admins manage users in **Settings → Users and backup**.
- **Data:** stored in Netlify Database (Postgres) through the server function `netlify/functions/srv.mts`, which also enforces roles:
  HR can't change settings, salary revisions, probation decisions, opening balances or finalised months, and can't read Aadhaar numbers.
- **Schema:** `netlify/database/migrations/`, applied by Netlify on each production deploy.

### First-time setup

1. In Netlify, open the project → **Project configuration → Environment variables** and add `PAYROLL_SETUP_CODE` with a long secret value of your choice.
2. Open **Data & Storage → Database** and create the database if Netlify hasn't already.
3. Trigger a deploy, open the site, and create the Admin account with the setup code.
4. Restore the backup file from **Settings → Users and backup**, then add HR users.

Deploy previews (pull requests) get a copy of the production data and a public link, so don't open pull requests on this repository unless you are happy with that.

## Develop

```
npm ci
npm run dev        # browser-only version (data kept in the browser)
```

`tests/e2e.py` runs an end-to-end check against a built copy. With `E2E_SERVER=<url>` it runs the same checks through the server version.
