import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {cashQueueControls,prioritizeCashQueueRows} from '../src/lib/cash-custody.ts';

const queue=fs.readFileSync('src/app/cash-collections/action-queue/page.tsx','utf8');
const health=fs.readFileSync('src/app/operations-health/page.tsx','utf8');
const cash=fs.readFileSync('src/app/cash-collections/page.tsx','utf8');

test('cash action queue contains current unresolved work only',()=>{
 assert.match(queue,/gte\("collected_at",cutoff\)/);
 assert.match(queue,/voided_at/);
 assert.match(queue,/custody_status\.in\.\(removed,in_storage,counted\)/);
 assert.match(queue,/reconciliation_status\.eq\.variance_review/);
 assert.match(queue,/Current cash only/);
});

test('cash queue derives the next action from the existing custody workflow',()=>{
 for(const label of ['Owner variance decision','Receive into storage','Count stored cash','Compare with VMS'])assert.ok(queue.includes(label));
 assert.match(queue,/\/cash-collections\/"/);
 assert.match(queue,/Open & complete/);
});

test('zero cash action buckets are hidden',()=>{
 assert.match(queue,/filter\(\(\[,count\]\)=>Number\(count\)>0\)/);
 assert.match(queue,/No current cash actions need attention/);
});

test('Data Health and Cash Custody link to the action queue',()=>{
 assert.match(health,/\/cash-collections\/action-queue/);
 assert.match(cash,/Action queue/);
 assert.match(cash,/\/cash-collections\/action-queue/);
});

test('cash queue uses actual stage clocks and preserves the stricter existing custody targets',()=>{
 const now=new Date('2026-12-03T12:00:00+02:00');
 const control=(row)=>cashQueueControls(row,now);
 assert.equal(control({custody_status:'removed',collected_at:'2026-12-03T10:01:00+02:00'}).handoffOverdue,false);
 assert.equal(control({custody_status:'removed',collected_at:'2026-12-03T10:00:00+02:00'}).handoffOverdue,true);
 assert.equal(control({custody_status:'removed',collected_at:'2026-12-03T10:00:00+02:00'}).removalAge,'2h');
 const freshStorage=control({custody_status:'in_storage',collected_at:'2026-12-01T10:00:00+02:00',storage_received_at:'2026-12-03T11:00:00+02:00'});
 assert.equal(freshStorage.countOverdue,false);assert.equal(freshStorage.stageAge,'1h');
 assert.equal(control({custody_status:'in_storage',storage_received_at:'2026-12-02T12:00:00+02:00'}).countOverdue,true);
 assert.equal(control({custody_status:'in_storage',collected_at:'2026-12-01T10:00:00+02:00'}).countOverdue,false);
 assert.equal(control({custody_status:'counted',storage_received_at:'2026-12-01T10:00:00+02:00'}).countOverdue,false);
 assert.equal(control({custody_status:'counted',collected_at:'2026-11-30T12:00:00+02:00'}).openThreeDays,true);
});

test('urgent custody controls outrank older routine reviews and sorting is stable and non-mutating',()=>{
 const now=new Date('2026-12-03T12:00:00+02:00');
 const make=(id,status,collected_at,storage_received_at)=>{const row={id,custody_status:status,collected_at,storage_received_at};return {...row,control:cashQueueControls(row,now)};};
 const input=[
  make('old','counted','2026-11-29T12:00:00+02:00'),
  make('count','in_storage','2026-12-02T10:00:00+02:00','2026-12-02T11:00:00+02:00'),
  make('handoff','removed','2026-12-03T08:00:00+02:00'),
  make('fresh','removed','2026-12-03T11:30:00+02:00'),
 ];
 assert.deepEqual(prioritizeCashQueueRows(input).map(r=>r.id),['handoff','count','old','fresh']);
 assert.deepEqual(input.map(r=>r.id),['old','count','handoff','fresh']);
 const unknown={id:'unknown',collected_at:'bad',control:cashQueueControls({},now)};
 assert.equal(prioritizeCashQueueRows([unknown,input[3]])[0].id,'fresh');
});

test('queue exposes stage deadlines, physical seal evidence and unique row navigation',()=>{
 assert.ok(queue.includes('cashQueueControls(row,now)'));
 assert.ok(queue.includes('prioritizeCashQueueRows(rows.filter'));
 assert.ok(queue.includes('Storage handoff overdue · 2h+'));
 assert.ok(queue.includes('Physical count overdue · 24h+'));
 assert.ok(queue.includes('storage_received_at,storage_seal_condition,count_seal_condition'));
 assert.ok(queue.includes('a.label==="Seal exception"'));
 assert.ok(queue.includes('Delays are custody controls, not evidence of missing money.'));
 assert.ok(queue.includes('id={"cash-action-"+row.id}'));
 assert.ok(queue.includes('"#cash-action-"+items[0].id'));
 assert.ok(!queue.includes('id={row.action.key}'));
 assert.ok(queue.includes('since the start of this Libya cash month'));
});
