import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deliveryURL,verifyDelivery} from './national-roads-delivery.mjs';

const data=Buffer.from('PAR1fixture-data-PAR1');
const pin={repository:'Ventusltd/roads-national',commit:'a'.repeat(40),path:'data/national-roads/tile.parquet',bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
const policy={default_cdn_file_ceiling_bytes:20_000_000};
const origin='https://www.globalgrid2050.com';
const full=(body=data,headers={},status=200)=>new Response(body,{status,headers:{'Access-Control-Allow-Origin':'*',...headers}});
const run=(fetchImpl,opts={})=>verifyDelivery(pin,policy,{origin,fetchImpl,...opts});

test('immutable URL derived, not supplied',()=>{
  assert.equal(deliveryURL(pin,policy),'https://cdn.jsdelivr.net/gh/Ventusltd/roads-national@'+pin.commit+'/'+pin.path);
  for(const change of [{commit:'main'},{commit:'a'.repeat(39)},{repository:'other/repo'},{path:'a/../x.parquet'},{path:'a/%2f.parquet'},{path:'https://x.parquet'},{sha256:'bad'},{bytes:90_000_000},{bytes:20_000_001}])
    assert.throws(()=>deliveryURL({...pin,...change},policy));
});
test('exact CDN ceiling permitted, strict Git ceiling still applies',()=>{
  assert.doesNotThrow(()=>deliveryURL({...pin,bytes:20_000_000},policy));
  assert.throws(()=>deliveryURL({...pin,bytes:90_000_000},{default_cdn_file_ceiling_bytes:90_000_000}));
});
test('single verified GET, no credentials, no redirects',async()=>{
  let calls=0;
  const result=await run(async(url,opts)=>{
    calls++; assert.equal(url,deliveryURL(pin,policy)); assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit'); assert.equal(opts.headers.Origin,origin);
    return full(data,{'Content-Length':String(data.length)});
  });
  assert.equal(calls,1); assert.equal(result.sha256,pin.sha256); assert.equal(result.range,'not_requested');
});
test('exact origin accepted, wrong or missing CORS rejected',async()=>{
  await run(async()=>full(data,{'Access-Control-Allow-Origin':origin}));
  await assert.rejects(run(async()=>full(data,{'Access-Control-Allow-Origin':'https://other.test'})),/CORS/);
  await assert.rejects(run(async()=>new Response(data)),/CORS/);
  await assert.rejects(run(async()=>full(),{origin:'http://example.test'}),/HTTPS/);
});
test('wrong digest, oversize, truncate, false length rejected',async()=>{
  const wrong=Buffer.from(data); wrong[5]^=1;
  await assert.rejects(run(async()=>full(wrong)),/SHA256/);
  await assert.rejects(run(async()=>full(Buffer.concat([data,Buffer.from('x')]))),/exceeds/);
  await assert.rejects(run(async()=>full(data.subarray(0,-1))),/Truncated/);
  await assert.rejects(run(async()=>full(data,{'Content-Length':'1'})),/Content-Length/);
});
test('digest alone cannot pass non-Parquet payload',async()=>{
  const bad=Buffer.from(data); bad[0]=0;
  await assert.rejects(verifyDelivery({...pin,sha256:createHash('sha256').update(bad).digest('hex')},policy,{origin,fetchImpl:async()=>full(bad)}),/magic/);
});
test('chunked byte boundaries and encoded wire length',async()=>{
  const body=new ReadableStream({start(c){for(const x of data)c.enqueue(Uint8Array.of(x));c.close()}});
  await run(async()=>full(body,{'Content-Encoding':'gzip','Content-Length':'1'}));
});
test('429 records Retry-After, no automatic retry',async()=>{
  let calls=0;
  await assert.rejects(run(async()=>{calls++;return full(null,{'Retry-After':'180'},429)}),e=>e.retryAfter==='180');
  assert.equal(calls,1);
});
test('HTTP failure and unexpected response URL rejected',async()=>{
  await assert.rejects(run(async()=>full(null,{},404)),/HTTP 200/);
  await assert.rejects(run(async()=>Object.assign(full(),{}).constructor.redirect('https://other.test')),/CORS|Unexpected/);
});
test('range prefix and browser-exposed Content-Range',async()=>{
  let calls=0;
  const receipt=await run(async(_,opts)=>{
    calls++;
    if(!opts.headers.Range)return full();
    assert.equal(opts.headers.Range,'bytes=0-3');
    return full(data.subarray(0,4),{'Content-Range':'bytes 0-3/'+data.length,'Access-Control-Expose-Headers':'Content-Range'},206);
  },{requireRange:true});
  assert.equal(calls,2);assert.equal(receipt.range,'verified_prefix_only');
});
test('range failure cannot silently pass or download a second full body',async()=>{
  for(const [status,headers,body] of [[200,{},data],[206,{'Content-Range':'bytes 0-3/1'},data.subarray(0,4)],[206,{'Content-Range':'bytes 0-3/'+data.length},data.subarray(0,4)],[206,{'Content-Range':'bytes 0-3/'+data.length,'Access-Control-Expose-Headers':'*'},Buffer.from('FAIL')]]){
    await assert.rejects(run(async(_,opts)=>opts.headers.Range?full(body,headers,status):full(),{requireRange:true}),/Range|range/);
  }
});
test('already cancelled request does not start',async()=>{
  const c=new AbortController();c.abort();
  await assert.rejects(run(async()=>assert.fail('fetch must not start'),{signal:c.signal}));
});
