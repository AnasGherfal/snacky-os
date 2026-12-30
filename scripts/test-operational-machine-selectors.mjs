import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const read=p=>fs.readFileSync(p,'utf8');
test('new operational machine choices select active status, not merely non-inactive or connected',()=>{
  for(const path of ["src/app/issues/new/page.tsx","src/app/cash-collections/new/page.tsx","src/app/cash-handling/page.tsx","src/app/machine-slots/new/page.tsx","src/app/finance/transactions/new/page.tsx","src/app/inventory/machine-storage/page.tsx","src/app/payroll/distances/page.tsx"]){
    const source=read(path);
    assert.match(source,/\.eq\(["']status["'],\s*["']active["']\)/,path);
    assert.doesNotMatch(source,/\.neq\(["']status["'],\s*["']inactive["']\)/,path);
    assert.doesNotMatch(source,/\.eq\(["']vms_online_status["'],\s*["']1["']\)/,path);
  }
});
test('CRM new issue options exclude retired and out-of-service records but preserve the linked machine on existing issues',()=>{
  const form=read('src/components/CrmRecordForms.tsx');
  assert.match(form,/m\.status==='active'\|\|\(row&&m\.id===\(d\.machine_id\?\?row\.machine_id\)\)/);
  assert.match(form,/const machineValue=machineOptions\.some/);
  assert.doesNotMatch(form,/\.\.\.\(context\.options\.machines\?\?\[\]\)\.map/);
  assert.match(read('src/components/CrmWorkspace.tsx'),/m\.status==='active'\|\|m\.id===filters\.machine_id/);
});
test('fleet list defaults to active and retains explicit management access to other statuses',()=>{
  const page=read('src/app/machines/page.tsx');
  assert.match(page,/\?params\.status:"active"/);
  assert.match(page,/if\(status!=="all"\)query=query\.eq\("status",status\)/);
  assert.match(page,/<option value="all">/);
});
