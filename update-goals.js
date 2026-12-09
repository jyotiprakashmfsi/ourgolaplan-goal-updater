// update-goals.js
// Ticks open goals on ourgoalplan.co.in (all of them, or a chosen list) and clicks Update.
//
// Setup: see README.md
//
// Run:
//   npm run dry      # shows what it would tick, changes nothing (visible browser)
//   npm start        # real run (headless)
//   node update-goals.js --headed --only="client call"   # real run, ticks just that goal

require('dotenv').config();
const { chromium } = require('playwright');

const GOAL_URL = 'https://ourgoalplan.co.in/GoalSheet.aspx';

// true  = tick every open goal on today's sheet
// false = tick only the goals listed in AUTO_TICK
const TICK_ALL = true;

// Used only when TICK_ALL is false. Exact match, case-insensitive.
const AUTO_TICK = ['scrum', 'mails'];

// Today's date in IST as YYYY-MM-DD (GitHub runners are on UTC)
function todayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// Asks the site whether you're marked working today.
// Returns true only on a clear "(Working)" answer; any error counts as not working,
// so the script never ticks goals when it can't confirm.
async function isWorkingToday(page) {
  const userName = process.env.GOALPLAN_USER;
  const dtGoalDate = todayIST();
  try {
    const res = await page.evaluate(async body => {
      const r = await fetch('/GoalSheet.aspx/GetAbsentAndWFMStatus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      });
      return { ok: r.ok, json: r.ok ? await r.json() : null };
    }, { userName, dtGoalDate });

    const status = res.json && res.json.d && res.json.d.WorkingStatus;
    console.log(`Work status for ${dtGoalDate}: ${status || 'unknown'}`);
    return typeof status === 'string' && status.trim().toLowerCase() === '(working)';
  } catch (err) {
    console.log('Could not read work status:', err.message);
    return false;
  }
}

// Leave / holiday dates live in leave.txt next to this script, one per line:
//   2026-12-25                 single day
//   2026-12-29..2027-01-02     range (inclusive)
//   # comments are ignored
function isOnLeaveToday() {
  const fs = require('fs');
  const path = require('path');
  const file = path.join(__dirname, 'leave.txt');
  if (!fs.existsSync(file)) return false;

  const today = todayIST();
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map(l => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .some(line => {
      const [from, to = from] = line.split('..').map(s => s.trim());
      return today >= from && today <= to; // string compare works for YYYY-MM-DD
    });
}

// GitHub can start scheduled runs late. If a late-night run slips past
// midnight IST, the site would show the NEXT day's sheet, so skip instead.
const istHour = Number(
  new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false })
) % 24;
if (istHour < 6) {
  console.log(`It's past midnight IST (hour ${istHour}), skipping so tomorrow's goals aren't ticked.`);
  process.exit(0);
}

if (isOnLeaveToday()) {
  console.log('On leave today (leave.txt), skipping.');
  process.exit(0);
}

const dryRun = process.argv.includes('--dry-run');
const headed = process.argv.includes('--headed');

async function loginIfNeeded(page) {
  if (page.url().includes('GoalSheet.aspx')) return;

  const user = process.env.GOALPLAN_USER;
  const pass = process.env.GOALPLAN_PASS;
  if (!user || !pass) throw new Error('Set GOALPLAN_USER and GOALPLAN_PASS in .env');

  // Generic login form: first text/email box + password box, then Enter.
  // If your login page differs, adjust these selectors.
  await page.locator('input[type=text], input[type=email]').first().fill(user);
  const pw = page.locator('input[type=password]').first();
  await pw.fill(pass);
  await Promise.all([
    page.waitForLoadState('networkidle'),
    pw.press('Enter'),
  ]);

  if (!page.url().includes('GoalSheet.aspx')) {
    await page.goto(GOAL_URL, { waitUntil: 'networkidle' });
  }
  if (!page.url().includes('GoalSheet.aspx')) {
    throw new Error('Login failed, still at ' + page.url());
  }
}

(async () => {
  const browser = await chromium.launch({ headless: !headed });
  const page = await browser.newPage();
  page.on('dialog', async d => {
    console.log('Dialog:', d.message());
    await d.accept();
  });

  try {
    await page.goto(GOAL_URL, { waitUntil: 'networkidle' });
    await loginIfNeeded(page);

    if (!(await isWorkingToday(page))) {
      console.log('Not marked as working today, skipping.');
      return;
    }

    // Goal rows = innermost <tr> elements that contain a notes box ("Add note").
    const noteBox = '[placeholder="Add note"]';
    await page.locator(noteBox).first().waitFor({ timeout: 30000 });
    const rows = page
      .locator('tr')
      .filter({ has: page.locator(noteBox) })
      .filter({ hasNot: page.locator('tr') });

    // --only="client call" ticks just that one goal (for testing)
    const onlyArg = process.argv.find(a => a.startsWith('--only='));
    const only = onlyArg ? onlyArg.slice('--only='.length).trim().toLowerCase() : null;

    const wanted = AUTO_TICK.map(s => s.trim().toLowerCase());
    const n = await rows.count();
    console.log(`Found ${n} goal row(s).`);
    let changed = 0;

    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const cells = row.locator('td');
      if ((await cells.count()) < 2) continue;

      const cb = cells.first().locator('input[type=checkbox]');
      if ((await cb.count()) === 0) continue;

      const goal = (await cells.nth(1).innerText()).trim();
      const done = (await cb.isChecked()) || (await cb.isDisabled());

      const selected = only
        ? goal.toLowerCase() === only
        : TICK_ALL || wanted.includes(goal.toLowerCase());
      if (!selected) {
        console.log(`  skip   ${goal}${done ? ' (already done)' : ''}`);
        continue;
      }
      if (done) {
        console.log(`  done   ${goal}`);
        continue;
      }
      console.log(`  TICK   ${goal}`);
      if (!dryRun) await cb.check();
      changed++;
    }

    if (changed === 0) {
      if (only) console.log(`No open goal named "${only}" found.`);
      console.log('Nothing to update.');
    } else if (dryRun) {
      console.log(`Dry run: would tick ${changed} goal(s).`);
    } else {
      await Promise.all([
        page.waitForResponse(r => r.url().includes('UpdateGoals') && r.status() === 200),
        page.getByRole('button', { name: 'Update', exact: true }).click(),
      ]);
      console.log(`Updated ${changed} goal(s).`);
    }
  } catch (err) {
    await page.screenshot({ path: 'update-goals-error.png', fullPage: true });
    console.error('Failed:', err.message, '(screenshot: update-goals-error.png)');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
