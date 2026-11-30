# Free hosting: GitHub Pages + Supabase

GitHub Pages serves the static frontend at mission-astra/. Supabase Free provides the existing email/password login, role policies and shared database. Free quotas apply and inactive projects can pause. GitHub Pages does not run Node or an SMTP server.

## Required account setup

1. Create a dedicated Supabase Free project and run mission-astra/supabase.sql, then mission-astra/user-provisioning.sql. Disable public signup.
2. Create the first administrator in Supabase Authentication and assign its mission_members role to admin using the example in mission-astra/README.md.
3. Deploy the existing create-mission-user Edge Function if admins must create users from the app.
4. Put only the project URL and public legacy anon key in mission-astra/config.js. Keep requireCloud true. Never commit the service-role key, SMTP password or private user data. The hosted frontend stays locked at setup pending until configuration exists.
5. Configure GitHub Pages with a GitHub Actions workflow that uploads only the mission-astra frontend HTML, CSS, JavaScript, CSV template and .nojekyll files. Do not publish server files, SQL scripts or mail-engine data. The Pages workflow will be added after Supabase setup, so an incomplete site is not presented as a working deployment.

## Login, users and roles

Admin manages users and all records. Manager manages assignments and client verification. Executive sees assigned clients and updates permitted fields on assigned records. Management views mission information and gives launch approval. Cloud access is enforced by the included SQL policies and field guard.

## Notification limitation

The new assignment/update and daily email preview integration currently runs with the local Node server, not on GitHub Pages. A hosted queue/trigger and sender configuration are still required to deliver those notifications from the free cloud setup. No real mail delivery is enabled. Do not describe the static site as a deployed mail server.

## Local backend

Use Node 22+: node server/secure-server.cjs. Open http://127.0.0.1:60182. Data stays in server/private/ and is excluded from Git. This local server is loopback-only and must not be exposed on the internet.

Tests: node server/security.test.cjs and node server/notifications.test.cjs. All email tests use fictitious data and a mock transport.
