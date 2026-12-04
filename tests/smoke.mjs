// Life Tracker test robot. GitHub runs this after every publish (see .github/workflows/tests.yml).
// It opens the app on a phone-sized screen in test mode (localhost = this browser only, never real data)
// and clicks through the main features. Any failed check or app error fails the run.
import { chromium } from 'playwright';

const BASE = process.env.APP_URL ?? 'http://localhost:8765';
const KEY = 'life-tracker-local-v1';
const DAY = 864e5;
const results = [];
const appErrors = [];

// CHROMIUM_PATH: optional, to use a browser already on this computer instead of Playwright's download.
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true, serviceWorkers: 'block' });
const page = await context.newPage();
page.on('pageerror', (e) => appErrors.push(`page error: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/vibrate|favicon|Failed to load resource/i.test(m.text())) appErrors.push(`console: ${m.text()}`); });

/**
 * A page whose clock is fixed at `time` (for things that only show on some weekdays). It gets its own
 * browser context, because a fixed clock applies to every page in a context. Close it with closeDated(p).
 */
async function datedPage(time) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => appErrors.push(`page error: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/vibrate|favicon|Failed to load resource/i.test(m.text())) appErrors.push(`console: ${m.text()}`); });
  await p.clock.setFixedTime(time);
  return p;
}

const sleep = (ms) => page.waitForTimeout(ms);
async function check(name, fn) {
  try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name, e.message.split('\n')[0]]); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }
/** Puts sample data in the app (test mode) and opens a screen. */
async function seed(data, hash = '#today', p = page) {
  await p.goto(`${BASE}/`);
  await p.evaluate(([k, d]) => { localStorage.clear(); localStorage.setItem(k, JSON.stringify(d)); }, [KEY, data]);
  await p.goto(`${BASE}/?t=${Date.now()}${hash}`);
  await p.waitForSelector('nav[aria-label="Sections"], .tabbar', { timeout: 15000 });
  await p.waitForTimeout(600);
}
/** Runs an app action the way a tap on a button with data-action would. */
async function act(action, dataset = {}) {
  await page.evaluate(([a, ds]) => {
    const b = document.createElement('button');
    b.dataset.action = a;
    Object.entries(ds).forEach(([k, v]) => { b.dataset[k] = v; });
    b.style.display = 'none';
    document.body.append(b); b.click(); b.remove();
  }, [action, dataset]);
  await sleep(500);
}
const now = Date.now();
const ex = (name, muscle, sets, extra = {}) => ({ name, muscle, ...extra, sets: sets.map(([kg, reps, warm]) => ({ kg, reps, ...(warm ? { warm: true } : {}) })) });
const done = (id, daysAgo, exercises, extra = {}) => ({ id, at: now - daysAgo * DAY, type: 'Gym', status: 'done', muscles: ['Chest'], minutes: 50, intensity: 'Medium', calories: 0, steps: 0, notes: '', exercises, ...extra });
const live = (exercises) => ({ id: 'live', at: now - 600000, type: 'Gym', status: 'active', muscles: ['Chest'], minutes: 0, intensity: 'Medium', calories: 0, steps: 0, notes: '', exercises });

// ---------------------------------------------------------------- every screen opens
await check('Every tab opens', async () => {
  await seed({ workouts: [done('w1', 1, [ex('Bench press', 'Chest', [[60, 8]])])], settings: {} });
  for (const h of ['#today', '#train', '#plan', '#money', '#goals']) {
    await page.evaluate((x) => { location.hash = x; }, h);
    await sleep(500);
    const text = await page.locator('main').innerText();
    expect(text.length > 50, `${h} looks empty`);
  }
});

// ---------------------------------------------------------------- logging, warm-ups, plates, sets count
await check('Log sets, warm-up, plate math, working-set count', async () => {
  await seed({ workouts: [live([ex('Bench press', 'Chest', [])])], settings: {} }, '#session');
  const card = page.locator('.ex-card[data-ex="0"]');
  await card.locator('input[data-f=kg]').fill('70');
  expect((await card.locator('[data-plates]').innerText()).includes('Per side: 25'), 'plate math for 70 kg');
  await card.locator('input[data-f=kg]').fill('40');
  await card.locator('input[data-f=reps]').fill('10');
  await card.locator('[data-action="session-log"]').click(); await sleep(400);
  await card.locator('[data-action="session-warm"][data-j="0"]').click(); await sleep(400);
  await card.locator('input[data-f=kg]').fill('60');
  await card.locator('input[data-f=reps]').fill('8');
  await card.locator('[data-action="session-log"]').click(); await sleep(400);
  const rows = await card.locator('.set-row').allInnerTexts();
  expect(rows[0].includes('W') && /warm-up/i.test(rows[0]), 'first set shows as warm-up');
  const stats = (await page.locator('.stats .stat').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '));
  expect(stats.some((s) => /^1 Sets/.test(s)), `sets stat should be 1 (got ${stats.join(' | ')})`);
  expect(stats.some((s) => /^480 Volume/.test(s)), 'volume leaves out the warm-up');
});

// ---------------------------------------------------------------- timed sets
await check('Timed set with the stopwatch', async () => {
  await seed({ workouts: [live([ex('Plank', 'Abs', [])])], settings: {} }, '#session');
  const card = page.locator('.ex-card[data-ex="0"]');
  expect((await card.locator('.num-field').last().innerText()).toLowerCase().includes('seconds'), 'plank logs seconds');
  await card.locator('[data-action="session-timer"]').click(); await sleep(2200);
  await card.locator('[data-action="session-timer"]').click(); await sleep(400);
  const secs = Number(await card.locator('input[data-f=reps]').inputValue());
  expect(secs >= 2 && secs <= 3, `stopwatch filled ${secs} s`);
});

// ---------------------------------------------------------------- supersets and progression
await check('Superset jump and progression suggestion', async () => {
  await seed({ workouts: [
    done('w1', 2, [ex('Incline machine press', 'Chest', [[40, 12], [40, 12], [45, 12]])]),
    live([ex('Incline machine press', 'Chest', [], { link: true }), ex('Tricep pushdown', 'Triceps', [])]),
  ], settings: {} }, '#session');
  const chip = await page.locator('.ex-card[data-ex="0"] .prog-chip').innerText();
  expect(chip.includes('Try 42.5 kg'), `progression chip: ${chip}`);
  await page.locator('.ex-card[data-ex="0"] .prog-chip').click(); await sleep(300);
  await page.locator('.ex-card[data-ex="0"] [data-action="session-log"]').click(); await sleep(700);
  expect(await page.locator('.ex-card[data-ex="1"].ss-next').count() === 1, 'jumped to the superset partner');
});

// ---------------------------------------------------------------- discard guard + undo
await check('Discard needs a real tap and can be undone', async () => {
  await seed({ workouts: [live([ex('Bench press', 'Chest', [[60, 8]])])], settings: {} }, '#session');
  await page.locator('[data-action="session-discard"]').click(); await sleep(150);
  await page.locator('#confirm-root [data-cf="yes"]').click({ force: true }); await sleep(300);
  let left = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).workouts.length, KEY);
  expect(left === 1, 'a double tap must not discard');
  await sleep(600);
  await page.locator('#confirm-root [data-cf="yes"]').click(); await sleep(600);
  left = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).workouts.length, KEY);
  expect(left === 0, 'discarded after a real tap');
  await page.locator('#toast .toast-undo').click(); await sleep(600);
  left = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).workouts.length, KEY);
  expect(left === 1, 'undo brings it back');
});

// ---------------------------------------------------------------- detailed muscles
await check('Detailed muscle map (incline → upper chest)', async () => {
  await seed({ workouts: [done('w1', 0.1, [ex('Incline dumbbell press', 'Chest', [[24, 10], [24, 10], [24, 10], [24, 10]]), ex('Lateral raise', 'Shoulders', [[8, 15], [8, 15]])])], settings: {} }, '#train');
  await page.locator('[data-action="map-mode"][data-t="fatigue"]').first().click(); await sleep(1500);
  const text = await page.locator('.bm-fig').first().locator('xpath=ancestor::section[1]').innerText();
  expect(text.includes('Upper chest') && text.includes('Side delts'), 'upper chest and side delts listed');
  expect(!/Mid & lower chest\s+\d+%/.test(text), 'lower chest should stay fresh');
});

// ---------------------------------------------------------------- plan: save a workout as a routine without duplicates
await check('Save a past workout as a routine, once', async () => {
  await seed({ workouts: [done('w1', 9, [ex('Bench press', 'Chest', [[60, 12], [60, 10], [60, 8]])])], settings: {} }, '#train');
  await act('workout-open', { id: 'w1' });
  await act('workout-to-routine', { id: 'w1' });
  await page.locator('#sheet-root input[name=day][value="0"]').check({ force: true });
  await page.locator('#sheet-root button[type=submit]').first().click(); await sleep(600);
  await act('workout-open', { id: 'w1' });
  const label = await page.locator('#sheet-root [data-action="workout-to-routine"]').innerText();
  const d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.routines.length === 1 && /Routine:/.test(label), 'one routine, and the workout now points to it');
  expect(JSON.stringify(d.routines[0].exercises[0].repsList) === '[12,10,8]', 'reps per set copied');
});

// ---------------------------------------------------------------- backup restore
await check('Restore adds only what is missing', async () => {
  await seed({ workouts: [done('keep', 1, [ex('Bench press', 'Chest', [[60, 8]])], { notes: 'mine' })], settings: { budget: 15000 } });
  const backup = { exportedAt: new Date().toISOString(), settings: { budget: 99999, weightGoal: 70 }, workouts: [done('keep', 1, [], { notes: 'old copy' }), done('lost', 3, [ex('Squat', 'Legs', [[80, 8]])])], expenses: [{ id: 'x1', at: now, amount: 250, category: 'Food', payment: 'UPI', note: '' }] };
  await page.evaluate((b) => {
    const file = new File([JSON.stringify(b)], 'backup.json', { type: 'application/json' });
    const orig = document.createElement.bind(document);
    document.createElement = (t, o) => { const el = orig(t, o); if (t === 'input') { el.click = () => { const dt = new DataTransfer(); dt.items.add(file); el.files = dt.files; el.dispatchEvent(new Event('change')); }; document.createElement = orig; } return el; };
  }, backup);
  await act('import');
  await sleep(600);
  await page.locator('#confirm-root [data-cf="yes"]').click(); await sleep(900);
  const d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.workouts.length === 2 && d.workouts.find((w) => w.id === 'keep').notes === 'mine', 'kept my workout, added the lost one');
  expect(d.expenses.length === 1 && d.settings.budget === 15000 && d.settings.weightGoal === 70, 'expense added, my budget kept');
});

// ---------------------------------------------------------------- recovery message matches the score
await check('Recovery: high score with a high-load warning reads consistently', async () => {
  const sets = (n) => Array.from({ length: n }, () => [60, 8]);
  await seed({ workouts: [done('a', 9, [ex('Bench press', 'Chest', sets(10))]), done('b', 16, [ex('Bench press', 'Chest', sets(10))]),
    done('c', 23, [ex('Bench press', 'Chest', sets(10))]), done('d', 30, [ex('Bench press', 'Chest', sets(10))]), done('e', 5, [ex('Bench press', 'Chest', sets(18))])], settings: {} });
  const text = (await page.locator('main section').first().innerText()).replace(/\s+/g, ' ');
  expect(/Ready to push/.test(text) && /Recovered overall, but training load/.test(text), `got: ${text.slice(0, 160)}`);
});

// ---------------------------------------------------------------- plan shows runs and walks
await check('Plan shows a run on a day with no routine', async () => {
  const mon = new Date(); const dow = (mon.getDay() + 6) % 7; mon.setDate(mon.getDate() - dow); mon.setHours(7, 0, 0, 0);
  const runAt = dow === 0 ? now - 60000 : mon.getTime();
  await seed({ workouts: [{ id: 'run', at: runAt, type: 'Run', status: 'done', minutes: 30, intensity: 'Medium', calories: 0, steps: 0, notes: '' }], settings: {} }, '#plan');
  await page.locator('[data-action="plan-tab"][data-t="schedule"]').click(); await sleep(400);
  const day0 = await page.locator('.plan-day').nth(dow === 0 ? 0 : 0).innerText();
  expect(/Run · 30 min/.test(day0), `Monday row: ${day0.replace(/\s+/g, ' ')}`);
});

// ---------------------------------------------------------------- weekly review (Monday to Wednesday)
await check('Weekly review on Monday: plan done, PR, short muscles, sleep; hides when dismissed', async () => {
  const mon = new Date(2026, 10, 30, 10, 0).getTime(); // Monday 30 Nov 2026, 10 am
  const at = (daysBefore) => mon - daysBefore * DAY;
  const w = (id, t, exercises) => ({ ...done(id, 0, exercises), at: t });
  const push = { id: 'push', name: 'Push', createdAt: 1, exercises: [{ name: 'Incline dumbbell press', muscle: 'Chest', sets: 3, reps: 10 }, { name: 'Lateral raise', muscle: 'Shoulders', sets: 3, reps: 15 }] };
  const data = {
    routines: [push], settings: { plan: { days: ['push', null, null, 'push', null, null, null] } },
    workouts: [
      w('old', at(10), [ex('Bench press', 'Chest', [[60, 8], [60, 8]])]),
      w('a', at(6), [ex('Incline dumbbell press', 'Chest', [[24, 10], [24, 10]]), ex('Bench press', 'Chest', [[65, 6]])]),
      w('b', at(3), [ex('Incline dumbbell press', 'Chest', [[24, 10], [24, 10]]), ex('Lateral raise', 'Shoulders', [[8, 15], [8, 15]])]),
    ],
    checkins: [{ id: 'c1', day: '2026-11-25', at: at(5), sleep: 7 }, { id: 'c2', day: '2026-11-26', at: at(4), sleep: 8 }],
  };
  const p = await datedPage(mon);
  try {
    await seed(data, '#today', p);
    const card = p.locator('.review-card');
    expect(await card.count() === 1, 'review card shows on Monday');
    const text = (await card.innerText()).replace(/\s+/g, ' ');
    expect(/2\s*\/2 Workouts/.test(text) && /Plan done/.test(text), `sessions vs plan: ${text.slice(0, 120)}`);
    expect(/New PR: Bench press 65 kg/.test(text), 'bench press PR listed');
    expect(/Upper chest 5 of 6 sets: add incline work/.test(text), `under-trained line: ${text}`);
    expect(/7h 30m/.test(text.replace(/\s/g, '')) || /7 ?h ?30 ?m/.test(text), 'average sleep 7 h 30 m');
    await card.locator('[data-action="review-dismiss"]').click(); await p.waitForTimeout(500);
    expect(await p.locator('.review-card').count() === 0, 'hidden after dismiss');
    const seen = await p.evaluate((k) => JSON.parse(localStorage.getItem(k)).settings.reviewSeen, KEY);
    expect(seen === '2026-11-23', `remembered for the week (${seen})`);
    await p.clock.setFixedTime(mon + 3 * DAY); // Thursday: no review
    await seed(data, '#today', p);
    expect(await p.locator('.review-card').count() === 0, 'not shown on Thursday');
  } finally { await p.context().close(); }
});

// ---------------------------------------------------------------- "This week" strip
await check('This week strip: done of planned, trained / missed muscles, next session', async () => {
  const wed = new Date(2026, 11, 2, 10, 0).getTime(); // Wednesday 2 Dec 2026
  const w = (id, t) => ({ ...done(id, 0, [ex('Bench press', 'Chest', [[60, 8], [60, 8], [60, 8]])]), at: t });
  const r = (id, name) => ({ id, name, createdAt: id === 'push' ? 1 : 2, exercises: [{ name: 'Bench press', muscle: 'Chest', sets: 3, reps: 8 }] });
  const p = await datedPage(wed);
  try {
    await seed({ routines: [r('push', 'Push'), r('legs', 'Legs')], settings: { plan: { days: ['push', null, null, 'legs', null, null, null] } },
      workouts: [w('a', wed - 2 * DAY), w('b', wed - 8 * DAY)] }, '#today', p);
    const text = (await p.locator('.tw-strip').innerText()).replace(/\s+/g, ' ');
    expect(/This week 1 of 2/.test(text), `done of planned: ${text}`);
    expect(/Trained Chest/.test(text), `early in the week it lists trained muscles: ${text}`);
    expect(/Next · Tomorrow Legs/.test(text), `next session: ${text}`);
  } finally { await p.context().close(); }
  // Friday: the slot switches to the groups not trained yet.
  const fri = new Date(2026, 11, 4, 10, 0).getTime();
  const p2 = await datedPage(fri);
  try {
    await seed({ workouts: [w('a', fri - 4 * DAY)], settings: {} }, '#today', p2);
    const text = (await p2.locator('.tw-strip').innerText()).replace(/\s+/g, ' ');
    expect(/Missed so far Back · Shoulders · Arms/.test(text), `late in the week it lists missed muscles: ${text}`);
  } finally { await p2.context().close(); }
});

// ---------------------------------------------------------------- body weight trend
await check('Weight: 7-day average line and "−0.4 kg this week"', async () => {
  const kgs = [[11, 80.0], [9, 80.2], [3, 79.8], [1, 79.6]];
  await seed({ weights: kgs.map(([d, kg], i) => ({ id: `k${i}`, at: now - d * DAY, kg })), settings: { weightGoal: 75 } });
  const tile = (await page.locator('.metric[data-action="weight-open"]').innerText()).replace(/\s+/g, ' ');
  expect(/−0\.4 kg \/ wk/.test(tile), `Today tile (short form): ${tile}`);
  await page.evaluate(() => { location.hash = '#train'; }); await sleep(800);
  expect(await page.locator('.pchart.lc .pavg').count() >= 1, 'average line drawn on the Body weight chart');
  expect(/−0\.4 kg this week/.test(await page.locator('.bw-chips').innerText()), 'weekly change chip on the card');
});

// ---------------------------------------------------------------- smart swap
await check('Smart swap: tired shoulders → start Legs today, plan unchanged', async () => {
  const wed = new Date(2026, 11, 2, 10, 0).getTime(); // Wednesday 10 am; shoulders trained Tuesday 8 pm
  const sh = { id: 'sh', name: 'Shoulders', createdAt: 1, exercises: [{ name: 'Overhead press', muscle: 'Shoulders', sets: 3, reps: 8 }, { name: 'Lateral raise', muscle: 'Shoulders', sets: 3, reps: 15 }] };
  const legs = { id: 'legs', name: 'Legs', createdAt: 2, exercises: [{ name: 'Squat', muscle: 'Legs', sets: 4, reps: 8 }, { name: 'Leg curl', muscle: 'Legs', sets: 3, reps: 12 }] };
  const ten = (kg, reps) => Array.from({ length: 10 }, () => [kg, reps]);
  const plan = { days: [null, null, 'sh', null, 'legs', null, null] };
  const p = await datedPage(wed);
  try {
    await seed({ routines: [sh, legs], settings: { plan },
      workouts: [{ ...done('t', 0, [ex('Overhead press', 'Shoulders', ten(40, 8)), ex('Lateral raise', 'Shoulders', ten(10, 12))]), at: wed - 14 * 3600e3 }] }, '#today', p);
    const swap = p.locator('[data-action="swap-today"]');
    const text = (await swap.innerText()).replace(/\s+/g, ' ');
    expect(/\d+% fatigued → do Legs today instead/.test(text), `swap text: ${text}`);
    await swap.click(); await p.waitForTimeout(800);
    const d = await p.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
    const live = d.workouts.find((w) => w.status === 'active');
    expect(live?.routineId === 'legs', 'Legs session started');
    expect(JSON.stringify(d.settings.plan) === JSON.stringify(plan), 'weekly plan unchanged');
  } finally { await p.context().close(); }
});

// ---------------------------------------------------------------- effort per set (RPE)
await check('Effort per set: one-tap rating, hold weight after Max, heavier fatigue', async () => {
  const maxed = (rpe) => [[40, 12], [40, 12], [40, 12]].map(([kg, reps]) => ({ kg, reps, ...(rpe ? { rpe } : {}) }));
  const past = (rpe) => ({ ...done('w1', 2, []), exercises: [{ name: 'Incline machine press', muscle: 'Chest', sets: maxed(rpe) }] });
  await seed({ workouts: [past(10), live([ex('Incline machine press', 'Chest', [])])], settings: {} }, '#session');
  const card = page.locator('.ex-card[data-ex="0"]');
  const chip = await card.locator('.prog-chip').innerText();
  expect(/Stay at 40 kg/.test(chip) && /max effort/.test(chip), `holds after a Max set: ${chip.replace(/\s+/g, ' ')}`);
  await card.locator('input[data-f=kg]').fill('40'); await card.locator('input[data-f=reps]').fill('10');
  await card.locator('[data-action="session-log"]').click(); await sleep(500);
  expect(await card.locator('.rpe-row').count() === 1, 'rating row under the new set');
  await card.locator('.rpe-row [data-v="9"]').click(); await sleep(500);
  const d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.workouts.find((w) => w.id === 'live').exercises[0].sets[0].rpe === 9, 'saved as rpe 9');
  expect(await card.locator('.rpe-row').count() === 0 && /Hard/.test(await card.locator('.rpe-tag').innerText()), 'row closes, set shows Hard');
  // Same sets yesterday-ish: rated Max → upper chest more fatigued than unrated.
  const upperChest = async (rpe) => {
    await seed({ workouts: [{ ...past(rpe), at: now - 0.3 * DAY }], settings: {} }, '#train');
    await page.locator('[data-action="map-mode"][data-t="fatigue"]').first().click(); await sleep(1200);
    const text = await page.locator('.bm-fig').first().locator('xpath=ancestor::section[1]').innerText();
    return Number((text.match(/Upper chest\s+(\d+)%/) ?? [])[1]);
  };
  const plain = await upperChest(0); const hard = await upperChest(10);
  expect(hard > plain, `Max sets tire more (${hard}% vs ${plain}%)`);
});

// ---------------------------------------------------------------- rotation plans
await check('Rotation plan: next after the last one done, shown on Plan and Today', async () => {
  const rt = (id, name, exName, muscle, k) => ({ id, name, createdAt: k, exercises: [{ name: exName, muscle, sets: 3, reps: 8 }] });
  const routines = [rt('push', 'Push', 'Bench press', 'Chest', 1), rt('pull', 'Pull', 'Barbell row', 'Back', 2), rt('legs', 'Legs', 'Squat', 'Legs', 3)];
  // Fixed weekdays → Rotation: starts from the weekly plan's order.
  await seed({ routines, settings: { plan: { days: ['push', null, 'pull', null, 'legs', null, null] } },
    workouts: [{ ...done('w1', 2, [ex('Bench press', 'Chest', [[60, 8]])]), routine: 'Push', routineId: 'push' }] }, '#plan');
  await page.locator('[data-action="plan-mode"][data-m="rotation"]').click(); await sleep(500);
  let d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.settings.plan.mode === 'rotation' && d.settings.plan.order.join() === 'push,pull,legs', `order from the week: ${JSON.stringify(d.settings.plan)}`);
  expect(d.settings.plan.days.join() === 'push,,pull,,legs,,', 'weekday plan kept for switching back');
  let text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(/Next: B Pull/i.test(text), `Plan shows Next: B (got ${text.slice(0, 200)})`);
  await page.evaluate(() => { location.hash = '#today'; }); await sleep(600);
  expect(/Next: Pull/.test(await page.locator('.today-line').first().innerText()), 'Today shows Next: Pull');
  expect(/Next up\s+Pull/.test(await page.locator('.tw-strip').innerText()), 'This week strip shows the next one');
  // Move Legs above Pull → Legs is next.
  await page.evaluate(() => { location.hash = '#plan'; }); await sleep(500);
  await page.locator('[data-action="rot-move"][data-i="2"][data-d="-1"]').click(); await sleep(500);
  text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(/Next: B Legs/i.test(text), 'reordered: Legs is next');
  // Back to fixed weekdays and again to rotation: both plans survive.
  await page.locator('[data-action="plan-mode"][data-m="fixed"]').click(); await sleep(400);
  await page.locator('[data-action="plan-mode"][data-m="rotation"]').click(); await sleep(400);
  d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.settings.plan.order.join() === 'push,legs,pull' && d.settings.plan.days[0] === 'push', 'both plans kept');
});

// ---------------------------------------------------------------- members console (sample members, test mode only)
const DEMO = 'lt-demo-members';
const demoMembers = () => [
  { uid: 'm1', email: 'anna@example.com', lastSeen: now - 60000, data: { workouts: [done('a1', 1, [ex('Squat', 'Legs', [[80, 8]])])] } },
  { uid: 'm2', email: 'ben@example.com', lastSeen: now - 3600e3, data: { workouts: [done('b1', 6, [ex('Bench press', 'Chest', [[60, 8]])])], expenses: [{ id: 'x', at: now, amount: 999, category: 'Food', payment: 'UPI', note: 'secret' }] } },
  { uid: 'm3', email: 'cara@example.com', lastSeen: now - 7200e3, data: {} },
];
async function openMembers(members = demoMembers(), mine = { settings: {} }) {
  await seed(mine);
  await page.evaluate(([k, m]) => localStorage.setItem(k, JSON.stringify(m)), [DEMO, members]);
  await page.goto(`${BASE}/?t=${Date.now()}#today`); await page.waitForSelector('.tabbar'); await sleep(800);
  await act('members'); await sleep(900);
}

await check('Members console: inactive members flagged and on top', async () => {
  await openMembers();
  const cards = await page.locator('#sheet-root .member-card').allInnerTexts();
  expect(cards.length === 3, `3 members listed (got ${cards.length})`);
  expect(/Ben/.test(cards[0]) && /No workout for 6 days/.test(cards[0]), `Ben first and flagged: ${cards[0].replace(/\s+/g, ' ')}`);
  expect(!/No workout for/.test(cards[1] + cards[2]), 'others not flagged');
  expect(/1 member hasn’t trained in 5\+ days/.test(await page.locator('#sheet-root .idle-note').innerText()), 'summary line');
});

// ---------------------------------------------------------------- coach notes
await check('Coach chat: admin sends from a member view, refusal is handled, member taps Got it', async () => {
  await openMembers();
  await act('member-view', { uid: 'm2' }); await sleep(800);
  expect(!/secret|999/.test(await page.locator('main').innerText()), 'member Money stays hidden');
  await page.locator('[data-action="cchat-member"]').click(); await sleep(600);
  await page.locator('#cchat-form textarea').fill('Great bench this week! Add 2.5 kg next time.');
  await page.locator('#cchat-form button[type=submit]').click(); await sleep(800);
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)).find((m) => m.uid === 'm2').data.messages, DEMO);
  expect(saved?.length === 1 && saved[0].role === 'coach' && saved[0].seen === false && /Add 2\.5 kg/.test(saved[0].text), `message saved for Ben: ${JSON.stringify(saved)}`);
  expect(/Sent/.test(await page.locator('#cchat-list').innerText()), 'shows as sent');
  // The database refuses (here: member gone) → clear message and a Problems log entry, no crash.
  await page.evaluate((k) => localStorage.setItem(k, '[]'), DEMO);
  await page.locator('#cchat-form textarea').fill('Second message');
  await page.locator('#cchat-form button[type=submit]').click(); await sleep(800);
  expect(/Couldn’t send/.test(await page.locator('#toast').innerText()), 'error toast shown');
  const probs = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-problems') ?? '[]'));
  expect(probs.some((x) => x.where === 'Chat'), 'logged to the Problems log');
  await page.evaluate(() => localStorage.removeItem('lt-problems'));
  await page.locator('[data-cchat="close"]').click(); await sleep(400);
  // Member side: the message shows on Today until "Got it".
  await seed({ coach: { uid: 'c1', name: 'Bharat' }, messages: [{ id: 'x1', text: 'Great bench this week! Add 2.5 kg next time.', at: now - 3600e3, by: 'c1', name: 'Bharat', role: 'coach', seen: false }], settings: {} });
  const card = page.locator('.note-card');
  expect(await card.count() === 1 && /Message from Bharat/.test(await card.innerText()), 'message card on Today');
  await card.locator('[data-action="cchat-seen"]').click(); await sleep(500);
  const d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.messages[0].seen === true && await page.locator('.note-card').count() === 0, 'marked seen and hidden');
});

// ---------------------------------------------------------------- weekly backup reminder
await check('Backup reminder: shows after a week, Download clears it, Later snoozes', async () => {
  const ws = Array.from({ length: 4 }, (_, i) => done(`b${i}`, i + 1, [ex('Bench press', 'Chest', [[60, 8]])]));
  await seed({ workouts: ws, settings: { lastBackup: now - 9 * DAY } });
  const nudge = page.locator('.backup-nudge');
  expect(/Last backup 9 days ago/.test(await nudge.innerText()), 'nudge with the age of the last backup');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), nudge.locator('[data-action="export"]').click()]);
  expect(/life-tracker-backup-.*\.json/.test(download.suggestedFilename()), 'backup file downloaded');
  await sleep(500);
  let d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(Date.now() - d.settings.lastBackup < 60000 && await page.locator('.backup-nudge').count() === 0, 'saved the time, nudge gone');
  await act('settings');
  expect(/Last backup just now/.test(await page.locator('#sheet-root .backup-when').innerText()), 'Settings shows the last backup');
  await act('sheet-close');
  await seed({ workouts: ws, settings: { lastBackup: now - 9 * DAY } });
  await page.locator('.backup-nudge [data-action="backup-later"]').click(); await sleep(500);
  d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  expect(d.settings.backupSnooze > Date.now() + 6 * DAY && await page.locator('.backup-nudge').count() === 0, 'Later hides it for a week');
});

// ---------------------------------------------------------------- Today charts: 7D / 1M / 3M / 6M / 1Y
await check('Today charts switch between 7D, 1M, 3M, 6M and 1Y', async () => {
  await seed({ workouts: [done('w1', 2, [ex('Bench press', 'Chest', [[60, 8]])]), done('w2', 200, [ex('Bench press', 'Chest', [[50, 8]])])],
    expenses: [{ id: 'x1', at: now - 3 * DAY, amount: 500, category: 'Food', payment: 'UPI', note: '' }, { id: 'x2', at: now - 150 * DAY, amount: 900, category: 'Food', payment: 'UPI', note: '' }], settings: {} });
  const bars = async (k) => page.locator(`.period-chart[data-chart="${k}"] .col`).count();
  for (const [p, n] of [['7d', 7], ['1m', 30], ['3m', 13], ['6m', 26], ['1y', 12]]) {
    for (const k of ['train', 'money']) {
      await page.locator(`[data-action="chart-period"][data-k="${k}"][data-p="${p}"]`).click(); await sleep(250);
      expect(await bars(k) === n, `${k} ${p}: expected ${n} bars, got ${await bars(k)}`);
    }
  }
  const sumText = await page.locator('.period-chart[data-chart="money"] .chart-sum').innerText();
  expect(/Total ₹1,400/.test(sumText) && /a month/.test(sumText), `1Y spending summary: ${sumText}`);
});

// ---------------------------------------------------------------- super admin and admins
await check('Super admin assigns members; an admin sees only theirs; members see their coach', async () => {
  const members = [
    { uid: 'm1', email: 'ravi@example.com', lastSeen: now, data: { workouts: [], settings: {} } },
    { uid: 'm2', email: 'priya@example.com', lastSeen: now, data: { workouts: [], settings: {} } },
    { uid: 'm3', email: 'arjun@example.com', lastSeen: now, data: { workouts: [], settings: {} } },
  ];
  const setDemo = async (extra) => {
    await page.evaluate(([m, x]) => { localStorage.setItem('lt-demo-members', JSON.stringify(m)); Object.entries(x).forEach(([k, v]) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v))); }, [members, extra]);
    await page.reload(); await page.waitForSelector('nav[aria-label="Sections"]'); await sleep(700);
  };
  // Super admin: makes Ravi an admin with Priya and Arjun.
  await seed({ settings: {} });
  await setDemo({ 'lt-demo-roles': null, 'lt-demo-as': null });
  await act('members'); await sleep(800);
  expect(await page.locator('#sheet-root [data-action="admins"]').count() === 1, 'super admin sees the Admins entry');
  await act('admin-add');
  await page.locator('#sheet-root input[name=who][value="m1"]').check({ force: true });
  await page.locator('#sheet-root button[type=submit]').first().click(); await sleep(800);
  expect(/^\s*Y\s+You/.test(await page.locator('#sheet-root .pick-row').first().innerText()), 'the super admin can tick themself ("You" listed first)');
  for (const id of ['m2', 'm3']) await page.locator(`#sheet-root input[name=m][value="${id}"]`).check({ force: true });
  await page.locator('#sheet-root button[type=submit]').first().click(); await sleep(800);
  const roles = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-roles')));
  expect(JSON.stringify(roles.admins.m1.members) === '["m2","m3"]', `roles saved: ${JSON.stringify(roles)}`);
  const coaches = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members')).map((m) => m.coach?.name ?? '-'));
  expect(JSON.stringify(coaches) === '["-","Ravi","Ravi"]', `coach names: ${coaches}`);
  // Admin: sees only the assigned member, and no Admins entry.
  await setDemo({ 'lt-demo-roles': JSON.stringify({ admins: { local: { name: 'Coach', members: ['m2'] } } }), 'lt-demo-as': 'admin' });
  await act('members'); await sleep(800);
  const names = await page.locator('#sheet-root .member-card .row-title').allInnerTexts();
  expect(names.length === 1 && /Priya/.test(names[0]), `admin sees only Priya: ${names}`);
  expect(await page.locator('#sheet-root [data-action="admins"]').count() === 0, 'admins cannot manage admins');
  // Member: "Your coach" shows only when there is one.
  await page.evaluate((k) => { const d = JSON.parse(localStorage.getItem(k)); d.coach = { uid: 'x', name: 'Bharat' }; localStorage.setItem(k, JSON.stringify(d)); localStorage.removeItem('lt-demo-as'); localStorage.removeItem('lt-demo-roles'); }, KEY);
  await page.reload(); await page.waitForSelector('nav[aria-label="Sections"]'); await sleep(600);
  await act('settings');
  expect(/Bharat/.test(await page.locator('#sheet-root .coach-card').innerText()), 'Your coach card');
  await act('sheet-close');
});

// ---------------------------------------------------------------- this week: more than planned
await check('This week: "2 of 2 ✓" when the plan is done, "3 ✓ +1 extra" when you do more', async () => {
  const wed = new Date(2026, 11, 2, 20, 0).getTime();
  const r = (id, name) => ({ id, name, createdAt: id === 'push' ? 1 : 2, exercises: [{ name: 'Bench press', muscle: 'Chest', sets: 3, reps: 8 }] });
  const w = (i) => ({ ...done(`x${i}`, 0, [ex('Bench press', 'Chest', [[60, 8], [60, 8]])]), at: wed - (2 - i) * DAY - 3600e3 });
  for (const [n, re] of [[2, /This week 2 of 2 ✓/], [3, /This week 3 ✓ \+1 extra/]]) {
    const p = await datedPage(wed);
    try {
      await seed({ routines: [r('push', 'Push'), r('legs', 'Legs')], settings: { plan: { days: ['push', null, null, 'legs', null, null, null] } },
        workouts: Array.from({ length: n }, (_, i) => w(i + (3 - n))) }, '#today', p);
      const text = (await p.locator('.tw-strip').innerText()).replace(/\s+/g, ' ');
      expect(re.test(text), `${n} workouts: ${text}`);
    } finally { await p.context().close(); }
  }
});

// ---------------------------------------------------------------- admin dashboard
await check('Admin dashboard: overview, members table, note to many, admins', async () => {
  const members = [
    { uid: 'm1', email: 'ravi@example.com', lastSeen: now, data: { workouts: [done('r1', 1, [ex('Bench press', 'Chest', [[60, 8]])])], settings: {} } },
    { uid: 'm2', email: 'priya@example.com', lastSeen: now, data: { workouts: [done('p1', 8, [ex('Lat pulldown', 'Back', [[40, 10]])])], settings: {} } },
    { uid: 'm3', email: 'arjun@example.com', lastSeen: now, data: { workouts: [], settings: {} } },
  ];
  await seed({ settings: {} });
  await page.evaluate((m) => { localStorage.setItem('lt-demo-members', JSON.stringify(m)); localStorage.removeItem('lt-demo-roles'); localStorage.removeItem('lt-demo-as'); }, members);
  await page.goto(`${BASE}/admin/?t=${Date.now()}#overview`);
  await page.waitForSelector('.stats', { timeout: 15000 }); await sleep(400);
  const stats = (await page.locator('.stats').innerText()).replace(/\s+/g, ' ');
  expect(/3 Members/.test(stats) && /1 No workout 5\+ days/.test(stats) && /1 Never trained/.test(stats), `overview: ${stats}`);
  await page.locator('.nav-btn[data-go="members"]').click(); await sleep(400);
  expect(await page.locator('tbody tr').count() === 3, 'three rows in the members table');
  await page.locator('input[data-sel="m2"]').check(); await page.locator('input[data-sel="m3"]').check(); await sleep(200);
  await page.locator('[data-act="bulk-note"]').click(); await sleep(300);
  await page.locator('.modal textarea').fill('See you Saturday!');
  await page.locator('.modal button[type=submit]').click(); await sleep(800);
  const notes = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members')).map((m) => (m.data.messages ?? []).length));
  expect(JSON.stringify(notes) === '[0,1,1]', `messages sent to the two selected: ${notes}`);
  await page.locator('.nav-btn[data-go="admins"]').click(); await sleep(400);
  await page.locator('[data-act="admin-add"]').click(); await sleep(300);
  await page.locator('.modal input[name=pick][value="m1"]').check({ force: true });
  await page.locator('.modal button[type=submit]').click(); await sleep(700);
  await page.locator('.modal input[name=pick][value="m2"]').check({ force: true });
  await page.locator('.modal button[type=submit]').click(); await sleep(700);
  const roles = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-roles')));
  expect(JSON.stringify(roles.admins.m1.members) === '["m2"]', `admin saved from the dashboard: ${JSON.stringify(roles)}`);
  await page.goto(`${BASE}/?t=${Date.now()}#today`); await page.waitForSelector('nav[aria-label="Sections"]');
});

await check('Admin dashboard: muscles this week, edit a member’s routine and plan', async () => {
  const members = [
    { uid: 'm1', email: 'ravi@example.com', lastSeen: now, data: { workouts: [done('r1', 0, [ex('Bench press', 'Chest', [[60, 8], [60, 8], [20, 10, true]]), ex('Squat', 'Legs', [[80, 5]])])], settings: {} } },
  ];
  await seed({ settings: {} });
  await page.evaluate((m) => { localStorage.setItem('lt-demo-members', JSON.stringify(m)); localStorage.removeItem('lt-demo-roles'); localStorage.removeItem('lt-demo-as'); }, members);
  await page.goto(`${BASE}/admin/?t=${Date.now()}#members`);
  await page.waitForSelector('tbody tr', { timeout: 15000 }); await sleep(300);
  const lit = await page.locator('tbody .mg i.on').allInnerTexts();
  expect(lit.join() === 'Ch', `only Chest lit (Legs had 1 set, warm-up not counted): ${lit}`);
  await page.locator('tbody tr[data-member="m1"] td:nth-child(2)').click(); await sleep(400);
  const bars = (await page.locator('.mbars').innerText()).replace(/\s+/g, ' ');
  expect(/Chest 2 sets/.test(bars) && /Legs 1 set/.test(bars) && /Back Missed/.test(bars), `muscle bars: ${bars}`);
  // New routine with different reps per set.
  await page.locator('[data-act="rt-new"]').click(); await sleep(400);
  await page.locator('.modal input[name=name]').fill('Push day');
  await page.locator('.modal .rx-row [name=ex]').first().fill('Incline press');
  await page.locator('.modal .rx-row [name=sets]').first().fill('3');
  await page.locator('.modal .rx-row [name=reps]').first().fill('12,10,8');
  await page.locator('.modal button[type=submit]').click(); await sleep(700);
  let d = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members'))[0].data);
  const r = d.routines?.[0];
  expect(r?.name === 'Push day' && r.exercises[0].sets === 3 && r.exercises[0].repsList.join() === '12,10,8', `routine saved: ${JSON.stringify(r)}`);
  // Put it on Monday and Thursday, Tuesday rest.
  await page.locator('[data-act="plan-edit"]').click(); await sleep(400);
  await page.locator('.modal select[name=d0]').selectOption(r.id);
  await page.locator('.modal select[name=d1]').selectOption('rest');
  await page.locator('.modal select[name=d3]').selectOption(r.id);
  await page.locator('.modal button[type=submit]').click(); await sleep(700);
  d = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members'))[0].data);
  expect(JSON.stringify(d.settings.plan.days) === JSON.stringify([r.id, 'rest', null, r.id, null, null, null]) && d.settings.plan.mode === 'fixed', `plan saved: ${JSON.stringify(d.settings.plan)}`);
  // Deleting the routine also takes it off the plan.
  page.once('dialog', (dlg) => dlg.accept());
  await page.locator('[data-act="rt-edit"]').click(); await sleep(400);
  await page.locator('.modal [data-rx="delete"]').click(); await sleep(800);
  d = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members'))[0].data);
  expect(!d.routines.length && !d.settings.plan.days.includes(r.id), `routine deleted and off the plan: ${JSON.stringify(d.settings.plan)}`);
  await page.goto(`${BASE}/?t=${Date.now()}#today`); await page.waitForSelector('nav[aria-label="Sections"]');
});

await check('Chat: member opens it from Today, replies, coach message marked read', async () => {
  await seed({ settings: {}, coach: { uid: 'c1', name: 'Bharat' }, notes: [{ id: 'n1', text: 'Add 2.5 kg to bench', at: now - 7200e3, from: 'Bharat', seen: true }],
    messages: [{ id: 'x1', text: 'Legs tomorrow?', at: now - 3600e3, by: 'c1', name: 'Bharat', role: 'coach', seen: false }] });
  await page.locator('.note-card [data-action="cchat-open"]').click(); await sleep(600);
  const list = await page.locator('#cchat-list').innerText();
  expect(/Add 2\.5 kg to bench/.test(list) && /Legs tomorrow\?/.test(list), `old note and new message in one thread: ${list}`);
  await page.locator('#cchat-form textarea').fill('Yes, legs it is');
  await page.locator('#cchat-form button[type=submit]').click(); await sleep(600);
  const d = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), KEY);
  const mine = d.messages.find((m) => m.role === 'member');
  expect(mine?.text === 'Yes, legs it is' && d.messages.find((m) => m.id === 'x1').seen === true, `reply saved, coach message read: ${JSON.stringify(d.messages)}`);
  await page.locator('[data-cchat="close"]').click(); await sleep(500);
  expect(await page.locator('.note-card').count() === 0, 'nothing unread on Today');
});

await check('Chat: coach sees new messages on Today, replies live, Seen shows', async () => {
  const members = [{ uid: 'm1', email: 'ravi@example.com', lastSeen: now, data: {
    notes: [{ id: 'n2', text: 'Hi Ravi', at: now - 7200e3, from: 'Bharat', seen: true, reply: 'Hi coach', replyAt: now - 120000 }],
    messages: [{ id: 'x1', text: 'Can I swap leg day?', at: now - 60000, by: 'm1', name: 'Ravi', role: 'member', seen: false }] } }];
  await openMembers(members);
  await page.goto(`${BASE}/?t=${Date.now()}#today`); await page.waitForSelector('.tabbar'); await sleep(1500);
  expect(/Can I swap leg day\?/.test(await page.locator('.replies-card').innerText()), 'new message card on Today');
  await page.locator('.replies-card .reply-item').first().click(); await sleep(1200);
  await page.locator('#cchat-form textarea').fill('Sure, Friday');
  await page.locator('#cchat-form button[type=submit]').click(); await sleep(800);
  let msgs = await page.evaluate(() => JSON.parse(localStorage.getItem('lt-demo-members'))[0].data.messages);
  expect(msgs.find((m) => m.id === 'x1').seen === true && msgs.some((m) => m.role === 'coach' && m.text === 'Sure, Friday'), `sent and member message read: ${JSON.stringify(msgs)}`);
  // The member reads it on their phone → "Seen" appears while the chat is open.
  await page.evaluate(() => { const all = JSON.parse(localStorage.getItem('lt-demo-members')); all[0].data.messages.forEach((m) => { if (m.role === 'coach') m.seen = true; }); localStorage.setItem('lt-demo-members', JSON.stringify(all)); });
  await sleep(1500);
  expect(/Seen/.test(await page.locator('#cchat-list').innerText()), 'Seen shows live');
  await page.locator('[data-cchat="close"]').click(); await sleep(700);
  expect(await page.locator('.replies-card').count() === 0, 'card gone after reading');
});

await check('Admin dashboard: replies, personal records, weight and sleep charts', async () => {
  const dk = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const members = [{ uid: 'm1', email: 'ravi@example.com', lastSeen: now, data: {
    workouts: [done('a', 40, [ex('Bench press', 'Chest', [[60, 8]])]), done('b', 3, [ex('Bench press', 'Chest', [[65, 8], [70, 3]])])],
    weights: [{ id: 'w1', at: now - 30 * DAY, kg: 80 }, { id: 'w2', at: now - DAY, kg: 78.5 }],
    checkins: [{ id: 'c1', day: dk(now - DAY), at: now - DAY, sleep: 7.5 }, { id: 'c2', day: dk(now - 2 * DAY), at: now - 2 * DAY, sleep: 5.5 }],
    notes: [{ id: 'n1', text: 'Add 2.5 kg', at: now - 2 * DAY, from: 'Bharat', seen: true, reply: 'Will do!', replyAt: now - DAY }],
    settings: {} } }];
  await seed({ settings: {} });
  await page.evaluate((m) => { localStorage.setItem('lt-demo-members', JSON.stringify(m)); localStorage.removeItem('lt-demo-roles'); localStorage.removeItem('lt-demo-as'); }, members);
  await page.goto(`${BASE}/admin/?t=${Date.now()}#overview`);
  await page.waitForSelector('.stats', { timeout: 15000 }); await sleep(300);
  expect(/Will do!/.test(await page.locator('.main').innerText()), 'reply shown on Overview');
  await page.goto(`${BASE}/admin/?t=${Date.now()}#member=m1`); await page.waitForSelector('.mbars'); await sleep(300);
  const main = (await page.locator('.main').innerText()).replace(/\s+/g, ' ');
  expect(/Bench press .*70 kg × 3 .*82 kg ▲ 8%/.test(main), `bench record and progress: ${main.match(/Personal records.{0,160}/)?.[0]}`);
  expect(/-1\.5 kg since/.test(main) && /6\.5 h average · 2 nights logged/.test(main), `weight and sleep summary: ${main.match(/Weight · 90.{0,80}/)?.[0]} | ${main.match(/Sleep · 30.{0,60}/)?.[0]}`);
  expect(/Will do!/.test(await page.locator('#dchat-list').innerText()), 'reply in the member chat');
  await page.goto(`${BASE}/?t=${Date.now()}#today`); await page.waitForSelector('nav[aria-label="Sections"]');
});

// ---------------------------------------------------------------- no app errors along the way
await check('No app errors during the run', async () => {
  const logged = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('lt-problems')) ?? []; } catch { return []; } });
  const all = [...appErrors, ...logged.filter((p) => !/test/i.test(p.msg)).map((p) => `problems log: ${p.where}: ${p.msg}`)];
  expect(all.length === 0, all.slice(0, 3).join(' | '));
});

await browser.close();
for (const [s, n, why] of results) console.log(`${s === 'PASS' ? '✅' : '❌'} ${n}${why ? ` — ${why}` : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
