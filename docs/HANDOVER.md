# Handover: start here (state on 2026-10-15)

For a developer joining the project. Rules and decisions are in `CLAUDE.md`. The plan and every owner request are in
`docs/PLAN.md`. The code layout is in `docs/CODEMAP.md`. This file covers only the current state and how to work alongside
the existing flow.

## Where things stand

- Everything built so far is merged into the default branch `claude/intelligent-heisenberg-g9e81o` and is live at
  https://spamanagement.co:
  - phases P1–P3;
  - the spa dashboard redesign;
  - owner requests R1–R40, except R22 (paused), R27 (not building), R31 (planned), R34 (on hold) and the held Google fixes below;
  - fix backlog F1–F32.
- The last release is PR #67 (R40: console "Reset spa data" + an AI test date fix), live 2026-11-01; before it PR #65
  (R39 delete booking + Next 16.4.3 security updates) and PR #63 (R38 international client phones).
- Production runs `deploy/green`: the last commit of the default branch whose CI passed. It catches up with the default
  branch about half an hour after each merge (see "How a change reaches production").
- All older feature branches were squash-merged and released. The only unmerged work is the branches below, plus
  open Dependabot PRs #39 (GitHub Actions), #40 (npm minor/patch) and #41 (TypeScript 5.9 → 7.0: risky, test before
  merging), and the old initial PR #1 into `main`, which can be closed.

## Work on GitHub that is not merged

| Branch | What it is | Status | Before merging |
| --- | --- | --- | --- |
| `claude/held-google-fixes-review-replies` | R29 Google Business Profile setup fixes: shared Google account, one spa per location, 30-day review cache, reconnect after the OAuth client changes, privacy wording. Also "Review replies" dropped for now: the dashboard Reviews page shows "Coming soon" (owner 2026-10-13). | Built and reviewed, **held until the owner approves the privacy wording**. | Merge the default branch in. Then delete the branch's own migrations 0057/0058 (SQL files + `meta/*_snapshot.json` + their `_journal.json` entries) and run `pnpm db:generate` again, because the default branch already has 0057–0060. Never renumber migrations by hand (PLAN §14.8 "Migration order"). |
| `claude/laughing-faraday-fjgrsu` | R36 dashboard home: Today's bookings & sales (replaces Up next), From the website card, CRM pop-up with a chime for website bookings / enquiries (PLAN §14.8 R36 "as built"). | **Merged + live** 2026-10-21 (PR #60, 788e0c0); the branch restarts from the default branch. | The new Thai strings need native review. |
| `claude/laughing-faraday-fjgrsu` | R37 worker outage fix (worker crash-looped 2026-10-11..21): bundle fix, CI worker start check, update.sh worker health + rollback, console "As of" rows, billing 1-day hold after an outage (PLAN §14.8 R37). | **Merged + live** 2026-10-22 (PR #62, 6401dc4). | Confirm the worker beats in console Server health; the first billing run after it is held (by design). |
| `claude/laughing-faraday-fjgrsu` | R38 international client phones: core `toClientE164` + `phoneDisplay`, every customer phone input (incl. website enquiries), masks/prefill/merge/export fixes (PLAN §14.8 R38). | **Merged + live** 2026-10-22 (PR #63, db62c51). | New Thai/Arabic strings need native review. |
| `claude/laughing-faraday-fjgrsu` | R39 delete booking: Delete in the calendar booking panel and on the booking page for owners, managers and reception; only bookings with no payment, package use or commission (PLAN §14.8 R39). | **Merged + live** 2026-10-31 (PR #65, 11f09a4). | New Thai strings need native review. |
| `claude/paused-r22-console-arabic` | R22: super-admin console in Arabic. An unfinished foundation. | **Paused by the owner** 2026-10-10 ("console keep english for now"). | Don't merge. Restart from it only if the owner asks. |

## Open items

**Waiting for an owner decision (don't build before the owner says "go"):**
- **Google branch:** approve the privacy wording on the branch above, then release it.
- **R32 cancelled bookings:** how cancelled bookings count on the daily sheet. The owner said "ask me later". Today they are
  not on the sheet and not sales.
- **Confirm three R32 rules:**
  - a walk-in's own-client flag is fixed at start;
  - a session left unpaid on a closed day can be finished only by an owner or manager;
  - status changes on a closed day are locked only when they reverse commission.
- **R31 Sales & Marketing + AI sales agent** (PLAN §14.8): planned; building starts only when the owner approves the plan.
- **Optional "AI key" card** in Console → Settings, so the AI key (`ARK_API_KEY`) is set like the Google/Meta keys (~1.5 h).

**Owner setup (no code):**
- **Stripe (R49, PR #86 merged 2026-12-26):** once it is live, create a restricted key in Stripe (Developers → API keys,
  Checkout Sessions: Write) for the Lia97 FZE LLC account and paste it in Console → Settings → Stripe. Never in chat or git.
- **Lia97 FZE LLC (R48):** Console → Settings → Company shows the seller on app invoices: legal name Lia97 FZE LLC,
  address RAKEZ, Ras Al Khaimah, UAE. Meta (Business Verification, both apps) and Google (Cloud project, OAuth
  consent screen) are verified under the owner's other business **ads-wise.com** (owner 2026-11-15), not Lia97.
- **Be Relax data reset (R40):** only when the owner says so (warn Be Relax first): Console → Spas → BE RELAX → "Reset spa data".
- **Google and Meta keys:** enter the platform keys in Console → Settings, on the Google card and the Meta card
  (`docs/INTEGRATIONS.md`). Until then spas see "Not configured yet" instead of the Connect buttons.
- **AI key:** add `ARK_API_KEY` to the server secrets (`deploy/droplet/README.md` → "Secrets without SSH"). This needs the
  droplet's `/opt/spa/secrets.key`, and the new file must keep every key the current one holds. AI is a Premium feature.
- **BE RELAX:**
  - v2.8 is live; upload design v2.9 (R35: h1, 20% offer bar, big WhatsApp): Console → Site templates → its row →
    Upload new version → Roll out (`docs/design/be-relax-site/`), then Claude sets the Arabic h1 (txt-14) and the
    welcome line (`journey[welcome].eyebrow` = "{hours}") as drafts; offer end date `offer.ends` = roll-out day + 30;
  - set the one WhatsApp number 056 187 5596 (Settings → Profile); publish the home + services drafts (R35 texts);
  - publish the title/description draft (Console → Websites → BE RELAX), paste its Google Business + Instagram links
    in the Profile links card, and import the Search Console 404 list in Redirects (R33);
  - in the spa's Settings → Profile → Daily sales sheet, enter the 4 phone lines;
  - rename the 11 staff currently called "Therapist".
- **Native review:** the new Thai strings (list in PLAN §14.8, R32 and R36 entries), plus four in `th/settings.ts`
  `integrations` (2026-10-16 Settings text fix: `gbp.notConfigured`, `ig.notConfigured`, `ig.metaHelp`, `fb.notConfigured`).

## Access a new developer needs (the owner gives these privately, never in git or chat)

- **GitHub:** collaborator on `chordsnstrings/massage-parlour-saas` (repo Settings → Collaborators).
- **Production super-admin login** (only if needed):
  1. Add the email to `PLATFORM_ADMIN_EMAILS` in `deploy/droplet/compose.yml`, in both places (the shared env and the
     `migrate` service). A merge to the default branch deploys it.
  2. Create the login at `https://admin.spamanagement.co/join`.
  3. Verify the email, then enrol 2FA.
- **Server secrets** (only for changing production secrets): the server key `/opt/spa/secrets.key` decrypts
  `deploy/droplet/secrets.env.enc` (steps in `deploy/droplet/README.md`). SSH to the droplet is through the owner's
  DigitalOcean account.
- **Deploy status:** `https://spamanagement.co/_status/deploy.json` (basic auth user `ops`).

## How a change reaches production

1. Branch from the latest default branch: `git fetch origin && git checkout -b my-change origin/claude/intelligent-heisenberg-g9e81o`.
2. Code, then run the checks: `pnpm lint`, `pnpm typecheck`, `pnpm test` and the Playwright spec for the touched flow.
   After a schema edit, run `pnpm db:generate`. CI's `guards` job fails when a schema change has no migration.
3. Open a pull request into `claude/intelligent-heisenberg-g9e81o`. CI runs lint, typecheck, unit/DB tests, build and the
   full e2e suite. It takes about 25–30 min on Chrome for Testing 153, with a 50-min limit.
4. Squash-merge when CI is green. CI runs again on the merged commit, and when it passes the `promote` job moves
   `deploy/green` there (forward only; a red push never deploys). The droplet checks `deploy/green` every 2 minutes,
   rebuilds and runs migrations first. A merge is live about half an hour later.
5. Confirm at https://spamanagement.co/api/health, which shows the release commit.

Never push code straight to the default branch, never force-push it, and never move `deploy/green` by hand.
**Docs-only commits** (Markdown under `docs/`, `CLAUDE.md`, `README.md`) may go straight to the default branch. The owner
allowed this on 2026-10-16 for both the partner and the owner's Claude session. Pull first and push as a fast-forward,
never with force. Anything else, config included, goes through a PR. CI runs and the commit deploys like any other push.

## Working alongside Claude

- The partner's Claude session works on its own session branch, `claude/youthful-cannon-apb1vb` (owner 2026-10-16), and
  opens one PR at a time from it.
  - After that PR is squash-merged, restart the branch from the latest default branch before the next task:
    `git fetch origin claude/intelligent-heisenberg-g9e81o && git checkout -B claude/youthful-cannon-apb1vb origin/claude/intelligent-heisenberg-g9e81o`,
    then `git push --force-with-lease`. Only do this when the branch holds nothing but already-merged work.
  - For two tasks at once, start a second session, which gets its own branch.
- Claude works on `claude/laughing-faraday-fjgrsu` and releases through PRs from it. Before starting, tell the owner which
  area you take, so two people don't edit the same files at once. Pull the default branch often.
- **Migrations are numbered in order** (`packages/db/drizzle`). If two open PRs both add one, whoever merges second
  merges the default branch in, deletes their own migration and regenerates it with `pnpm db:generate`.
  - Never hand-renumber. Older `when` timestamps make `runMigrations` refuse to run, and the production migrate fails.
- **Dashboard text** is EN + TH only, through `@spa/core/i18n` keys. Tenant websites are EN + AR. The console is English.
  New Thai/Arabic text needs native review by the owner's team.
- **Shared test database:** DB unit tests and e2e both use and reset `spa_test`. Don't run both at once.
- **Docs in the same PR:** record decisions and changed structure in `CLAUDE.md` / `docs/PLAN.md` / `docs/CODEMAP.md`.
- **Owner rules** that come up most (full list in `CLAUDE.md`):
  - ask the owner before coding a new feature (owner 2026-10-15);
  - customer messages are WhatsApp click-to-send only;
  - payments are recorded, never processed;
  - the only email address is ask@spamanagement.co;
  - uploaded HTML designs render exactly as built.

## What is in the repo besides the code

- `docs/billing/`: client invoices issued by hand (Be Relax SM-INV-2026-013 setup paid, dated 9 Oct 2026; 014 November not paid, dated 1 Nov 2026; next no. SM-INV-2026-015), the
  owner's invoice rules, the editable Word templates and the HTML/PDF sources (README there).

- `docs/design/be-relax-site/`: the BE RELAX website design versions (v2.7 live, v2.8 next) and the 2026-10-14 QA report.
- `docs/manuals/`: Markdown sources of the four owner's manuals (Platform EN/AR, Spa EN/TH) and the scripts that
  typeset them. The PDFs (16–27 MB each) and the 234 screenshots (58 MB) are not in git; the owner has the PDFs.

## Not in git (by design)

- **Production data:** spas, bookings, sales, uploaded designs, photos and files are in Postgres and file storage on the
  droplet. Backups are covered in `deploy/droplet/README.md`.
- **Secrets:** they live in the droplet's environment and the encrypted `deploy/droplet/secrets.env.enc`. Local
  development uses `.env` copied from `.env.example`.
