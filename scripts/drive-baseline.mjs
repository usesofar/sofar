#!/usr/bin/env node
// drive-cost 1.1: per-session token split for driven runs, read from the
// Claude Code transcripts the handoff events point at. The handoff event
// only records summed ctx; this recovers cache read / cache write / output,
// turns and peak ctx. Usage: node scripts/drive-baseline.mjs <initiative>
// <transcript-dir> <run-prefix>...
import fs from 'node:fs';

const [initiative, dir, ...prefixes] = process.argv.slice(2);
const events = fs
  .readFileSync(`.sofar/initiatives/${initiative}/events.jsonl`, 'utf8')
  .split('\n')
  .filter(Boolean)
  .flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

// Opus list price per MTok: input 5, cache write (5m) 6.25, cache read 0.5, output 25.
const PRICE = { input: 5, write: 6.25, read: 0.5, output: 25 };

function usageOf(sessionId) {
  const file = `${dir}/${sessionId}.jsonl`;
  const byMessage = new Map();
  if (!fs.existsSync(file)) return byMessage;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = entry.message;
    // Streamed chunks of one API response share message.id; keep the last.
    if (entry.type === 'assistant' && msg?.usage && msg.id) byMessage.set(msg.id, msg.usage);
  }
  return byMessage;
}

const rows = [];
for (const e of events) {
  if (e.type !== 'handoff') continue;
  const p = e.payload;
  if (!prefixes.some((pre) => p.run.startsWith(pre))) continue;
  const r = { run: p.run.slice(0, 8), session: p.session_id.slice(0, 8), task: p.task, reason: p.reason, logged: p.tokens, turns: 0, input: 0, read: 0, write: 0, output: 0, peak: 0 };
  for (const u of usageOf(p.session_id).values()) {
    const input = u.input_tokens ?? 0;
    const read = u.cache_read_input_tokens ?? 0;
    const write = u.cache_creation_input_tokens ?? 0;
    r.turns += 1;
    r.input += input;
    r.read += read;
    r.write += write;
    r.output += u.output_tokens ?? 0;
    r.peak = Math.max(r.peak, input + read + write);
  }
  r.ctx = r.input + r.read + r.write;
  r.usd = (r.input * PRICE.input + r.write * PRICE.write + r.read * PRICE.read + r.output * PRICE.output) / 1e6;
  rows.push(r);
}

const m = (n) => `${(n / 1e6).toFixed(2)}M`;
const k = (n) => `${Math.round(n / 1e3)}k`;
console.log('run       session   task reason         turns  ctx      logged   cacheR   cacheW   out   peak   read%  $');
for (const r of rows) {
  console.log(
    [r.run, r.session, r.task.padEnd(4), r.reason.padEnd(13), String(r.turns).padStart(5), m(r.ctx).padStart(7), m(r.logged).padStart(7), m(r.read).padStart(7), m(r.write).padStart(7), k(r.output).padStart(5), k(r.peak).padStart(5), ((100 * r.read) / (r.ctx || 1)).toFixed(1).padStart(5), r.usd.toFixed(2).padStart(6)].join('  '),
  );
}
for (const pre of prefixes) {
  const rr = rows.filter((r) => r.run.startsWith(pre.slice(0, 8)));
  const sum = (key) => rr.reduce((a, r) => a + r[key], 0);
  console.log(`TOTAL ${pre}: ${rr.length} sessions, ${sum('turns')} turns, ctx ${m(sum('ctx'))}, cacheR ${m(sum('read'))}, cacheW ${m(sum('write'))}, out ${k(sum('output'))}, $${sum('usd').toFixed(2)}`);
}
