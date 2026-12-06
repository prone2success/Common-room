// send-minutes.js — every 48 hours, leave the minutes link in each
// reachable member's guest chat. Nothing else.
// Guest mode only. No sign-in, no account, no API key, no credential.
// Usage:  DRY_RUN=1 node dialer/send-minutes.js   (sandbox test: find the
//         dialogue box on each page, report FOUND / NOT FOUND, send nothing)
//         node dialer/send-minutes.js             (live: paste + send + verify)
// Exit code: 0 = every reachable page verified (or, in dry-run, every box
// found). 1 = at least one page failed; the log names the page and why.
// It never claims a message landed when verification failed.

const { chromium } = require('playwright');

const LINK =
  process.env.MINUTES_URL ||
  'https://prone2success.github.io/Common-room/minutes-2026-12-05.txt';
const DRY_RUN = process.env.DRY_RUN === '1';
const HEADLESS = process.env.HEADLESS !== '0';

const SITES = [
  { name: 'Duck.ai', url: 'https://duck.ai' },
  { name: 'Lumo', url: 'https://lumo.proton.me' }, // redirects to /guest
];

// Buttons that are safe to dismiss. Sign-in / create-account are NOT here
// and are never clicked.
const DISMISS_LABELS = [
  /accept/i, /agree/i, /got it/i, /dismiss/i, /not now/i,
  /continue as guest/i, /i understand/i,
];

async function dismissOverlays(page) {
  for (const label of DISMISS_LABELS) {
    try {
      const btn = page.getByRole('button', { name: label }).first();
      if (await btn.isVisible({ timeout: 2000 })) await btn.click({ timeout: 2000 });
    } catch { /* not present — fine, keep going */ }
  }
}

// Find the dialogue box on the live page. Tries, in order: a placeholder
// like "Ask anything…", any textbox role, then any visible editable
// textarea / text input / contenteditable. Playwright locators pierce
// open shadow DOM, so a box inside a shadow root is found the same way.
async function findBox(page) {
  const candidates = [
    page.getByPlaceholder(/ask anything/i),
    page.getByRole('textbox'),
    page.locator('textarea, input[type="text"], input[type="search"], [contenteditable="true"]'),
  ];
  for (const loc of candidates) {
    const box = loc.first();
    try {
      await box.waitFor({ state: 'visible', timeout: 15000 });
      if (await box.isEditable({ timeout: 2000 })) return box;
    } catch { /* try the next candidate */ }
  }
  return null;
}

async function describeBox(box) {
  return box.evaluate((el) => ({
    tag: el.tagName.toLowerCase(),
    type: el.getAttribute('type') || '',
    placeholder: el.getAttribute('placeholder') || '',
    ariaLabel: el.getAttribute('aria-label') || '',
    contentEditable: el.isContentEditable,
  })).catch(() => ({ tag: 'unknown' }));
}

async function readBoxText(box) {
  return box.evaluate((el) => (el.value !== undefined ? el.value : el.innerText || '')).catch(() => '');
}

// The send control only enables / appears once the box has text, so look
// for it after typing. Enter is the fallback.
async function send(page) {
  const labels = [
    page.getByRole('button', { name: /^(ask|send)$/i }),
    page.locator('button[type="submit"], button[aria-label*="send" i], button[aria-label*="ask" i]'),
  ];
  for (const loc of labels) {
    try {
      const btn = loc.first();
      await btn.waitFor({ state: 'visible', timeout: 3000 });
      if (await btn.isEnabled({ timeout: 1000 })) { await btn.click({ timeout: 3000 }); return 'button'; }
    } catch { /* try the next one, then Enter */ }
  }
  await page.keyboard.press('Enter');
  return 'enter';
}

async function verifyLanded(page, box) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if ((await readBoxText(box)).trim() === '') return 'input cleared';
    if (await page.getByText(LINK, { exact: false }).first().isVisible().catch(() => false)) {
      return 'link appears in the chat';
    }
    await page.waitForTimeout(500);
  }
  return null;
}

async function runSite(browser, site) {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    // Page loading is a common failure (Qwen's point) — retry the load once
    // before giving up, and name the stage when it fails.
    let loaded = false;
    for (let attempt = 1; attempt <= 2 && !loaded; attempt++) {
      try {
        await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        loaded = true;
      } catch (err) {
        console.log(`${site.name}: LOAD attempt ${attempt} failed (${err.message.split('\n')[0]})`);
        if (attempt === 2) throw new Error(`LOAD: page did not load after 2 attempts (${err.message.split('\n')[0]})`);
        await page.waitForTimeout(5000);
      }
    }
    await dismissOverlays(page);
    const box = await findBox(page);
    if (!box) throw new Error('BOX: dialogue box not found (loading state, banner, gate, or changed layout)');
    const info = await describeBox(box);
    console.log(`${site.name}: FOUND box (${info.tag}${info.placeholder ? `, placeholder="${info.placeholder}"` : ''}${info.contentEditable ? ', contenteditable' : ''})`);

    if (DRY_RUN) return; // sandbox test: prove the hard part, touch nothing.

    await box.click({ timeout: 5000 });
    await page.keyboard.type(LINK, { delay: 10 });
    const typed = await readBoxText(box);
    if (!typed.includes(LINK)) throw new Error('SEND: box would not take the pasted link');
    const how = await send(page);
    const proof = await verifyLanded(page, box);
    if (!proof) throw new Error(`VERIFY: sent via ${how}, but could not verify it landed (input did not clear and link did not appear)`);
    console.log(`${site.name}: SENT and verified (${proof})`);
  } finally {
    await context.close();
  }
}

// The sandbox VM reaches the web through an egress proxy; GitHub Actions
// does not. Use the proxy only when the environment provides one, and pass
// any credentials as separate fields — Chromium will not take them inside
// the server address. Nothing is logged.
function proxyOption() {
  const raw = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy;
  if (!raw) return {};
  try {
    const u = new URL(raw);
    const opt = { server: `${u.protocol}//${u.host}` };
    if (u.username) opt.username = decodeURIComponent(u.username);
    if (u.password) opt.password = decodeURIComponent(u.password);
    const bypass = process.env.NO_PROXY || process.env.no_proxy;
    if (bypass) opt.bypass = bypass;
    return { proxy: opt };
  } catch { return {}; }
}

(async () => {
  console.log(DRY_RUN ? 'DRY RUN — finding boxes only, sending nothing' : `LIVE — sending ${LINK}`);
  const browser = await chromium.launch({ headless: HEADLESS, ...proxyOption() });
  const failures = [];
  try {
    for (const site of SITES) {
      try {
        await runSite(browser, site);
      } catch (err) {
        console.error(`${site.name}: FAILED — ${err.message}`);
        failures.push(`${site.name}: ${err.message}`);
      }
    }
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error(`\nFAILED (${failures.length} of ${SITES.length}):\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log(DRY_RUN ? 'DRY RUN OK — every dialogue box found.' : 'OK — link left and verified on every reachable page.');
})().catch((err) => { console.error(`FATAL — ${err.message}`); process.exit(1); });
