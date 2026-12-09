# Goal Updater

Two jobs for the Goal Sheet on ourgoalplan.co.in, running on GitHub Actions so your laptop can stay off:

- **Add goals** (morning): adds the goals listed in `goals.txt`, skipping any already on the sheet.
- **Update goals** (evening): ticks every open goal on the sheet and clicks Update.

Both skip the day (change nothing) when:
- the site reports you as `(Not Working)` for today (leave applied in the system), or
- today's date is listed in `leave.txt`, or
- they can't confirm your work status for any reason.

Both are triggered at exact times by cron-job.org through the GitHub API, because GitHub's own cron schedule is unreliable.

## Files

| File | What it is |
|---|---|
| `add-goals.js` | Adds the day's goals (Playwright) |
| `update-goals.js` | Ticks the day's goals (Playwright) |
| `goals.txt` | The goals to add each day, one per line (max 150 characters each) |
| `leave.txt` | Extra days to skip, e.g. public holidays |
| `.github/workflows/add-goals.yml` | Workflow for adding goals |
| `.github/workflows/update-goals.yml` | Workflow for ticking goals |
| `.env.example` | Template for local testing credentials |

## 1. Test locally

Requires Node.js 18+.

```bash
npm install
npx playwright install chromium
cp .env.example .env        # on Windows: copy .env.example .env
```

Edit `.env` with your login, then try each script as a dry run (a browser window opens; nothing is changed):

```bash
npm run add-dry
```
```
Work status for 2026-12-09: (Working)
Already on the sheet: 1 goal(s).
  ADD    goals
  have   mails
  ...
Dry run: would add 4 goal(s).
```

```bash
npm run dry
```
```
Work status for 2026-12-09: (Working)
Found 5 goal row(s).
  TICK   goals
  ...
Dry run: would tick 5 goal(s).
```

If login fails, check `add-goals-error.png` / `update-goals-error.png` and adjust the selectors in `loginIfNeeded()`.

To test a real tick on one goal:

```bash
node update-goals.js --headed --only="mails"
```

Ticked goals lock on the site, so pick one you have actually done.

## 2. Put it on GitHub

1. Create a **private** repository and push this folder (`.env` is git-ignored and must never be committed).
2. **Settings → Secrets and variables → Actions → New repository secret**, add `GOALPLAN_USER` and `GOALPLAN_PASS`.
3. **Actions → Add goals → Run workflow** with **Dry run** ticked to check it in the cloud.

## 3. Trigger them on time with cron-job.org

### GitHub token (once)

GitHub → profile picture → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:
- Repository access: *Only select repositories* → this repo
- Permissions → Repository → **Actions: Read and write**
- Expiration: the longest offered; set a calendar reminder to renew it.

### Two cron jobs

Create both on cron-job.org (**Create cronjob**). Everything is the same except the URL and the time.

| | Add goals | Update goals |
|---|---|---|
| URL | `https://api.github.com/repos/<you>/<repo>/actions/workflows/add-goals.yml/dispatches` | `https://api.github.com/repos/<you>/<repo>/actions/workflows/update-goals.yml/dispatches` |
| Schedule | Mon–Fri, 09:30 | Mon–Fri, 18:30 |

Common settings for both:
- **Notify me when:** execution fails
- **Advanced → Time zone:** `Asia/Kolkata`
- **Advanced → Request method:** `POST`
- **Advanced → Headers:**

  | Key | Value |
  |---|---|
  | `Authorization` | `Bearer <your token>` |
  | `Accept` | `application/vnd.github+json` |
  | `X-GitHub-Api-Version` | `2022-11-28` |
  | `Content-Type` | `application/json` |
- **Advanced → Request body:** `{"ref":"main"}`

A successful call shows status **204** in the job's History, and a run labelled *Manually run* appears in the Actions tab. **401** = bad or expired token, **404** = wrong URL or token has no access to the repo, **422** = bad request body.

"Test run" on cron-job.org does a real run. Testing the add job is harmless (goals already on the sheet are skipped); testing the update job ticks everything.

## 4. Daily use

- **Change the daily goals:** edit `goals.txt` (on github.com or the GitHub app).
- **Leave:** apply it in the goal system as usual; both scripts see `(Not Working)` and skip.
- **Public holidays:** add them to `leave.txt`:
  ```
  2026-12-25
  2026-12-29..2027-01-02
  ```
- **Pause:** disable the job on cron-job.org (or Actions → workflow → ⋯ → Disable workflow).
- **Failures:** cron-job.org emails you if the trigger fails; GitHub emails you if the run fails, and the run page has a screenshot artifact.

## Commands

| Command | What it does |
|---|---|
| `npm run add-dry` | Visible browser, lists goals it would add, changes nothing |
| `npm run add` | Adds goals, headless |
| `npm run dry` | Visible browser, lists goals it would tick, changes nothing |
| `npm run headed` | Ticks goals in a visible browser |
| `npm start` | Ticks goals, headless |
| `node update-goals.js --headed --only="goal text"` | Ticks just one goal |

## Settings in `update-goals.js`

- `TICK_ALL = true` ticks every open goal. Set to `false` to tick only the goals listed in `AUTO_TICK`.

## Notes

- Goals added after the evening run stay unticked; ticked goals lock on the site.
- If the site only opens on the office network/VPN, GitHub's servers can't reach it.
- Make sure your company is fine with your password being stored as a GitHub secret.
