#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

function time(v, field) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v))
    throw new Error(field + ' must be a UTC timestamp');
  const t = Date.parse(v);
  if (!Number.isFinite(t) || new Date(t).toISOString() !== (v.length === 20 ? v.replace('Z','.000Z') : v))
    throw new Error(field + ' is invalid');
  return t;
}
function id(s, f) {
  if (typeof s !== 'string' || !s.trim() || s !== s.trim()) throw new Error(f + ' must be a nonempty trimmed string');
  return s;
}
function readRows(rows, kind, cutoff) {
  if (!Array.isArray(rows)) throw new Error(kind + ' must be an array');
  const events = new Map(), seen = new Map();
  let future = 0, duplicate = 0;
  const field = kind === 'deliveries' ? 'attemptId' : 'receiptId';
  for (const [i, r] of rows.entries()) {
    const f = kind + '[' + i + ']';
    if (!r || Array.isArray(r) || typeof r !== 'object') throw new Error(f + ' must be an object');
    const rowId = id(r[field], f + '.' + field), eventId = id(r.eventId, f + '.eventId');
    if (typeof r.hash !== 'string' || !/^[a-f0-9]{64}$/.test(r.hash)) throw new Error(f + '.hash must be lowercase SHA-256 hex');
    const t = time(r.at, f + '.at');
    const signature = JSON.stringify([eventId, r.hash, t]);
    if (seen.has(rowId)) {
      if (seen.get(rowId) !== signature) throw new Error(f + ': reused ' + field + ' disagrees with earlier row');
      duplicate++;
      continue;
    }
    seen.set(rowId, signature);
    if (t > cutoff) { future++; continue; }
    if (!events.has(eventId)) events.set(eventId, []);
    events.get(eventId).push({time:t, hash:r.hash, id:rowId});
  }
  return {events, future, duplicate};
}
const sorted = xs => [...xs].sort((a,b) => a.time-b.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const iso = t => new Date(t).toISOString();
export function reconcile(data) {
  if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error('input must be an object');
  const asOf = time(data.asOf, 'asOf');
  const seconds = data.deadlineSeconds;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 31_536_000)
    throw new Error('deadlineSeconds must be an integer from 1 to 31536000');
  const {deliveries, receipts} = data;
  const left = readRows(deliveries, 'deliveries', asOf), right = readRows(receipts, 'receipts', asOf);
  const results = [], counts = {};
  for (const eventId of [...new Set([...left.events.keys(), ...right.events.keys()])].sort()) {
    const attempts = sorted(left.events.get(eventId) ?? []), arrivals = sorted(right.events.get(eventId) ?? []);
    const first = attempts[0], deadline = first ? first.time + seconds * 1000 : null;
    const hashes = new Set([...attempts, ...arrivals].map(x => x.hash));
    const matching = first ? arrivals.find(r => r.hash === first.hash && r.time >= first.time) : null;
    const reasons = [];
    if (hashes.size > 1) reasons.push('HASH_DISAGREEMENT');
    if (first && arrivals.some(r => r.time < first.time)) reasons.push('RECEIPT_BEFORE_DELIVERY');
    if (arrivals.length > 1) reasons.push('MULTIPLE_RECEIPTS');
    const status = !first ? 'ORPHAN' : reasons.some(r => r !== 'MULTIPLE_RECEIPTS') ? 'CONFLICT'
      : matching ? (matching.time <= deadline ? 'ON_TIME' : 'LATE')
      : asOf >= deadline ? 'OVERDUE' : 'PENDING';
    counts[status] = (counts[status] ?? 0) + 1;
    const retryCount = first ? attempts.filter(a => a.hash === first.hash).length - 1 : 0;
    results.push({eventId,status,attemptIds:attempts.map(a=>a.id),receiptIds:arrivals.map(a=>a.id),retryCount,
      firstDeliveryAt:first ? iso(first.time) : null, deadlineAt:deadline === null ? null : iso(deadline),
      matchedReceiptId:matching?.id ?? null, reasons});
  }
  return {asOf:iso(asOf), counts, ignored:{futureDeliveries:left.future,futureReceipts:right.future,
    duplicateDeliveryRows:left.duplicate,duplicateReceiptRows:right.duplicate}, results};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), strict = args[0] === '--strict';
    if (strict) args.shift();
    if (args.length !== 1) throw new Error('usage: node reconcile.mjs [--strict] <input.json>');
    const result = reconcile(JSON.parse(readFileSync(args[0], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    if (strict && result.results.some(r => !['ON_TIME','PENDING'].includes(r.status) || r.reasons.length)) process.exitCode = 1;
  } catch(e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
