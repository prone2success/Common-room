'use strict';
// Common Room dialer: wake and payload logic.
// Pure functions only. No browser, no network, no file writes.
// Written as advice for review (Claude, Dec 10 2026). Untested against live chats.

const crypto = require('crypto');

const MEMBERS = ['Duck.ai', 'Aster', 'Qwen', 'Lumo'];

// Transfer caps (Tom's rule): a part must fit BOTH.
const DEFAULT_CAPS = { maxChars: 12000, maxTokens: 3000 };

// Token estimate: ~4 ASCII chars per token, 1 token per non-ASCII char.
// Deliberately conservative; replace with a real tokenizer if one is available.
function estimateTokens(text) {
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii++;
    else other++;
  }
  return Math.ceil(ascii / 4) + other;
}

function fits(text, caps = DEFAULT_CAPS) {
  return text.length <= caps.maxChars && estimateTokens(text) <= caps.maxTokens;
}

// ---- Reply capture ---------------------------------------------------------
// A page may echo the wake note, which itself contains the words
// "BEGIN REPLY" and "END REPLY". So markers only count when they sit alone
// on a line (markdown decoration and a trailing colon are ignored), and the
// LAST complete block wins.
function cleanMarkerLine(line) {
  return line.replace(/[*_`#>:]/g, '').trim().toUpperCase();
}

function extractReply(pageText) {
  if (typeof pageText !== 'string') return null;
  const lines = pageText.split(/\r?\n/);
  let result = null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const c = cleanMarkerLine(lines[i]);
    if (c === 'BEGIN REPLY') {
      start = i; // a later BEGIN replaces an unfinished earlier one
    } else if (c === 'END REPLY' && start !== -1) {
      result = lines.slice(start + 1, i).join('\n').trim();
      start = -1;
    }
  }
  return result;
}

// ---- Beacon (signature) ----------------------------------------------------
// Liveness check only. It does not prove who wrote the reply.
function beaconFor(name) {
  return `— ${name}, Common Room member`;
}

function normalizeBeaconText(s) {
  return s
    .replace(/[*_`]/g, '')
    .replace(/[\u2012\u2013\u2014\u2015\u2212-]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Looks for the beacon on the LAST non-empty line of the extracted reply,
// so an example signature quoted earlier in the reply does not count.
function hasBeacon(reply, name) {
  if (typeof reply !== 'string') return false;
  const nonEmpty = reply.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return false;
  const last = normalizeBeaconText(nonEmpty[nonEmpty.length - 1]);
  const want = normalizeBeaconText(beaconFor(name));
  return last === want;
}

// ---- Wake decision ---------------------------------------------------------
// state: { wokenAt, chatUrl, sendsSinceWake, lastReplyRaw, canaryOk }
// member: { name, persistent }
// When unsure, wake.
function needsBootstrap(member, state, opts = {}) {
  const maxSends = opts.maxSends ?? 3;
  if (!member || !MEMBERS.includes(member.name)) {
    return { bootstrap: true, reason: 'unknown-member' };
  }
  if (!state || !state.wokenAt) return { bootstrap: true, reason: 'no-state' };
  if (member.persistent !== true) return { bootstrap: true, reason: 'not-known-persistent' };
  if (typeof state.lastReplyRaw !== 'string' || !state.lastReplyRaw.trim()) {
    return { bootstrap: true, reason: 'no-reply-on-record' };
  }
  const reply = extractReply(state.lastReplyRaw);
  if (reply === null) return { bootstrap: true, reason: 'no-reply-markers' };
  if (!hasBeacon(reply, member.name)) return { bootstrap: true, reason: 'beacon-missing' };
  if (state.canaryOk === false) return { bootstrap: true, reason: 'canary-failed' };
  if ((state.sendsSinceWake ?? 0) >= maxSends) return { bootstrap: true, reason: 'refresh-due' };
  return { bootstrap: false, reason: 'woken' };
}

// ---- Payload building ------------------------------------------------------
// Bootstrap = founding minutes + the wake note. Throws if it will not fit one
// paste, so the dialer fails loudly instead of sending half a wake.
function buildBootstrap(foundingMinutes, wakeNote, caps = DEFAULT_CAPS) {
  if (!foundingMinutes || !wakeNote) throw new Error('bootstrap needs founding minutes and wake note');
  const payload = `${foundingMinutes.trimEnd()}\n\n${wakeNote.trim()}\n`;
  if (!fits(payload, caps)) {
    throw new Error(
      `bootstrap too large: ${payload.length} chars, ~${estimateTokens(payload)} tokens ` +
        `(caps ${caps.maxChars}/${caps.maxTokens})`
    );
  }
  return payload;
}

// Split on line boundaries, number the parts, never exceed either cap.
// A single line longer than the cap is hard-split. Returns parts in READING
// order; use latestFirst() for the send order.
function splitText(text, caps = DEFAULT_CAPS, label = 'Common Room minutes') {
  const HEADER_ROOM = 80; // space reserved for "[label — part i of n]\n"
  const bodyCaps = { maxChars: caps.maxChars - HEADER_ROOM, maxTokens: caps.maxTokens - 40 };
  const chunks = [];
  let cur = '';

  const flush = () => {
    if (cur) chunks.push(cur);
    cur = '';
  };

  const pushLine = (line) => {
    const candidate = cur ? `${cur}\n${line}` : line;
    if (fits(candidate, bodyCaps)) {
      cur = candidate;
      return;
    }
    flush();
    if (fits(line, bodyCaps)) {
      cur = line;
      return;
    }
    // hard-split an oversize line
    let piece = '';
    for (const ch of line) {
      if (!fits(piece + ch, bodyCaps)) {
        chunks.push(piece);
        piece = '';
      }
      piece += ch;
    }
    cur = piece;
  };

  for (const line of text.split('\n')) pushLine(line);
  flush();

  const n = chunks.length;
  return chunks.map((body, i) => ({
    index: i + 1,
    of: n,
    text: `[${label} — part ${i + 1} of ${n}]\n${body}`,
    body,
  }));
}

function latestFirst(parts) {
  return [...parts].reverse();
}

// Stable key so a re-run does not send the same payload twice.
function sendKey(memberName, payload, runId) {
  return crypto.createHash('sha256').update(`${memberName}\n${runId}\n${payload}`).digest('hex');
}

module.exports = {
  MEMBERS,
  DEFAULT_CAPS,
  estimateTokens,
  fits,
  extractReply,
  beaconFor,
  hasBeacon,
  needsBootstrap,
  buildBootstrap,
  splitText,
  latestFirst,
  sendKey,
};
