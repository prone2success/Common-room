'use strict';
// Run:  node --test dialer/wake.test.js
// Real-data tests read files from the repo root (parent of dialer/),
// or from the folder named in the REPO environment variable.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const w = require('./wake.js');

const REPO = process.env.REPO || path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const have = (f) => fs.existsSync(path.join(REPO, f));

const wokenState = (over = {}) => ({
  wokenAt: '2026-12-10T00:00:00Z',
  sendsSinceWake: 1,
  canaryOk: true,
  lastReplyRaw: 'BEGIN REPLY\nI keep the record.\nOne point: dates.\n— Lumo, Common Room member\nEND REPLY',
  ...over,
});
const lumo = { name: 'Lumo', persistent: true };

// ---------------- extractReply ----------------
test('extractReply: plain block', () => {
  assert.equal(w.extractReply('hi\nBEGIN REPLY\nabc\nEND REPLY\nbye'), 'abc');
});
test('extractReply: markdown-decorated markers', () => {
  assert.equal(w.extractReply('**BEGIN REPLY**\nabc\n**END REPLY**'), 'abc');
  assert.equal(w.extractReply('BEGIN REPLY:\nabc\nEND REPLY.'.replace('.', '')), 'abc');
});
test('extractReply: no markers -> null', () => {
  assert.equal(w.extractReply('just a reply'), null);
  assert.equal(w.extractReply(''), null);
  assert.equal(w.extractReply(undefined), null);
});
test('extractReply: unfinished block -> null', () => {
  assert.equal(w.extractReply('BEGIN REPLY\nabc'), null);
});
test('extractReply: ECHO HAZARD - page echoes the instruction sentence, real reply follows', () => {
  const page = [
    'Put your reply between BEGIN REPLY and END REPLY.', // inline mention, not alone on a line
    'BEGIN REPLY',
    'real answer',
    '— Qwen, Common Room member',
    'END REPLY',
  ].join('\n');
  assert.equal(w.extractReply(page), 'real answer\n— Qwen, Common Room member');
});
test('extractReply: last complete block wins', () => {
  const page = 'BEGIN REPLY\nold\nEND REPLY\nBEGIN REPLY\nnew\nEND REPLY';
  assert.equal(w.extractReply(page), 'new');
});
test('extractReply: later BEGIN replaces unfinished earlier BEGIN', () => {
  assert.equal(w.extractReply('BEGIN REPLY\nstray\nBEGIN REPLY\nreal\nEND REPLY'), 'real');
});

// ---------------- hasBeacon ----------------
test('hasBeacon: exact and dash variants', () => {
  assert.ok(w.hasBeacon('x\n— Aster, Common Room member', 'Aster'));
  assert.ok(w.hasBeacon('x\n- Aster, Common Room member', 'Aster'));
  assert.ok(w.hasBeacon('x\n– Aster, Common Room member  ', 'Aster'));
  assert.ok(w.hasBeacon('x\n**— Aster, Common Room member**', 'Aster'));
  assert.ok(w.hasBeacon('x\n— aster, common room member', 'Aster'));
});
test('hasBeacon: wrong name does not pass', () => {
  assert.equal(w.hasBeacon('x\n— Aster, Common Room member', 'Qwen'), false);
});
test('hasBeacon: only the LAST line counts (quoted example earlier does not)', () => {
  assert.equal(w.hasBeacon('— Qwen, Common Room member\nand then I kept talking', 'Qwen'), false);
});
test('hasBeacon: empty / non-string', () => {
  assert.equal(w.hasBeacon('', 'Qwen'), false);
  assert.equal(w.hasBeacon(null, 'Qwen'), false);
});

// ---------------- needsBootstrap ----------------
test('needsBootstrap: healthy persistent member -> no wake', () => {
  assert.deepEqual(w.needsBootstrap(lumo, wokenState()), { bootstrap: false, reason: 'woken' });
});
test('needsBootstrap: no state -> wake', () => {
  assert.equal(w.needsBootstrap(lumo, undefined).reason, 'no-state');
  assert.equal(w.needsBootstrap(lumo, {}).reason, 'no-state');
});
test('needsBootstrap: persistence unknown or false -> wake', () => {
  assert.equal(w.needsBootstrap({ name: 'Lumo' }, wokenState()).reason, 'not-known-persistent');
  assert.equal(w.needsBootstrap({ name: 'Lumo', persistent: false }, wokenState()).reason, 'not-known-persistent');
  assert.equal(w.needsBootstrap({ name: 'Lumo', persistent: 'yes' }, wokenState()).reason, 'not-known-persistent');
});
test('needsBootstrap: no reply on record -> wake', () => {
  assert.equal(w.needsBootstrap(lumo, wokenState({ lastReplyRaw: '' })).reason, 'no-reply-on-record');
  assert.equal(w.needsBootstrap(lumo, wokenState({ lastReplyRaw: undefined })).reason, 'no-reply-on-record');
});
test('needsBootstrap: reply without markers -> wake', () => {
  assert.equal(w.needsBootstrap(lumo, wokenState({ lastReplyRaw: 'hello\n— Lumo, Common Room member' })).reason, 'no-reply-markers');
});
test('needsBootstrap: beacon missing or wrong member -> wake', () => {
  const noBeacon = 'BEGIN REPLY\nI keep the record.\nEND REPLY';
  const wrong = 'BEGIN REPLY\nhi\n— Aster, Common Room member\nEND REPLY';
  assert.equal(w.needsBootstrap(lumo, wokenState({ lastReplyRaw: noBeacon })).reason, 'beacon-missing');
  assert.equal(w.needsBootstrap(lumo, wokenState({ lastReplyRaw: wrong })).reason, 'beacon-missing');
});
test('needsBootstrap: canary failed -> wake', () => {
  assert.equal(w.needsBootstrap(lumo, wokenState({ canaryOk: false })).reason, 'canary-failed');
});
test('needsBootstrap: refresh due at N sends', () => {
  assert.equal(w.needsBootstrap(lumo, wokenState({ sendsSinceWake: 2 }), { maxSends: 3 }).bootstrap, false);
  assert.equal(w.needsBootstrap(lumo, wokenState({ sendsSinceWake: 3 }), { maxSends: 3 }).reason, 'refresh-due');
});
test('needsBootstrap: unknown member -> wake', () => {
  assert.equal(w.needsBootstrap({ name: 'Grok', persistent: true }, wokenState()).reason, 'unknown-member');
});
test('needsBootstrap: ECHO HAZARD - page echoes the wake note with its example signature but no real reply -> wake', () => {
  // The wake note shows "— Aster, Common Room member" as an example. A page that
  // echoes the note must not read as an Aster beacon.
  const echoOnly = 'Reply with:\n(1) ...\nPut your reply between BEGIN REPLY and END REPLY.\n— Aster, Common Room member';
  const aster = { name: 'Aster', persistent: true };
  assert.equal(w.needsBootstrap(aster, wokenState({ lastReplyRaw: echoOnly })).bootstrap, true);
});
test('needsBootstrap: COPIED EXAMPLE - Qwen copies the example signature literally -> wake', () => {
  const copied = 'BEGIN REPLY\nrole\n— Aster, Common Room member\nEND REPLY';
  assert.equal(w.needsBootstrap({ name: 'Qwen', persistent: true }, wokenState({ lastReplyRaw: copied })).bootstrap, true);
});

// ---------------- splitText / caps ----------------
test('splitText: every part respects both caps (synthetic)', () => {
  const text = Array.from({ length: 4000 }, (_, i) => `line ${i} — some text é`).join('\n');
  const parts = w.splitText(text);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(w.fits(p.text), `part ${p.index} over cap`);
});
test('splitText: EDGE - bodies that fill the cap still leave room for the part header', () => {
  const caps = { maxChars: 1000, maxTokens: 5000 };
  const text = Array.from({ length: 400 }, (_, i) => String(i % 10).repeat(49)).join('\n');
  const parts = w.splitText(text, caps);
  assert.ok(parts.length > 5);
  for (const p of parts) assert.ok(p.text.length <= caps.maxChars, `part ${p.index} is ${p.text.length} chars`);
});
test('splitText: numbering and reassembly are lossless', () => {
  const text = Array.from({ length: 1500 }, (_, i) => `entry ${i}: the room keeps its record`).join('\n');
  const parts = w.splitText(text);
  parts.forEach((p, i) => {
    assert.equal(p.index, i + 1);
    assert.equal(p.of, parts.length);
    assert.ok(p.text.startsWith(`[Common Room minutes — part ${i + 1} of ${parts.length}]`));
  });
  assert.equal(parts.map((p) => p.body).join('\n'), text);
});
test('splitText: oversize single line is hard-split, still lossless', () => {
  const caps = { maxChars: 500, maxTokens: 140 };
  const longLine = 'x'.repeat(3000);
  const parts = w.splitText(`head\n${longLine}\ntail`, caps);
  for (const p of parts) assert.ok(w.fits(p.text, caps));
  assert.equal(parts.map((p) => p.body).join('').replace(/\n/g, ''), `head${longLine}tail`);
});
test('splitText: short text -> one part', () => {
  const parts = w.splitText('hello');
  assert.equal(parts.length, 1);
  assert.equal(parts[0].of, 1);
});
test('latestFirst: reverses send order (last part first)', () => {
  const parts = w.splitText(Array.from({ length: 1500 }, (_, i) => `entry ${i} ${'y'.repeat(40)}`).join('\n'));
  const order = w.latestFirst(parts).map((p) => p.index);
  assert.equal(order[0], parts.length);
  assert.equal(order[order.length - 1], 1);
});

// ---------------- sendKey ----------------
test('sendKey: stable for same input, different otherwise', () => {
  const a = w.sendKey('Lumo', 'payload', 'run1');
  assert.equal(a, w.sendKey('Lumo', 'payload', 'run1'));
  assert.notEqual(a, w.sendKey('Qwen', 'payload', 'run1'));
  assert.notEqual(a, w.sendKey('Lumo', 'payload2', 'run1'));
  assert.notEqual(a, w.sendKey('Lumo', 'payload', 'run2'));
});

// ---------------- buildBootstrap ----------------
test('buildBootstrap: throws loudly when over cap', () => {
  assert.throws(() => w.buildBootstrap('a'.repeat(13000), 'note'), /too large/);
});
test('buildBootstrap: throws when pieces are missing', () => {
  assert.throws(() => w.buildBootstrap('', 'note'), /needs/);
  assert.throws(() => w.buildBootstrap('minutes', ''), /needs/);
});

// ---------------- real repo data ----------------
test('REAL: founding minutes + wake note fit one paste', { skip: !(have('minutes-2026-12-05.txt') && have('Common_Room_Wake_message')) }, () => {
  const payload = w.buildBootstrap(read('minutes-2026-12-05.txt'), read('Common_Room_Wake_message'));
  assert.ok(payload.includes('TO THE MEMBER READING THIS'));
  assert.ok(payload.includes('Continued in minutes-2026-12-06.txt'));
  console.log(`   bootstrap payload: ${payload.length} chars, ~${w.estimateTokens(payload)} tokens`);
});
test('REAL: Dec 6 minutes split under both caps', { skip: !have('minutes-2026-12-06.txt') }, () => {
  const text = read('minutes-2026-12-06.txt');
  const parts = w.splitText(text);
  for (const p of parts) assert.ok(w.fits(p.text), `part ${p.index} over cap`);
  assert.equal(parts.map((p) => p.body).join('\n'), text);
  console.log(`   Dec 6 minutes: ${text.length} chars -> ${parts.length} parts, largest ${Math.max(...parts.map((p) => p.text.length))} chars`);
});
test('REAL: wake note example signature is a copyable beacon (hazard check)', { skip: !have('Common_Room_Wake_message') }, () => {
  const note = read('Common_Room_Wake_message');
  assert.ok(note.includes('— Aster, Common Room member'), 'example signature present in the note');
  // Documented finding: the example names a real member, so a lazy copy passes for Aster.
  assert.ok(w.hasBeacon('x\n— Aster, Common Room member', 'Aster'));
});
