# SVTVP Payroll

Payroll for S V T V P & Associates LLP: employees, consultants (TDS deducted or Form 149) and CA/CMA articles; attendance, leave, advances, PF/ESI/PT under the Code on Wages, monthly runs with finalise/reopen, registers, payslips, bank file and audit log.

## Where the data lives

Hosted on its own (Netlify), the app keeps all data in the browser it is used in. Nothing is sent to a server.
Use **Settings → Backup** to download a backup after every payroll run and to restore it on another computer.

## Deploy

Netlify builds from this repository on every push to `main` (settings in `netlify.toml`: `npm ci && npm run build`, publish `dist`).

## Develop

```
npm ci
npm run dev
```

`tests/e2e.py` runs an end-to-end check against a local build (`npm run build`, then serve `dist` on port 8765).
