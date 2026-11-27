# Mission Astra — Verifitech CS migration

A dependency-free HTML/CSS/JavaScript application for the CS-only Tata Smartflo → Astra Dial migration. The mission period is December 1–31, 2026. Countdown ends January 1, 2027, 00:00 IST (December 31, 18:30 UTC). No actual telephony or messaging actions are automated.

## Quick start (demo)

Extract this archive. Open a terminal in the `mission-astra` directory and run:

```sh
python -m http.server 8080
```

Open `http://localhost:8080` in Chrome or Edge. On Windows use `py -m http.server 8080` if needed. No build, Node.js, React, external assets, or account needed. Local mode uses browser localStorage; the data is isolated to the browser/origin and is not a shared database. Use fictitious clients only. Clearing browser storage deletes demo records. Export CSV/JSON before clearing. JSON export is a backup; in local demo mode use Reports → Restore JSON to load it back. Late tasks, campaigns and issues show an Overdue badge (IST date). Unacknowledged clients with a past follow-up date get a badge and appear on the Dashboard; use ✓ Ack to acknowledge in one click.

## GitHub Pages deployment

1. Create a GitHub repository named `mission-astra` (public if using the free public-repository Pages option). Use an organization-approved repository.
2. Upload the **contents** of the extracted `mission-astra` directory to its root, including `index.html`, `style.css`, `app.js`, `config.js`, `supabase.sql`, and `.nojekyll`.
3. In the repository, open Settings → Pages. Choose Deploy from a branch, `main`, `/ (root)`, and Save. Wait for GitHub to report a successful deployment; open the URL it provides.
4. For a shared deployment, configure Supabase before importing actual client data. Do not commit real client CSVs or backups, access tokens, passwords, or a service-role key. The frontend source and its configuration are visible to anyone who can load the site. Access to the database is protected separately by Auth and RLS.

## Shared team mode (Supabase; optional, not provisioned)

Use a new dedicated organization-approved Supabase project. The included SQL is designed for a single mission and should be run once, not on an existing production database. Review it with the IT/security owner first. The free tier may be sufficient for a small project; verify current quotas and your organization's privacy/security requirements.

1. Open Supabase SQL Editor, paste and run `supabase.sql`. This creates two tables, row-level security policies, a server-side field guard and the initial 31 activities / 9 campaign records / launch settings.
2. Disable public self-registration in Authentication settings. Create or invite approved team accounts via Authentication → Users. Users need a password for the email/password sign-in screen.
3. Assign roles using the SQL editor. Replace example addresses with the actual office accounts. Use one row per user; the role names are `admin`, `manager`, `executive`, `management`.

```sql
insert into public.mission_members(user_id, role)
select id, 'admin' from auth.users where email='tech-admin@your-company.example'
on conflict (user_id) do update set role=excluded.role;
```

4. Copy the project URL and **legacy anon key** into `config.js` (never the service-role or secret key). The application is designed for the legacy anon JWT key with Supabase Auth. Do not include private credentials.
5. Re-upload `config.js` to the repo and open the deployed app. It should now require login. Each user signs in with their own authorized account. The app polls the database every 15 seconds on an open session; refresh the non-dashboard pages to display the newest records. No push notifications are included.
6. Test with disposable accounts for each role: signed-out users and unassigned authenticated users must not read mission rows; executives must only modify communication/status fields on assigned records; managers must not approve; management must not verify client lists. Test with a fake client and then remove it before importing actual data. Do not use live customer data until these checks pass. This integration has not been run against a live Supabase project in the build environment.

### Create users from the app

In local demo mode, open **Users → Create user** to save an email and role in this browser. New CS executive profiles appear in the client assignment suggestions. Existing assignment contacts remain available. The local form does not request a password.

For live team accounts, run `user-provisioning.sql` after the base schema and bootstrap the first admin with the membership example above. From the extracted mission-astra folder, deploy the included Edge Function to the same project:

```sh
supabase functions deploy create-mission-user --project-ref YOUR_PROJECT_REF
```

Sign in as that admin, open **Users → Create user**, enter the employee's office email, select CS executive, CS manager or Management, and set a password. Give the password and shared app URL to the intended employee privately. The account is pre-confirmed and can sign in immediately. An existing account keeps its credentials and membership. For an existing Auth account that still needs a mission role, use the membership SQL example above. The Edge Function uses the project's server-side environment variables. Keep the service-role key off the frontend. 

### Edit or delete a team user

Open **Users** and choose **Edit** beside a team account to change its office email or role. Assigned clients, tasks and issues follow an email change. **Delete** asks for confirmation and clears those assignments while keeping the mission records. In shared mode it deletes the login from the dedicated Supabase project. Admin accounts are excluded from this directory. A user whose email or role changed can sign in again to refresh their session. The demo directory shows profiles created in the same browser and origin.

For an existing installation, reapply the updated `user-provisioning.sql`, redeploy `create-mission-user` and update the frontend together.

### Role model

- Admin: all records, assignment, verification and approval (trusted technical override).
- Manager: manage records/assignments and verify client list; cannot grant management approval.
- Executive: view mission records and edit status/remarks for assigned tasks, issues and clients; assignment is the exact signed-in email.
- Management: view records and reports and approve launch. Cannot verify the client list.

Client rows are restricted by database policy. An executive sees only clients assigned to their signed-in office email, including in reports and exports. Unassigned clients are visible to the manager, admin and management. Other mission modules remain team-readable. The full launch dashboard is available to manager, admin and management so its gates always use the full client list.

For an existing Supabase installation, run `upgrade-client-access.sql` before serving the new frontend. For a fresh installation, the policy is included in `supabase.sql`. Assign office accounts to the executive role and one manager to the manager role using the membership SQL example above. The manager can add or change a CS owner email under Clients or supply it in the CSV owner column. Reassignment changes database access immediately. Open screens refresh periodically.

For a single-browser demo, open Clients, assign a sample client an office email, then choose that email under **Preview as CS employee**. Select **Back to manager view** on My Clients to exit. Preview edits are saved to the same demo dataset. This selector is available only in local demo mode. The data model does not include a full immutable audit trail or conflict resolution. Simultaneous edits to the same record can overwrite each other. Restrict access and review deployment security before use.

## Daily reminder mails

The optional `mail-engine/` folder sends daily SMTP reminders to task, issue and client owners and a summary to managers. It runs on a server or GitHub Actions, not in the browser. See `mail-engine/README.md`.

## Daily operation

- Activities: 31 daily entries are preloaded; 26 are required, 5 are optional buffer/holiday tasks. Assign the owner email, update status, and enter notes. Complete mandatory work only after verification.
- Clients: one row per client account. Import CSV via the template (`name,contact,owner,priority,notes`), or add manually. Duplicate names are skipped on import. A delivered email/WhatsApp, connected call or explicit acknowledgement counts as notified; mere sending does not. Track consent outside the app and use only approved contacts for WhatsApp.
- Campaigns: 4 email records, 4 WhatsApp records and 1 direct-call campaign covering December 16–22. These are tracking entries, not actual sending integrations. Mark campaigns complete after review, including targeted campaigns with no eligible recipients (explain in notes).
- Issues: record technical issues and mark resolved only after validation.
- Reports: client and owner summaries, CSV exports and JSON snapshot. There are no sample client records in the initial data.
- Launch Control: verify the imported list, then have authorized management approve. Test rocket animation separately; this preview never changes the real launch gates.
- TV mode: open Dashboard, click TV mode, then F11 for browser fullscreen. Escape exits app TV mode. Keep the page open on an authorized device.

## Launch rules

All 8 gates must pass: every required task completed; every client notified; all high-priority clients acknowledged; ≥95% overall acknowledgement (unrounded ratio); every campaign record completed; zero open critical issues; verified client list; management approval. A nonempty client list and nonempty required task/campaign lists are required. The gate percentage is the proportion of gates passed, not the percentage of work completed. Per-module bars show actual work progress.

At or after the target time, an open dashboard with passed gates animates the rocket; otherwise it shows LAUNCH ON HOLD. If data cannot sync, shared-mode launch is held. Countdown uses the viewing device's clock; enable automatic date/time synchronization. The animation is visual only and is not a durable server-side launch record or a Smartflo shutdown action. It can replay on reopening the dashboard. Actual telephony migration and cancellation remain authorized manual actions.

## Verification and limitations

JavaScript syntax checked with Node. Chromium DOM interaction smoke test used injected local HTML/CSS/JS and mock browser storage because the test environment blocks local HTTP/file navigation. Verified task editing, restoring saved local state, client add and CSV import, approval form, rocket animation preview, TV mode. Actual browser-origin persistence, shared Auth/RLS, GitHub Pages deployment, campaign sending, server clock and integrations have not been tested live. The app uses vanilla JS instead of React/Vite to keep the one-month project lightweight and easy to host.
