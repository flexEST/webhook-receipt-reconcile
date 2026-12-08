import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reconcile} from './reconcile.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('./examples/batch.json',import.meta.url)));
const row = (result,id) => result.results.find(r=>r.eventId===id);
test('demo partitions six incident outcomes and identifies a matching retry',()=>{
  const r=reconcile(fixture());
  assert.deepEqual(r.counts,{ON_TIME:1,LATE:1,OVERDUE:1,PENDING:1,CONFLICT:1,ORPHAN:1});
  assert.equal(row(r,'order-101').retryCount,1);
  assert.equal(row(r,'order-101').matchedReceiptId,'r1');
  assert.equal(r.ignored.futureReceipts,1);
});
test('a retry does not restart the deadline; receipt exactly at deadline is timely',()=>{
  const input=fixture();
  input.receipts[0].at='2026-01-02T11:58:00Z';
  assert.equal(row(reconcile(input),'order-101').status,'ON_TIME');
  input.receipts[0].at='2026-01-02T11:58:01Z';
  assert.equal(row(reconcile(input),'order-101').status,'LATE');
});
test('receipt earlier than every delivery is flagged rather than matched',()=>{
  const input=fixture();
  input.receipts[0].at='2026-01-02T11:54:00Z';
  assert.deepEqual(row(reconcile(input),'order-101').reasons,['RECEIPT_BEFORE_DELIVERY']);
});
test('exact duplicate log rows are ignored but meaningfully distinct receipts are flagged',()=>{
  const input=fixture();
  input.receipts.push({...input.receipts[0]},{...input.receipts[0],receiptId:'r99'});
  const r=reconcile(input);
  assert.equal(r.ignored.duplicateReceiptRows,1);
  assert.deepEqual(row(r,'order-101').reasons,['MULTIPLE_RECEIPTS']);
});
test('conflicting reuse of a receipt ID is invalid',()=>{
  const input=fixture();
  input.receipts.push({...input.receipts[0],hash:'c'.repeat(64)});
  assert.throws(()=>reconcile(input),/reused receiptId/);
});
test('events with only future deliveries do not leak into historical reports',()=>{
  const input=fixture();
  input.deliveries[0].at=input.deliveries[1].at='2026-01-02T12:01:00Z';
  const r=reconcile(input);
  assert.equal(r.ignored.futureDeliveries,2);
  assert.equal(row(r,'order-101').status,'ORPHAN');
});
test('stable report for shuffled input',()=>{
  const input=fixture();
  const original=reconcile(input);
  input.deliveries.reverse(); input.receipts.reverse();
  assert.deepEqual(reconcile(input),original);
});
test('CLI report and strict error statuses',()=>{
  const launch=(...args)=>spawnSync(process.execPath,['reconcile.mjs',...args],{encoding:'utf8'});
  const fixturePath='examples/batch.json';
  const r=launch(fixturePath); assert.equal(r.status,0); assert.equal(JSON.parse(r.stdout).counts.CONFLICT,1);
  assert.equal(launch('--strict',fixturePath).status,1);
  assert.equal(launch().status,2);
  const dir=mkdtempSync(join(tmpdir(),'receipt-test-'));
  try {
    const f=join(dir,'bad.json'); const input=fixture(); input.asOf='2026-02-30T12:00:00Z';
    writeFileSync(f,JSON.stringify(input)); const bad=launch(f);
    assert.equal(bad.status,2); assert.match(bad.stderr,/asOf is invalid/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
