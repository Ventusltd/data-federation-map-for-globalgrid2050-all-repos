import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createLocalShardTransport} from './national-roads-local-shards.mjs';
const bytes=Buffer.from('PAR1fixture-data-PAR1');
const hash=createHash('sha256').update(bytes).digest('hex');
const pin=id=>({file_id:id,partition_id:'tile:'+id,repository:'Ventusltd/roads-national',commit:'a'.repeat(40),
 path:'data/'+id+'.parquet',url:'https://cdn.jsdelivr.net/gh/Ventusltd/roads-national@'+'a'.repeat(40)+'/data/'+id+'.parquet',bytes:bytes.length,sha256:hash});
const blob=(id,data=bytes)=>({file_id:id,blob:new Blob([data])});
const config={trustedEntries:[pin('a'),pin('b')],localFiles:[blob('a')],maxEntries:4,maxBytes:1000,maxFileBytes:1000,
 license:'ODbL-1.0',attribution:'© OpenStreetMap contributors',consent:true};
const open=(extra={})=>createLocalShardTransport({...config,...extra});
test('consent and public provenance are explicit, no implicit seeding',()=>{
 for(const extra of [{consent:false},{license:'unknown'},{attribution:''}])assert.throws(()=>open(extra),/consent/);
 assert.equal(open().snapshot().automatic_seeding,false);
});
test('unselected files, duplicates and byte budget fail before reading',()=>{
 for(const extra of [{localFiles:[blob('c')]},{localFiles:[blob('a'),blob('a')]},{localFiles:[blob('a',Buffer.alloc(1))]},{maxBytes:12},{maxEntries:1},{maxFileBytes:12}])
  assert.throws(()=>open(extra),/file|budget|window|pin/);
 assert.throws(()=>open({trustedEntries:[pin('a'),pin('a')]}),/Duplicate/);
 assert.throws(()=>open({localFiles:[{file_id:'a',blob:{size:bytes.length,stream(){assert.fail('untrusted stream')}}}]}),/length\/type/);
});
test('mutable or unapproved locator rejected',()=>{
 for(const change of [{commit:'main'},{path:'a/../x.parquet'},{url:'https://unrelated.test/a.parquet'},{sha256:'bad'},{bytes:90_000_000}])
  assert.throws(()=>open({trustedEntries:[{...pin('a'),...change}]}),/pin|URL/);
});
test('local GET returns only selected immutable URL; misses never use network',async()=>{
 const t=open();const response=await t.fetcher(pin('a').url,{credentials:'omit',redirect:'error'});
 assert.equal(response.headers.get('X-GridAtlas-Source'),'local-unverified-input');
 assert.equal(response.headers.get('Access-Control-Allow-Origin'),null);
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
 await assert.rejects(t.fetcher(pin('b').url),/unavailable/);
 await assert.rejects(t.fetcher(pin('a').url,{method:'POST'}),/read only/);
 assert.equal(t.snapshot().network_requests,0);assert.equal(t.snapshot().misses,1);
});
test('cancelled and closed local transport cannot return data',async()=>{
 const t=open(),c=new AbortController();c.abort();
 await assert.rejects(t.fetcher(pin('a').url,{signal:c.signal}));
 assert.equal(t.snapshot().requests,0);assert.equal(t.close().retained_blob_bytes,0);
 await assert.rejects(t.fetcher(pin('a').url),/closed/);
});
test('caller mutation does not change local selection',async()=>{
 const entries=[pin('a')],files=[blob('a')],t=open({trustedEntries:entries,localFiles:files});
 entries[0].url=pin('b').url;files[0].blob=new Blob([Buffer.alloc(bytes.length)]);
 const response=await t.fetcher(pin('a').url);
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
 await assert.rejects(t.fetcher(pin('b').url),/unavailable/);
});
const peer=async()=>import(pathToFileURL(process.env.GRIDATLAS_REGIONAL_IO).href);
test('actual pinned GridAtlas reader accepts local bytes and rejects same-size corruption',{skip:!process.env.GRIDATLAS_REGIONAL_IO},async()=>{
 const {readVerifiedShard}=await peer(),t=open();
 const read=await readVerifiedShard(pin('a'),{fetcher:t.fetcher,subtle:webcrypto.subtle});
 assert.deepEqual(Buffer.from(read),bytes);
 const wrong=Buffer.from(bytes);wrong[5]^=1;
 const bad=open({localFiles:[blob('a',wrong)]});
 await assert.rejects(readVerifiedShard(pin('a'),{fetcher:bad.fetcher,subtle:webcrypto.subtle}),/digest mismatch/);
 await assert.rejects(readVerifiedShard(pin('b'),{fetcher:t.fetcher,subtle:webcrypto.subtle}),/unavailable/);
});
test('actual pinned GridAtlas shard session admits and evicts through same pool without a network fallback',{skip:!process.env.GRIDATLAS_REGIONAL_IO},async()=>{
 const {createShardSession}=await peer(),t=open();
 const s=createShardSession({maxBytes:200000,maxEntries:4,maxConcurrent:1,fetcher:t.fetcher,subtle:webcrypto.subtle});
 s.setDesired([{...pin('a'),key:'a'}]);await s.idle();
 assert.equal(s.borrow('a',v=>assert.deepEqual(Buffer.from(v),bytes)),true);
 s.setDesired([{...pin('b'),key:'b'}]);await s.idle();
 assert.equal(s.borrow('a',()=>assert.fail('evicted')),false);
 assert.equal(s.borrow('b',()=>assert.fail('missing')),false);
 assert.equal(s.snapshot().failed.length,1);
 await s.close();t.close();assert.equal(t.snapshot().retained_blob_bytes,0);
});
