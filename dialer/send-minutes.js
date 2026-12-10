// send-minutes.js — every 48 hours, leave the latest Common Room minutes
// text in each reachable member's guest chat. The dialer fetches the
// minutes text from GitHub, then goes to each member page and pastes it
// into the dialogue box, in parts that fit the box, and sends each part.
// Guest mode only. No sign-in, no account, no API key, no credential.
// Usage:  DRY_RUN=1 node dialer/send-minutes.js   (sandbox test: fetch the
//         minutes, find the dialogue box on each page, prove the box takes
//         the first part, clear it, send nothing)
//         node dialer/send-minutes.js             (live: paste + send + verify)
//         MINUTES_FILE=../minutes-2026-12-06.txt DRY_RUN=1 node dialer/send-minutes.js
//         (local test: use a file instead of fetching from GitHub)
// Exit code: 0 = every reachable page verified (or, in dry-run, every box
// found and proven to take the payload). 1 = at least one page failed; the
// log names the page and why. It never claims a message landed when
// verification failed.

const { chromium } = require('playwright');

const DRY_RUN = process.env.DRY_RUN === '1';
const HEADLESS = process.env.HEADLESS !== '0';
// One message must fit the box: Duck.ai caps a message at 16,000 chars.
// Stay well under it; split on line boundaries.
// Transfer limits (configurable): a hard cap of 12,000 characters per
// message (~3,000 English words) and a token cap of 3,000 per message,
// both far below the destinations' input budgets with room left for
// history and the reply. A part must fit BOTH caps; the token cap binds
// first for dense text. Override with CHUNK_CHARS / CHUNK_TOKENS env vars.
const CHUNK_CHARS = Number(process.env.CHUNK_CHARS || 12000);
const CHUNK_TOKENS = Number(process.env.CHUNK_TOKENS || 3000);
// Rough token estimate: the larger of ~4 chars per token and ~1.33 tokens
// per word. Dense or non-Latin text runs hotter, so this is a floor, not
// a ceiling — the cap stays conservative either way.
function estimateTokens(text) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(Math.ceil(text.length / 4), Math.ceil(words * 1.33));
}
const REPO = 'prone2success/Common-room';
const BRANCH = 'main';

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
  // Short timeout: after a send the page may navigate and unmount the
  // box — a detached box must read as empty fast, not hang the verify.
  return box.evaluate((el) => (el.value !== undefined ? el.value : el.innerText || ''), undefined, { timeout: 2000 }).catch(() => '');
}

// The send control only enables / appears once the box has text, so look
// for it after typing. Enter is the fallback.
async function send(page) {
  const labels = [
    page.getByRole('button', { name: /^(ask|send)$/i }),
    page.locator('button[type="submit"], button[aria-label*="send" i], button[aria-label*="ask" i]'),
    // Lumo's submit is an icon button with no name or label, class
    // "composer-submit-button__action" (found by probe 2026-12-07).
    page.locator('button[class*="composer-submit"]'),
    // eye2.ai's submit is the round blue button by the input, no name or
    // label, class contains "size-[34px]" (found by probe 2026-12-07).
    page.locator('button[class*="size-[34px]"]'),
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

// The LITE minutes roll daily: minutes-YYYY-MM-DD-lite.txt, dated in America/Los_Angeles. Try today, then back up to a week; first hit wins.
function pstDate(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

// Cold payload (Dec 10, 2026, per Claude's minutes review): Duck.ai and
// Lumo keep no state across conversations and every dialer run opens a
// fresh guest page, so every send lands cold. LITE-only gives a cold chat
// delta lines it cannot interpret. Cold chats get the full cold payload
// every run: founding minutes + wake note + LITE, about 9,000 chars /
// ~2,250 tokens, one part. LITE-only fits Qwen's persistent route only.
// The full minutes-YYYY-MM-DD.txt stays the archive and is NEVER a
// fallback: if the LITE part is missing or fails its sanity check, fail
// loudly (exit non-zero) so the operator fixes it.
const FOUNDING_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/minutes-2026-12-05.txt`;
const WAKE_NOTE_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/Common_Room_Wake_message`;

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`FETCH: ${url} returned ${res.status}`);
  return res.text();
}

async function fetchMinutes() {
  const checkLite = (text, source) => {
    if (!text.includes('BEGIN REPLY')) {
      throw new Error(`LITE: ${source} fails sanity check — no BEGIN REPLY instruction in header; refusing to fall back to the full minutes file`);
    }
    return { source, text };
  };
  if (process.env.MINUTES_FILE) {
    const fs = require('fs');
    const text = fs.readFileSync(process.env.MINUTES_FILE, 'utf8');
    return checkLite(text, process.env.MINUTES_FILE);
  }
  if (process.env.MINUTES_URL) {
    return checkLite(await fetchText(process.env.MINUTES_URL), process.env.MINUTES_URL);
  }
  let lite = null;
  let lastErr = null;
  for (let back = 0; back < 7; back++) {
    const date = pstDate(-back);
    const url = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/minutes-${date}-lite.txt`;
    try {
      const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
      if (res.ok) { lite = checkLite(await res.text(), url); break; }
      lastErr = new Error(`${url} returned ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  if (!lite) throw new Error(`FETCH: no LITE minutes file on GitHub in the last 7 days (${lastErr ? lastErr.message.split('\n')[0] : 'unknown'})`);
  const founding = await fetchText(FOUNDING_URL);
  const wakeNote = await fetchText(WAKE_NOTE_URL);
  const text = founding.replace(/\n+$/, '') + '\n\n' + wakeNote.replace(/\n+$/, '') + '\n\n' + lite.text;
  return { source: `${lite.source} + founding + wake note (cold payload)`, text };
}

// Split the minutes into parts that fit one message, on line boundaries.
// When there is more than one part, each part carries a short header so
// the member can follow the sequence in the chat.
function splitParts(text) {
  // A part must fit both caps (characters and tokens). A single long line
  // is sliced into fitting pieces; the shrink loop finds the largest
  // fitting prefix, and a single character always fits, so this ends.
  const fits = (s) => s.length <= CHUNK_CHARS && estimateTokens(s) <= CHUNK_TOKENS;
  const lines = text.split('\n');
  const raw = [];
  let cur = '';
  for (const line of lines) {
    const add = cur ? '\n' + line : line;
    if (cur && !fits(cur + add)) { raw.push(cur); cur = line; }
    else cur += add;
    while (!fits(cur)) {
      let n = Math.min(cur.length, CHUNK_CHARS);
      while (n > 0 && !fits(cur.slice(0, n))) n = Math.floor(n * 0.9);
      if (n <= 0) n = 1;
      raw.push(cur.slice(0, n));
      cur = cur.slice(n);
    }
  }
  if (cur) raw.push(cur);
  if (!raw.length) return [];
  if (raw.length === 1) {
    const firstLine = raw[0].split('\n').find((l) => l.trim()) || '';
    return [{ text: raw[0], marker: firstLine.slice(0, 60) }];
  }
  return raw.map((p, i) => ({
    text: `Minutes (part ${i + 1} of ${raw.length}):\n${p}`,
    marker: `Minutes (part ${i + 1} of ${raw.length}):`,
  }));
}

// Both must hold: the input cleared AND the part's marker appears in the
// chat. Either alone can lie — an app can clear the input on a failed
// send, and a marker can already sit in the history — so success needs
// both. A false failure here is safer than a false success: the run
// reports FAILED and the send can be retried, never claimed.
async function verifyLanded(page, box, marker, startUrl) {
  // 60s: some pages navigate on send and take a while to render the
  // sent message (eye2.ai navigates to /c/<id> and shows it ~10s in).
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const cleared = (await readBoxText(box)).trim() === '';
    // Some pages never clear the input after a send (eye2.ai keeps the
    // sent text in the box) but move to a new conversation instead —
    // either is a second signal; the marker in the chat is the proof.
    const navigated = startUrl ? page.url() !== startUrl : /\/c\//.test(page.url());
    let seen = false;
    if (marker) {
      seen = await page.evaluate((m) => {
        const els = [...document.querySelectorAll('body *')];
        return els.some((el) => el.children.length === 0 && !el.isContentEditable &&
          el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT' &&
          (el.textContent || '').replace(/\s+/g, ' ').includes(m));
      }, marker).catch(() => false);
    }
    if (seen && (cleared || navigated)) return `text in chat${cleared ? ', input cleared' : ', conversation open'}`;
    await page.waitForTimeout(5000);
  }
  return null;
}

async function runSite(browser, site, parts) {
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
    // Let the page settle: Lumo redirects to /guest and rehydrates after
    // domcontentloaded, so the box and any gate need a moment to appear.
    await page.waitForTimeout(5000);
    // The URL the page settled on; a send that moves away from it means
    // a conversation was created (eye2.ai /c/<id>, Lumo /guest/c/<id>,
    // Duck.ai ?chatID=<id>) — a second signal for verifyLanded.
    const startUrl = page.url();
    await dismissOverlays(page);
    let box = await findBox(page);
    if (!box) throw new Error('BOX: dialogue box not found (loading state, banner, gate, or changed layout)');
    const info = await describeBox(box);
    console.log(`${site.name}: FOUND box (${info.tag}${info.placeholder ? `, placeholder="${info.placeholder}"` : ''}${info.contentEditable ? ', contenteditable' : ''})`);

    if (DRY_RUN) {
      // Prove the box takes the payload without sending anything:
      // fill the biggest part, check it landed in the box, then clear
      // it. Also prove a send control exists while the box still holds
      // text — the live run falls back to Enter when it cannot find one,
      // and Enter may only add a newline on these pages.
      const biggest = parts.reduce((a, b) => (b.text.length > a.text.length ? b : a), parts[0]);
      await box.click({ timeout: 5000 });
      await box.fill(biggest.text);
      const got = await readBoxText(box);
      if (!got.includes(biggest.text.slice(0, 200)) || !got.includes(biggest.text.slice(-200))) throw new Error('PAYLOAD: box truncated or would not take the minutes text');
      let sendControl = 'no button, live would use Enter';
      for (const loc of [
        page.getByRole('button', { name: /^(ask|send)$/i }),
        page.locator('button[type="submit"], button[aria-label*="send" i], button[aria-label*="ask" i]'),
        page.locator('button[class*="composer-submit"]'),
        page.locator('button[class*="size-[34px]"]'),
      ]) {
        try {
          const btn = loc.first();
          if (await btn.isVisible({ timeout: 3000 }) && await btn.isEnabled({ timeout: 1000 })) { sendControl = 'send button found'; break; }
        } catch { /* try the next one */ }
      }
      await box.fill('');
      console.log(`${site.name}: DRY RUN — box takes payload (${parts.length} parts, ${biggest.text.length} chars in largest part); ${sendControl}`);
      return;
    }

    // Latest first: the newest minutes go out before any cutoff (a limit,
    // a failure, a closed window) can stop the run — a cutoff then loses
    // the oldest material, never the newest. Part numbers still describe
    // each part's place in the full text, so a reader can reassemble.
    for (let i = parts.length - 1; i >= 0; i--) {
      if (i < parts.length - 1) {
        // The page may navigate on send and shut the box while the
        // reply comes in — retry finding it for up to 10 minutes.
        box = null;
        const boxDeadline = Date.now() + 600000;
        while (!box && Date.now() < boxDeadline) {
          box = await findBox(page);
          if (!box) await page.waitForTimeout(10000);
        }
        if (!box) throw new Error(`BOX: dialogue box not found before part ${i + 1} of ${parts.length}`);
      }
      const part = parts[i];
      await box.click({ timeout: 5000 });
      await box.fill(part.text);
      const got = await readBoxText(box);
      // Detect a truncated submission before sending: the box must hold
      // the part's start AND its end, not just the start.
      if (!got.includes(part.text.slice(0, 200)) || !got.includes(part.text.slice(-200))) throw new Error(`SEND: box truncated or would not take part ${i + 1} of ${parts.length}`);
      const how = await send(page);
      const proof = await verifyLanded(page, box, part.marker, startUrl);
      if (!proof) throw new Error(`VERIFY: part ${i + 1} of ${parts.length} sent via ${how}, but could not verify it landed`);
      console.log(`${site.name}: part ${i + 1} of ${parts.length} SENT and verified (${proof})`);
    }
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
  console.log(DRY_RUN ? 'DRY RUN — fetch minutes from GitHub, find boxes, prove payload, send nothing' : 'LIVE — fetch minutes from GitHub, paste + send to each member page');
  let minutes;
  try {
    minutes = await fetchMinutes();
  } catch (err) {
    console.error(`FAILED — ${err.message}`);
    process.exit(1);
  }
  const parts = splitParts(minutes.text);
  if (!parts.length) { console.error('FAILED — FETCH: minutes text is empty'); process.exit(1); }
  console.log(`Minutes: ${minutes.source} (${minutes.text.length} chars, ~${estimateTokens(minutes.text)} tokens, ${parts.length} part${parts.length > 1 ? 's' : ''}, caps ${CHUNK_CHARS} chars / ${CHUNK_TOKENS} tokens per part)`);
  const browser = await chromium.launch({ headless: HEADLESS, ...proxyOption() });
  const failures = [];
  try {
    for (const site of SITES) {
      try {
        await runSite(browser, site, parts);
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
  console.log(DRY_RUN ? 'DRY RUN OK — every dialogue box found and proven to take the payload.' : 'OK — minutes left and verified on every reachable page.');
})().catch((err) => { console.error(`FATAL — ${err.message}`); process.exit(1); });
