// add-goals.js
// Adds the day's goals (from goals.txt) on ourgoalplan.co.in.
// Goals already on today's sheet are skipped, so it is safe to run twice.
//
// Run:
//   npm run add-dry   # visible browser, shows what it would add, changes nothing
//   npm run add       # real run (headless)

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const GOAL_URL = 'https://ourgoalplan.co.in/GoalSheet.aspx';
const MAX_GOAL_LENGTH = 150; // the site's limit per goal

const dryRun = process.argv.includes('--dry-run');
const headed = process.argv.includes('--headed');

// Today's date in IST as YYYY-MM-DD (GitHub runners are on UTC)
function todayIST() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

// goals.txt: one goal per line, # comments and blank lines ignored
function readGoalList() {
  const file = path.join(__dirname, 'goals.txt');
  if (!fs.existsSync(file)) throw new Error('goals.txt not found');
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map(l => l.replace(/#.*/, '').trim())
    .filter(Boolean);
}

// Same leave.txt rules as update-goals.js
function isOnLeaveToday() {
  const file = path.join(__dirname, 'leave.txt');
  if (!fs.existsSync(file)) return false;
  const today = todayIST();
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .map(l => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .some(line => {
      const [from, to = from] = line.split('..').map(s => s.trim());
      return today >= from && today <= to;
    });
}

async function loginIfNeeded(page) {
  if (page.url().includes('GoalSheet.aspx')) return;

  const user = process.env.GOALPLAN_USER;
  const pass = process.env.GOALPLAN_PASS;
  if (!user || !pass) throw new Error('Set GOALPLAN_USER and GOALPLAN_PASS in .env');

  await page.locator('input[type=text], input[type=email]').first().fill(user);
  const pw = page.locator('input[type=password]').first();
  await pw.fill(pass);
  await Promise.all([page.waitForLoadState('networkidle'), pw.press('Enter')]);

  if (!page.url().includes('GoalSheet.aspx')) {
    await page.goto(GOAL_URL, { waitUntil: 'networkidle' });
  }
  if (!page.url().includes('GoalSheet.aspx')) {
    throw new Error('Login failed, still at ' + page.url());
  }
}

// Returns true only on a clear "(Working)" answer from the site.
async function isWorkingToday(page) {
  const dtGoalDate = todayIST();
  try {
    const res = await page.evaluate(async body => {
      const r = await fetch('/GoalSheet.aspx/GetAbsentAndWFMStatus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      });
      return r.ok ? await r.json() : null;
    }, { userName: process.env.GOALPLAN_USER, dtGoalDate });

    const status = res && res.d && res.d.WorkingStatus;
    console.log(`Work status for ${dtGoalDate}: ${status || 'unknown'}`);
    return typeof status === 'string' && status.trim().toLowerCase() === '(working)';
  } catch (err) {
    console.log('Could not read work status:', err.message);
    return false;
  }
}

// Goal texts currently on the sheet (lower-cased)
async function currentGoals(page) {
  const rows = page
    .locator('tr')
    .filter({ has: page.locator('[placeholder="Add note"]') })
    .filter({ hasNot: page.locator('tr') });
  const n = await rows.count();
  const goals = [];
  for (let i = 0; i < n; i++) {
    goals.push((await rows.nth(i).locator('td').nth(1).innerText()).trim().toLowerCase());
  }
  return goals;
}

(async () => {
  if (isOnLeaveToday()) {
    console.log('On leave today (leave.txt), skipping.');
    return;
  }

  const wanted = readGoalList();
  const tooLong = wanted.filter(g => g.length > MAX_GOAL_LENGTH);
  if (tooLong.length) {
    throw new Error(`Goals longer than ${MAX_GOAL_LENGTH} characters: ${tooLong.join(' | ')}`);
  }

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

    // The goals grid may be empty early in the day, so don't wait for rows.
    const addButton = page.getByRole('button', { name: 'Add Goal', exact: true });
    await addButton.waitFor();

    const existing = await currentGoals(page);
    console.log(`Already on the sheet: ${existing.length} goal(s).`);

    const toAdd = wanted.filter(g => !existing.includes(g.toLowerCase()));
    for (const g of wanted) {
      console.log(`  ${toAdd.includes(g) ? 'ADD ' : 'have'}   ${g}`);
    }

    if (toAdd.length === 0) {
      console.log('Nothing to add.');
      return;
    }
    if (dryRun) {
      console.log(`Dry run: would add ${toAdd.length} goal(s).`);
      return;
    }

    // The "Add Goal" box is the first textarea on the page (the second is
    // "Comments for the day"). One goal per line; the site splits them.
    const box = page.locator('textarea').first();
    await box.fill(toAdd.join('\n'));
    await addButton.click();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2000); // let the grid re-render

    const after = await currentGoals(page);
    const missing = toAdd.filter(g => !after.includes(g.toLowerCase()));
    if (missing.length) {
      throw new Error(`These goals did not appear on the sheet: ${missing.join(' | ')}`);
    }
    console.log(`Added ${toAdd.length} goal(s).`);
  } catch (err) {
    await page.screenshot({ path: 'add-goals-error.png', fullPage: true });
    console.error('Failed:', err.message, '(screenshot: add-goals-error.png)');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch(err => {
  console.error('Failed:', err.message);
  process.exitCode = 1;
});
