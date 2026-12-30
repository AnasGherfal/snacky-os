import test from 'node:test'
import assert from 'node:assert/strict'
import {routeEvidence,reusablePreview} from '../src/lib/route-evidence.ts'
test('50 machines and reservation rows beyond the first API page are included',async()=>{
 const all=Array.from({length:3001},(_,i)=>({id:String(i),qty:i===3000?16:0}))
 const rows=await routeEvidence(async(a,b)=>({data:all.slice(a,b+1),count:all.length,error:null}))
 assert.equal(rows.data.reduce((n,r)=>n+r.qty,0),16)
})
test('a truncated or changing result is not an empty reservation list',async()=>{
 for(const mode of ['short','changed','duplicate']){
 const rows=await routeEvidence(async(a,b)=>({data:Array.from({length:mode==='short'?1:b-a+1},(_,i)=>({id:String(mode==='duplicate'?i:i+a)})),count:a&&mode==='changed'?601:600,error:null}))
 assert.equal(rows.data,null)
 assert.ok(rows.error)
 }
})
test('forced refresh, future stock and stale previews cannot reuse cached plans',()=>{
 const now=Date.now(),iso=offset=>new Date(now+offset).toISOString()
 assert.ok(reusablePreview(iso(-1),iso(-2),now))
 for(const [age,stock,force] of [[-3600000,-2,false],[-1,1,false],[-1,-1,true],[-1,-7200001,false]])assert.equal(reusablePreview(iso(age),iso(stock),now,force),false)
})
