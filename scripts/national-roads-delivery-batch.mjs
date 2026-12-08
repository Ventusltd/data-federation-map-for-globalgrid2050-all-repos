#!/usr/bin/env node
// Serial, read-only delivery audit. Never automatically retries or publishes.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {deliveryURL,verifyDelivery} from './national-roads-delivery.mjs';
const fail = msg => {throw new Error(msg)};
const int = (v,min,max) => Number.isSafeInteger(v) && v>=min && v<=max;
const ident = v => typeof v==='string' && /^[A-Za-z0-9_.:/-]{1,240}$/.test(v);
const cmp = (a,b) => a<b?-1:a>b?1:0;

export function preflight(pins,policy,budget) {
  if (!Array.isArray(pins)||!pins.length||!budget||
      !int(budget.maxRequests,1,10000)||!int(budget.maxExpectedBytes,12,Number.MAX_SAFE_INTEGER)||
      !int(budget.minGapMs,1,300000)||!int(budget.maxRunMs,1,3600000)||
      !int(budget.fileTimeoutMs,1,300000)||typeof budget.requireRange!=='boolean')
    fail('Explicit bounded batch policy required');
  // Stop before allocating/sorting an arbitrarily large input or fetching anything.
  const requestsPerFile=budget.requireRange?2:1;
  if(pins.length>Math.floor(budget.maxRequests/requestsPerFile)) fail('Request budget exceeded');
  if((pins.length*requestsPerFile-1)*budget.minGapMs>=budget.maxRunMs) fail('Pacing cannot fit run budget');
  const ids=new Set(), locations=new Set(), entries=[];
  let bytes=0;
  for(const p of pins){
    if(!ident(p?.file_id)||!ident(p.partition_id)||ids.has(p.file_id)) fail('Invalid or duplicate file identity');
    const url=deliveryURL(p,policy);
    const location=p.repository.toLowerCase()+'@'+p.commit+'/'+p.path;
    if(locations.has(location)) fail('Duplicate physical location');
    const cost=p.bytes+(budget.requireRange?4:0);
    if(cost>budget.maxExpectedBytes-bytes) fail('Expected payload budget exceeded');
    bytes+=cost; ids.add(p.file_id); locations.add(location);
    entries.push({file_id:p.file_id,partition_id:p.partition_id,repository:p.repository,commit:p.commit,path:p.path,bytes:p.bytes,sha256:p.sha256,url});
  }
  entries.sort((a,b)=>cmp(a.file_id,b.file_id));
  return {entries,expectedRequests:entries.length*requestsPerFile,expectedBytes:bytes};
}

// Retry-After is recorded, not slept through or retried by this batch.
export function retryNotBefore(value,nowMs){
  if(typeof value!=='string'||!value.trim()||!Number.isFinite(nowMs))return null;
  const v=value.trim();
  // Accept delay-seconds or standard HTTP-date; reject ambiguous Date.parse inputs.
  let target;
  if(/^\d+$/.test(v))target=nowMs+Number(v)*1000;
  else if(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(v))target=Date.parse(v);
  else return null;
  if(!Number.isFinite(target)||Math.abs(target)>8.64e15)return null;
  return new Date(Math.max(nowMs,target)).toISOString();
}

export async function verifyBatch(pins,policy,budget,{origin,fetchImpl=fetch,signal,
  monotonic=()=>performance.now(),wall=()=>Date.now(),
  delay=(ms,s)=>sleep(ms,undefined,{signal:s})}={}){
  const settings={...budget}, channel={...policy};
  const plan=preflight(pins,channel,settings);
  let parsed;
  try {parsed=new URL(origin)}catch{fail('Explicit HTTPS origin required')}
  if(parsed.protocol!=='https:'||parsed.origin!==origin)fail('Explicit HTTPS origin required');
  const deadline=AbortSignal.timeout(settings.maxRunMs);
  const active=signal?AbortSignal.any([signal,deadline]):deadline;
  const started=monotonic(), startedAt=new Date(wall()).toISOString();
  let requests=0,lastStart=null,stop=null;
  const files=[];
  const pacedFetch=async(url,opts)=>{
    const reqSignal=opts.signal?AbortSignal.any([opts.signal,active]):active;
    reqSignal.throwIfAborted();
    if(lastStart!==null){
      const gap=Math.max(0,settings.minGapMs-(monotonic()-lastStart));
      if(gap>0)await delay(Math.ceil(gap),reqSignal);
    }
    reqSignal.throwIfAborted();
    if(monotonic()-started>=settings.maxRunMs)fail('Batch duration exhausted');
    if(requests>=settings.maxRequests)fail('Request budget exhausted');
    // Only one caller is in flight; both full and optional range GETs pass here.
    lastStart=monotonic(); requests++;
    return fetchImpl(url,{...opts,signal:reqSignal});
  };
  for(const p of plan.entries){
    const identity={file_id:p.file_id,partition_id:p.partition_id,repository:p.repository,commit:p.commit,path:p.path,bytes:p.bytes,sha256:p.sha256};
    if(!stop&&(active.aborted||monotonic()-started>=settings.maxRunMs))
      stop={reason:'cancelled_or_deadline',file_id:null};
    if(stop){files.push({...identity,status:'unattempted'});continue}
    try{
      const receipt=await verifyDelivery(p,channel,{origin,fetchImpl:pacedFetch,
        timeoutMs:settings.fileTimeoutMs,requireRange:settings.requireRange,signal:active});
      files.push({...identity,status:'verified',receipt});
    }catch(e){
      const deferred=e&&Object.hasOwn(e,'retryAfter');
      const reason=deferred?'provider_deferred':active.aborted?'cancelled_or_deadline':'delivery_failed';
      stop={reason,file_id:p.file_id,error:String(e?.message??e),
        retry_after:deferred?e.retryAfter:null,retry_not_before:deferred?retryNotBefore(e.retryAfter,wall()):null};
      files.push({...identity,status:'failed',error:stop.error});
    }
  }
  const verified=files.filter(f=>f.status==='verified').length;
  const failed=files.filter(f=>f.status==='failed').length;
  return {schema:'globalgrid2050.national_roads.delivery_batch_receipt.v1',
    origin,started_at:startedAt,finished_at:new Date(wall()).toISOString(),
    duration_ms:Math.max(0,monotonic()-started),budget:settings,
    expected_requests:plan.expectedRequests,expected_payload_bytes:plan.expectedBytes,
    actual_requests_started:requests,verified_files:verified,failed_files:failed,
    unattempted_files:files.length-verified-failed,
    verified_full_file_bytes:files.reduce((n,f)=>n+(f.status==='verified'?f.bytes:0),0),
    complete:!stop&&verified===files.length,stop,files,
    publication_enabled:false,navigation_allowed:false,
    scope:'Selected immutable pins only; no national completeness, browser, capacity or wire-byte proof'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [pins,plan,budget,origin]=process.argv.slice(2);
  if(process.argv.length!==6)fail('Usage: node national-roads-delivery-batch.mjs PINS_JSON PLAN_JSON BUDGET_JSON HTTPS_ORIGIN');
  const read=p=>JSON.parse(readFileSync(p,'utf8'));
  const receipt=await verifyBatch(read(pins),read(plan).policy,read(budget),{origin});
  console.log(JSON.stringify(receipt,null,2));
  if(!receipt.complete)process.exitCode=1;
}
