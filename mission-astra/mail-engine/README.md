# Mission Astra mail engine

Sends **daily reminder mails over SMTP** (like ERPNext's Email Digest). It runs on a server or in GitHub Actions, never in the browser, because it needs the Supabase service-role key and SMTP password.

## What gets sent
- **Each owner** (every email found in the Owner column of tasks, issues and clients): overdue activities, activities due today, open issues, clients needing follow-up, and how many clients are still unacknowledged. No mail if there is nothing to report.
- **Managers** (`MANAGER_EMAILS`): launch gates (x/8), days to go-live, overdue activities by owner, critical issues, items without an owner.
- Mails go out only between `ACTIVE_FROM` and `ACTIVE_TO` (default 1-31 Dec 2026). A same-day re-run does not send duplicates (`sent-log.json`).

## Setup
1. Install Node 20.6+, then `cd mail-engine && npm install`.
2. `cp .env.example .env` and fill it in (Supabase URL + service-role key, SMTP host/user/password, `MAIL_FROM`, `MANAGER_EMAILS`, `APP_URL`).
3. `npm run test-mail -- you@company.com` checks the mail login. Easy mode: only `SMTP_USER` + `SMTP_PASS` (app password) are needed for Gmail/Outlook/Yahoo/Zoho.
4. `npm run preview` writes HTML previews to `previews/` without sending anything (`--dry-run --force`).
5. Choose how to run it every day:
   - **Always-on server:** `npm start` (built-in scheduler, `DIGEST_CRON`, default 09:00 IST). Use `pm2 start "npm start" --name astra-mail` to keep it alive.
   - **System cron:** `30 3 * * * cd /path/mail-engine && node --env-file=.env engine.js --once` (03:30 UTC = 09:00 IST).
   - **No server:** use `.github/workflows/daily-mail.yml` in a **private** repository and add the secrets listed in that file.

## Security
- Keep the service-role key and SMTP password only in `.env` or GitHub secrets. Never put them in `config.js`.
- Do not publish this folder through the public GitHub Pages repository. Keep the engine in a private repository or on the office server.
- The engine only reads mission records and sends reminders. It does not call or message clients.
- Tested against a local mock Supabase API and a local SMTP server. Not yet run against your real Supabase project or mail provider: send `--test` first.

## Mail engine = `mailkit/` + `engine.js`
`mailkit/` is the reusable part (mail login presets, spam-safe sending, bounce / spam-report / unsubscribe clean-up, analytics, dashboard with users and roles). Copy that folder to other projects. `engine.js` only holds the Mission Astra rules (who gets what). Full guide: `MAILKIT.md`.

Typical setup:
1. `npm install`, copy `.env.example` to `.env`, fill SMTP_USER + SMTP_PASS (app password) and the Supabase keys.
2. `npm run doctor` (spam-readiness), `npm run test-mail -- you@company.com`.
3. Bounce clean-up: `PROCESS_BOUNCES=true` in `.env` (uses imapflow, same app password).
4. Dashboard: set `TRACK_BASE_URL`, `TRACK_SECRET`, run `npm run serve` on an https host, `npm run create-admin -- you@company.com`, open the link and choose your password. Invite others from **Users**.
