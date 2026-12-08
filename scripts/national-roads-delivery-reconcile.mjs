#!/usr/bin/env node
// Offline reconciliation of trusted, completed/partial batch receipts.
// Produces pending pins or the peer's HTTP envelope; does not fetch or publish.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {deliveryURL} from './national-roads-delivery.mjs';
import {preflight} from './national-roads-delivery-batch.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const id=s=>typeof s==='string'&&/^[A-Za-z0-9_.:/-]{1,240}$/.test(s);
const need=(ok,msg)=>{if(!ok)throw Error(msg)};
const eq=(a,b,keys,label)=>{for(const k of keys)need(a[k]===b[k],label+' mismatch: '+k)};
const provenance=['generation','schema_version','canonical_sha256','source_sha256','quarantine_ledger_sha256'];
const loc=['repository','commit','path','bytes','sha256'];
const scope='single-file HTTP readback; not browser, DuckDB, capacity or national coverage proof';
function parse(bytes,pin,label){
  need(sha(pin)&&hash(bytes)===pin,label+' trusted digest mismatch');return JSON.parse(bytes);
}
function index(rows,label){
  need(Array.isArray(rows),label+' array required');const m=new Map();
  for(const row of rows){need(id(row?.file_id)&&!m.has(row.file_id),label+' duplicate/invalid file ID');m.set(row.file_id,row)}
  return m;
}
function instant(s,label){
  need(typeof s==='string'&&Number.isFinite(Date.parse(s)),label+' invalid time');
  const t=Date.parse(s);need(new Date(t).toISOString()===s,label+' noncanonical time');return t;
}
export function reconcileReceipts({inventoryBytes,catalogueBytes,planBytes,pins,batches,
    origin,requireRange,maxAgeMs,nowMs}){
  const inv=parse(inventoryBytes,pins.inventory,'inventory');
  const cat=parse(catalogueBytes,pins.catalogue,'catalogue');
  const plan=parse(planBytes,pins.plan,'plan');
  let u;try{u=new URL(origin)}catch{throw Error('Explicit HTTPS origin required')}
  need(u.protocol==='https:'&&u.origin===origin&&typeof requireRange==='boolean'&&
    Number.isSafeInteger(maxAgeMs)&&maxAgeMs>0&&Number.isSafeInteger(nowMs)&&nowMs>=0&&nowMs<=8.64e15,'Explicit origin, freshness and clock required');
  need(inv.schema==='globalgrid2050.national_roads.inventory_adapter.v1'&&
    cat.schema==='globalgrid2050.national_roads.catalogue_adapter.v1'&&
    plan.schema==='globalgrid2050.national_roads.federation_plan.v1'&&plan.publication_enabled===false,'Candidate schemas required');
  need(id(inv.generation)&&id(inv.schema_version)&&provenance.slice(2).every(k=>sha(inv[k]))&&
    inv.source_sha256===plan.source?.sha256,'Generation provenance required');
  eq(inv,cat,provenance,'generation');
  need(cat.inventory_sha256===pins.inventory,'Catalogue inventory pin mismatch');
  const expected=index(inv.files,'inventory'), listed=index(cat.files,'catalogue');
  need(expected.size>0&&expected.size===listed.size,'File cardinality mismatch');
  const all=new Map(),physical=new Set();
  for(const [k,f] of expected){
    const p=listed.get(k);need(p&&id(f.partition_id),'Missing catalogue file or partition ID');
    eq(f,p,['partition_id','bytes','sha256'],k);
    const url=deliveryURL(p,plan.policy), location=p.repository.toLowerCase()+'@'+p.commit+'/'+p.path;
    need(p.url===url&&!physical.has(location),'Invalid/duplicate immutable location');
    physical.add(location);all.set(k,{file_id:k,partition_id:f.partition_id,...Object.fromEntries(loc.map(x=>[x,p[x]])),url});
  }
  need(Array.isArray(batches),'Batch list required');
  const verified=new Map(), seenDigests=new Set(), holds=[];
  for(const {bytes,pin} of batches){
    need(!seenDigests.has(pin),'Duplicate batch digest');seenDigests.add(pin);
    const b=parse(bytes,pin,'batch');
    need(b.schema==='globalgrid2050.national_roads.delivery_batch_receipt.v1'&&b.origin===origin&&
      b.publication_enabled===false&&b.navigation_allowed===false,'Batch scope/origin mismatch');
    const start=instant(b.started_at,'batch start'),end=instant(b.finished_at,'batch end');
    need(start<=end&&end<=nowMs,'Batch chronology invalid');
    const rows=index(b.files,'batch');
    const pre=preflight(b.files,plan.policy,b.budget);
    need(pre.expectedRequests===b.expected_requests&&pre.expectedBytes===b.expected_payload_bytes&&
      Number.isSafeInteger(b.actual_requests_started)&&b.actual_requests_started>=0&&
      b.actual_requests_started<=pre.expectedRequests,'Batch budget/accounting mismatch');
    let good=0,bad=0,unattempted=0,fullBytes=0,ended=false,failedId=null;
    // The runner's sorted file order is part of the receipt.
    need(pre.entries.every((p,i)=>p.file_id===b.files[i].file_id),'Batch order mismatch');
    for(const [k,row] of rows){
      const p=all.get(k);need(p,'Unknown batch file: '+k);
      eq(p,row,['partition_id',...loc],k);
      if(row.status==='verified'){
        need(!ended,'Verified entry after stop');
        good++;fullBytes+=row.bytes;
        const h=row.receipt;need(h,'Missing HTTP receipt');
        eq(p,h,[...loc,'url'],k);
        const t=instant(h.verified_at,'HTTP receipt');
        need(h.origin===origin&&h.http_status===200&&h.cors_header_verified===true&&h.scope===scope&&
          ['verified_prefix_only','not_requested'].includes(h.range)&&
          (!b.budget.requireRange||h.range==='verified_prefix_only')&&t>=start&&t<=end,'Invalid HTTP evidence');
        const fresh=nowMs-t<=maxAgeMs&&(!requireRange||h.range==='verified_prefix_only');
        const previous=verified.get(k);
        need(!(previous?.fresh&&fresh),'Duplicate verified file evidence: '+k);
        // Keep a single qualifying receipt, regardless of batch input order.
        // Older stale or range-inadequate evidence remains in its original batch.
        if(!previous||(!previous.fresh&&fresh))verified.set(k,{fresh,row:{
          file_id:k,...Object.fromEntries([...loc,'url','origin','http_status','cors_header_verified','range','verified_at','scope'].map(field=>[field,h[field]]))}});
      }else if(row.status==='failed'){
        need(!ended&&typeof row.error==='string'&&row.error.length>0&&!row.receipt,'Invalid failed entry');
        ended=true;bad++;failedId=k;
      }else if(row.status==='unattempted'){
        need(!row.receipt,'Unattempted entry contains evidence');ended=true;unattempted++;
      }else need(false,'Invalid batch status');
    }
    need(good===b.verified_files&&bad===b.failed_files&&unattempted===b.unattempted_files&&
      fullBytes===b.verified_full_file_bytes&&b.actual_requests_started>=good*(b.budget.requireRange?2:1)&&
      b.complete===(bad===0&&unattempted===0)&&
      (b.complete?b.stop===null:b.stop&&b.stop.file_id===failedId),'Batch status/count mismatch');
    if(!b.complete){
      need(['provider_deferred','delivery_failed','cancelled_or_deadline'].includes(b.stop.reason),'Invalid stop reason');
      if(b.stop.reason==='provider_deferred'){
        need(bad===1,'Provider stop requires failed file');
        const t=b.stop.retry_not_before===null?null:instant(b.stop.retry_not_before,'Retry-After');
        if(t===null||t>nowMs)holds.push({batch_sha256:pin,file_id:failedId,retry_after:b.stop.retry_after,
          retry_not_before:b.stop.retry_not_before,reason:t===null?'provider_review_required':'provider_cooldown'});
      }
    }
  }
  const keys=[...all.keys()].sort(),pending=[],httpFiles=[];
  for(const k of keys){
    const v=verified.get(k);if(v?.fresh)httpFiles.push(v.row);
    else pending.push(all.get(k));
  }
  holds.sort((a,b)=>a.batch_sha256<b.batch_sha256?-1:a.batch_sha256>b.batch_sha256?1:0);
  const complete=pending.length===0&&holds.length===0;
  return {schema:'globalgrid2050.national_roads.delivery_reconciliation.v1',
    inventory_sha256:pins.inventory,catalogue_sha256:pins.catalogue,plan_sha256:pins.plan,
    batch_sha256s:[...seenDigests].sort(),origin,require_range:requireRange,max_age_ms:maxAgeMs,
    checked_at:new Date(nowMs).toISOString(),verified_files:httpFiles.length,
    pending_files:pending.length,provider_holds:holds,complete,
    pending_pins:pending,automatic_resume:false,publication_enabled:false,navigation_allowed:false,
    http_bundle:complete?{schema:'globalgrid2050.national_roads.http_receipts.v1',
      ...Object.fromEntries(provenance.map(k=>[k,inv[k]])),inventory_sha256:pins.inventory,origin,files:httpFiles}:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [specPath]=process.argv.slice(2);
  need(process.argv.length===3,'Usage: node national-roads-delivery-reconcile.mjs SPEC_JSON');
  const s=JSON.parse(readFileSync(specPath,'utf8'));
  const receipt=reconcileReceipts({inventoryBytes:readFileSync(s.inventory),catalogueBytes:readFileSync(s.catalogue),
    planBytes:readFileSync(s.plan),pins:s.pins,batches:s.batches.map(b=>({bytes:readFileSync(b.path),pin:b.sha256})),
    origin:s.origin,requireRange:s.requireRange,maxAgeMs:s.maxAgeMs,nowMs:Date.now()});
  console.log(JSON.stringify(receipt,null,2));
  if(!receipt.complete)process.exitCode=1;
}
