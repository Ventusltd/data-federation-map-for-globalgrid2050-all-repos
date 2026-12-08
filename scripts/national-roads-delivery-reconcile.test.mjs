import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reconcileReceipts} from './national-roads-delivery-reconcile.mjs';
import {verifyBatch} from './national-roads-delivery-batch.mjs';
const bytes=x=>Buffer.from(JSON.stringify(x));
const hash=b=>createHash('sha256').update(b).digest('hex');
const h=s=>s.repeat(64);
const data=Buffer.from('PAR1fixture-data-PAR1');
const origin='https://www.globalgrid2050.com';
const policy={default_cdn_file_ceiling_bytes:20_000_000};
const budget={maxRequests:10,maxExpectedBytes:1000,minGapMs:1,maxRunMs:10000,fileTimeoutMs:5000,requireRange:false};
const p=id=>({file_id:id,partition_id:'tile:'+id,repository:'Ventusltd/roads-national',commit:'a'.repeat(40),path:'data/'+id+'.parquet',bytes:data.length,sha256:hash(data),url:'https://cdn.jsdelivr.net/gh/Ventusltd/roads-national@'+'a'.repeat(40)+'/data/'+id+'.parquet'});
const provenance={generation:'g1',schema_version:'v1',canonical_sha256:h('b'),source_sha256:h('c'),quarantine_ledger_sha256:h('d')};
const fixture=()=>{
 const inv={schema:'globalgrid2050.national_roads.inventory_adapter.v1',...provenance,files:['a','b','c'].map(p)};
 const inventoryBytes=bytes(inv);
 const cat={schema:'globalgrid2050.national_roads.catalogue_adapter.v1',...provenance,inventory_sha256:hash(inventoryBytes),files:['a','b','c'].map(p)};
 const catalogueBytes=bytes(cat);
 const planBytes=bytes({schema:'globalgrid2050.national_roads.federation_plan.v1',publication_enabled:false,source:{sha256:h('c')},policy});
 return {inventoryBytes,catalogueBytes,planBytes,pins:{inventory:hash(inventoryBytes),catalogue:hash(catalogueBytes),plan:hash(planBytes)},origin,requireRange:false,maxAgeMs:60000};
};
const full=(body=data,status=200,headers={})=>new Response(body,{status,headers:{'Access-Control-Allow-Origin':'*',...headers}});
const batch=async(ids,fetchImpl=async()=>full(),b=budget)=>verifyBatch(ids.map(p),policy,b,{origin,fetchImpl});
const wrap=b=>{const v=bytes(b);return {bytes:v,pin:hash(v)}};
const run=(batches=[],extra={})=>reconcileReceipts({...fixture(),batches:batches.map(wrap),nowMs:Date.now(),...extra});
test('no prior batches returns exact pending pins and no HTTP envelope',()=>{
 const r=run();assert.deepEqual(r.pending_pins.map(x=>x.file_id),['a','b','c']);assert.equal(r.http_bundle,null);assert.equal(r.automatic_resume,false);
});
test('real batch producer partial and successful receipts reconcile, no repeated verified file',async()=>{
 const one=await batch(['a','b'],async(url)=>url.endsWith('/b.parquet')?full(null,404):full());
 const r=run([one]);assert.equal(r.verified_files,1);assert.deepEqual(r.pending_pins.map(x=>x.file_id),['b','c']);
 const two=await batch(['b','c']);const all=run([one,two]);
 assert.equal(all.complete,true);assert.equal(all.http_bundle.schema,'globalgrid2050.national_roads.http_receipts.v1');
 assert.deepEqual(all.http_bundle.files.map(x=>x.file_id),['a','b','c']);
 assert.equal(all.http_bundle.inventory_sha256,fixture().pins.inventory);
 assert.equal(all.http_bundle.files[0].cors_header_verified,true);assert.equal(all.http_bundle.files[0].browser_readback_verified,undefined);
 assert.equal(all.publication_enabled,false);assert.equal(all.navigation_allowed,false);
});
test('tampered trusted digest rejected',async()=>{
 const b=wrap(await batch(['a']));b.bytes=Buffer.concat([b.bytes,Buffer.from(' ')]);
 assert.throws(()=>reconcileReceipts({...fixture(),batches:[b],nowMs:Date.now()}),/digest/);
});
test('duplicate batch and duplicate verified file rejected',async()=>{
 const b=await batch(['a']);assert.throws(()=>run([b,b]),/Duplicate batch/);
 const c=structuredClone(b);c.duration_ms+=1;assert.throws(()=>run([b,c]),/Duplicate verified/);
});
test('wrong locator, receipt origin and unknown file rejected',async()=>{
 const b=await batch(['a']);
 for(const mutate of [x=>x.files[0].receipt.sha256=h('f'),x=>x.files[0].receipt.origin='https://wrong.test',x=>x.files[0].commit='f'.repeat(40)]){
  const c=structuredClone(b);mutate(c);assert.throws(()=>run([c]),/mismatch|evidence/);
 }
 assert.throws(()=>run([structuredClone(b)],{origin:'https://wrong.test'}),/origin/);
 assert.throws(()=>run([b],{nowMs:Date.parse(b.started_at)-1}),/chronology/);
 assert.throws(()=>run([b],{maxAgeMs:0}),/freshness/);
 const outside=await batch(['d']);assert.throws(()=>run([outside]),/Unknown/);
});
test('stale receipts and missing range evidence remain pending',async()=>{
 const b=await batch(['a','b','c']);
 const stale=run([b],{nowMs:Date.parse(b.finished_at)+60001});assert.equal(stale.verified_files,0);assert.equal(stale.http_bundle,null);
 assert.equal(run([b],{requireRange:true}).pending_files,3);
});
test('provider cooldown and unknown Retry-After block automatic resume and bundle',async()=>{
 const b=await batch(['a'],async()=>full(null,429,{'Retry-After':'180'}));
 const r=run([b]);assert.equal(r.provider_holds[0].reason,'provider_cooldown');assert.equal(r.automatic_resume,false);
 const later=run([b],{nowMs:Date.parse(b.finished_at)+181000});assert.equal(later.provider_holds.length,0);
 const c=await batch(['a'],async()=>full(null,503));
 assert.equal(run([c],{nowMs:Date.parse(c.finished_at)+999999}).provider_holds[0].reason,'provider_review_required');
});
test('inconsistent counts, status, request budgets or receipt chronology rejected',async()=>{
 const b=await batch(['a']);
 for(const mutate of [x=>x.verified_files=0,x=>x.actual_requests_started=0,x=>x.expected_payload_bytes=1,x=>x.stop={reason:'provider_deferred'},x=>x.files[0].receipt.verified_at='2000-01-01T00:00:00.000Z']){
  const c=structuredClone(b);mutate(c);assert.throws(()=>run([c]),/mismatch|evidence/);
 }
});
test('current catalogue and inventory generation must match',()=>{
 const f=fixture();const c=JSON.parse(f.catalogueBytes);c.generation='g2';f.catalogueBytes=bytes(c);f.pins.catalogue=hash(f.catalogueBytes);
 assert.throws(()=>run([],f),/generation/);
});
