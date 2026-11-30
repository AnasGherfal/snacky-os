import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const cron=fs.readFileSync('src/app/api/cron/xy-vms/route.ts','utf8');
const list=fs.readFileSync('src/app/machines/page.tsx','utf8');
const detail=fs.readFileSync('src/app/machines/[id]/page.tsx','utf8');
const dashboard=fs.readFileSync('src/app/machines-dashboard/page.tsx','utf8');

test('hourly XY scheduler refreshes machine status in the same invocation',()=>{
 assert.match(cron,/syncXyMachineStatus/);
 assert.match(cron,/machineStatusSync/);
 assert.doesNotMatch(cron,/setInterval\s*\(|new\s+cron\b|\bschedule\s*\(/);
});

test('machine list and detail use timestamp-aware XY health separately from operating status',()=>{
 const connection=fs.readFileSync('src/lib/machine-connection-state.ts','utf8');
 assert.match(list,/XY status/);
 assert.match(list,/machineConnectionState\(m,now\)/);
 assert.match(list,/machineConnectionLabel/);
 assert.match(list,/StatusBadge status=\{m.status\}/);
 assert.match(detail,/XY connection/);
 assert.match(detail,/machineConnectionState\(machine\)/);
 assert.match(detail,/vms_temperature_raw/);
 assert.match(connection,/XY reported online/);
 assert.match(connection,/XY reported offline/);
 assert.match(connection,/last_vms_status_at/);
 assert.match(connection,/XY status outdated/);
});

test('machine dashboard shares connection health and never counts stale or missing reports as offline',()=>{
 assert.match(dashboard,/XY machine health/);
 assert.match(dashboard,/machineConnectionState\(machine, now\)/);
 assert.match(dashboard,/row.xyState==="online"/);
 assert.match(dashboard,/row.xyState==="offline"/);
 assert.match(dashboard,/\["stale","unknown","never_reported"\]\.includes\(row.xyState\)/);
 assert.match(dashboard,/filter\(\(\[,value\]\)=>Number\(value\)>0\)/);
 assert.doesNotMatch(dashboard,/last_vms_status_at\?\?machine.vms_last_synced_at/);
});

test('XY machine health uses merchant-scoped live machine list when detail API returns empty',()=>{
 const sync=fs.readFileSync('src/lib/xy-vms-sync.ts','utf8');
 const begin=sync.indexOf('async function syncMachineStatusWork');
 const end=sync.indexOf('async function testOfficialEndpoint',begin);
 const block=sync.slice(begin,end);
 assert.match(block,/callXyApi\("queryMachine", \{ shbh: context\.config\.merchantId \}\)/);
 assert.doesNotMatch(block,/callXyApi\("queryMachineState"/);
 assert.match(block,/last_vms_status_at: context\.capturedAt/);
 assert.match(block,/missing from the current XY merchant/);
 assert.match(block,/vms_temperature_raw: null/);
});
