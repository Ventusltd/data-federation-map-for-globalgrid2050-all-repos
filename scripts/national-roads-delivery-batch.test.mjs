import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {preflight,verifyBatch,retryNotBefore} from './national-roads-delivery-batch.mjs';
const data=Buffer.from('PAR1fixture-data-PAR1');
const hash=createHash('sha256').update(data).digest('hex');
const p=id=>({file_id:id,partition_id:'tile:'+id,repository:'Ventusltd/roads-national',commit:'a'.repeat(40),path:'data/'+id+'.parquet',bytes:data.length,sha256:hash});
const policy={default_cdn_file_ceiling_bytes:20_000_000};
const budget={maxRequests:8,maxExpectedBytes:1000,minGapMs:100,maxRunMs:10000,fileTimeoutMs:5000,requireRange:false};
const origin='https://www.globalgrid2050.com';
const full=(body=data,status=200,headers={})=>new Response(body,{status,headers:{'Access-Control-Allow-Origin':'*',...headers}});
const harness=(fetchImpl,extra={})=>{
  let clock=0;const starts=[],gaps=[];
  return {starts,gaps,options:{origin,monotonic:()=>clock,wall:()=>1700000000000+clock,
    delay:async(ms,s)=>{s.throwIfAborted();gaps.push(ms);clock+=ms},
    fetchImpl:async(url,opts)=>{starts.push({url,time:clock,range:opts.headers.Range});return fetchImpl(url,opts)},...extra}};
};
test('preflight deterministic ordering and exact budget accounting',()=>{
  const result=preflight([p('z'),p('a')],policy,{...budget,requireRange:true});
  assert.deepEqual(result.entries.map(x=>x.file_id),['a','z']);
  assert.equal(result.expectedRequests,4);assert.equal(result.expectedBytes,2*(data.length+4));
});
test('request, payload and time budget rejection before network',async()=>{
  for(const b of [{maxRequests:1},{maxExpectedBytes:data.length},{maxRunMs:100},{minGapMs:0},{fileTimeoutMs:0}]){
    await assert.rejects(verifyBatch([p('a'),p('b')],policy,{...budget,...b},{origin,fetchImpl:()=>assert.fail('network')}),/budget|policy/);
  }
});
test('duplicate logical and case-insensitive physical locations fail closed',()=>{
  assert.throws(()=>preflight([p('a'),p('a')],policy,budget),/identity/);
  assert.throws(()=>preflight([p('a'),{...p('a'),file_id:'b',repository:'Ventusltd/ROADS-NATIONAL'}],policy,budget),/location/);
  assert.throws(()=>preflight([p('a'),{...p('b'),commit:'main'}],policy,budget),/pin/);
});
test('serial requests in deterministic order and paced full plus range',async()=>{
  const h=harness(async(_,o)=>o.headers.Range?full(data.subarray(0,4),206,{'Content-Range':'bytes 0-3/'+data.length,'Access-Control-Expose-Headers':'Content-Range'}):full());
  const r=await verifyBatch([p('z'),p('a')],policy,{...budget,requireRange:true},h.options);
  assert.equal(r.complete,true);assert.equal(r.verified_files,2);assert.equal(r.actual_requests_started,4);
  assert.deepEqual(h.starts.map(x=>x.time),[0,100,200,300]);assert.deepEqual(h.starts.map(x=>x.range),[undefined,'bytes=0-3',undefined,'bytes=0-3']);
  assert.match(h.starts[0].url,/a\.parquet$/);assert.equal(r.files[0].receipt.sha256,hash);
  assert.equal(r.verified_full_file_bytes,2*data.length);assert.equal(r.publication_enabled,false);
});
test('provider defer stops all remaining requests, preserves partial receipt',async()=>{
  const h=harness(async(url)=>url.endsWith('/b.parquet')?full(null,429,{'Retry-After':'180'}):full());
  const r=await verifyBatch([p('c'),p('b'),p('a')],policy,budget,h.options);
  assert.equal(r.complete,false);assert.equal(r.stop.reason,'provider_deferred');assert.equal(r.stop.retry_after,'180');
  assert.equal(r.stop.retry_not_before,new Date(1700000000100+180000).toISOString());
  assert.deepEqual(r.files.map(f=>f.status),['verified','failed','unattempted']);
  assert.equal(h.starts.length,2);assert.equal(r.verified_files,1);assert.equal(r.failed_files,1);assert.equal(r.unattempted_files,1);
});
test('rate limit on range does not verify full file or initiate subsequent files',async()=>{
  const h=harness(async(_,o)=>o.headers.Range?full(null,503):full());
  const r=await verifyBatch([p('a'),p('b')],policy,{...budget,requireRange:true},h.options);
  assert.deepEqual(r.files.map(x=>x.status),['failed','unattempted']);assert.equal(r.stop.reason,'provider_deferred');assert.equal(r.stop.retry_not_before,null);
  assert.equal(r.actual_requests_started,2);assert.equal(r.verified_full_file_bytes,0);
});
test('integrity failure stops batch',async()=>{
  const bad=Buffer.from(data);bad[4]^=1;
  const h=harness(async()=>full(bad));
  const r=await verifyBatch([p('a'),p('b')],policy,budget,h.options);
  assert.equal(r.stop.reason,'delivery_failed');assert.match(r.stop.error,/SHA256/);assert.equal(h.starts.length,1);
});
test('pre-cancelled batch produces unattempted entries without fetching',async()=>{
  const c=new AbortController();c.abort();
  const h=harness(async()=>assert.fail('network'),{signal:c.signal});
  const r=await verifyBatch([p('a'),p('b')],policy,budget,h.options);
  assert.equal(r.actual_requests_started,0);assert.equal(r.unattempted_files,2);assert.equal(r.complete,false);
});
test('cancellation during pacing never starts next request',async()=>{
  const c=new AbortController();const h=harness(async()=>full(),{signal:c.signal,delay:async(_,s)=>{c.abort();s.throwIfAborted()}});
  const r=await verifyBatch([p('a'),p('b'),p('c')],policy,budget,h.options);
  assert.equal(r.actual_requests_started,1);assert.equal(r.stop.reason,'cancelled_or_deadline');assert.deepEqual(r.files.map(x=>x.status),['verified','failed','unattempted']);
});
test('deadline exhaustion before next file produces unattempted receipt',async()=>{
  let clock=0;
  const r=await verifyBatch([p('a'),p('b')],policy,{...budget,maxRunMs:200},{origin,monotonic:()=>clock,fetchImpl:async()=>{clock=201;return full()}});
  assert.equal(r.actual_requests_started,1);assert.equal(r.stop.reason,'cancelled_or_deadline');assert.equal(r.unattempted_files,1);
});
test('Retry-After numeric/date parsing rejects ambiguity and excessive values',()=>{
  const t=1700000000000;
  assert.equal(retryNotBefore('12',t),new Date(t+12000).toISOString());
  assert.equal(retryNotBefore('Wed, 15 Nov 2023 00:00:00 GMT',t),'2023-11-15T00:00:00.000Z');
  assert.equal(retryNotBefore('Tue, 14 Nov 2023 00:00:00 GMT',t),new Date(t).toISOString());
  for(const v of ['1.5','tomorrow','2027-01-01','9'.repeat(400),null])assert.equal(retryNotBefore(v,t),null);
});
test('invalid origin fails before network',async()=>{
  await assert.rejects(verifyBatch([p('a')],policy,budget,{origin:'https://example.com/path',fetchImpl:()=>assert.fail('network')}),/origin/);
});
