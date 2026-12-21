# FantaHub isolated preview setup

This preview is deliberately separate from the production service and database.

## Render Blueprint

Create a new Blueprint from this repository and select **`render.preview.yaml`**. Confirm that the resulting service is named `fantahub-preview` and deploys branch `rebuild/fantahub-visual-finish`. Automatic deploys are disabled so a commit cannot silently publish a preview.

## Required isolated configuration

1. Create a new Neon project or a separate Neon branch/database dedicated to preview. Do not copy production credentials into preview and do not point preview at production.
2. At the first Render sync, provide only `FANTAHUB_DATABASE_URL` and point it to that isolated database. The Blueprint deliberately leaves optional credentials out of the initial required-variable list.
3. After Render creates the service, set `FANTAHUB_ADMIN_EMAILS` to the administrator email used only for preview. `FANTAHUB_APP_ORIGIN` can be left unset because the server uses Render's assigned public URL automatically; set it explicitly only if a later proxy/custom host requires it.
4. Generate a long random `FANTAHUB_LEGENDS_SCHEDULER_TOKEN` (at least 32 random bytes) only when you are ready to test the scheduler. Set it on the preview service, add the same value as the GitHub Actions repository secret `FANTAHUB_SCHEDULER_TOKEN`, and add the preview origin as `FANTAHUB_SCHEDULER_URL` (for example `https://your-preview.onrender.com/api/internal/legends/scheduler`). The daily GitHub Actions workflow calls this endpoint; it creates short-lived internal sessions, reuses the normal match engine and deletes those sessions after each attempt.
5. For email delivery, configure either sandbox/test Mailjet or Resend credentials only when testing email. Until then, email-dependent flows will not deliver messages. Never send test messages to league members.
6. Keep `FANTAHUB_LEGAL_PUBLISHED=false`. The preview intentionally blocks public registrations and payment checkout.
7. Do not add production OpenAI, Mailjet, Resend, payment, or database secrets unless a test explicitly requires them and the scope is understood.

## Preview acceptance run

- Wait for `/api/health/ready` to return ready and confirm the database identity is the preview database.
- Create a dedicated preview administrator and a test league. Do not import real personal data until the owner has selected a sanitized export.
- Test login, email verification/recovery using a controlled mailbox, league creation/invites, each navigation section, empty/error/loading states, and mobile/desktop layouts.
- Import a sanitized XLSX/CSV export. Compare team count, player count, official P/D/C/A roles, purchase values, loan direction, matchdays, fixtures, and played results with the source workbook.
- Exercise manual edits, market transactions, reports, AI quota behavior, and Legends separately from real league data.
- Configure the preview scheduler secrets, launch the workflow manually against this branch, and verify one shared result per fixture, mirrored results for both managers, no duplicate rewards on a second same-day run, recovery after a failed run, and the reduced-squad automatic penalty. Continue through the final matchday in a disposable test division to verify season summaries and promotion/relegation.
- Export/backup the preview database and restore it into another empty preview database. Verify counts and representative rows.
- Record screenshots and issues. Do not merge or deploy production until every critical issue is resolved and a separate explicit approval is given.

## Boundaries

The preview is not production. Do not publish legal placeholders, open registrations, enable Pro, activate payment checkout, or expose the preview to league members. Render Free can sleep: GitHub Actions can wake the service with an HTTP request, but the first run may be delayed. Validate cold-start retries in preview; use an always-on service or a hosting plan with native scheduling before relying on strict matchday deadlines.

## Legends daily scheduler

The scheduler workflow is `.github/workflows/legends-daily-scheduler.yml`. Once the workflow is on the repository's default branch, its scheduled trigger runs once per day; before that, use **Actions → FantaHub Legends Daily Scheduler → Run workflow** and select this preview branch for a manual test. It calls the authenticated preview endpoint, which takes a PostgreSQL advisory lock to prevent overlapping runs and invokes the same authenticated Legends match action used by the app. Already-played or not-yet-eligible clubs are skipped; failures are reported in the workflow log. The endpoint returns aggregate counters only, never manager names or individual match details, so public repository logs do not expose private game activity. The scheduler does not change the production service. Until both GitHub secrets and the preview Render environment variable are configured, the workflow safely reports that it is disabled and performs no request.

