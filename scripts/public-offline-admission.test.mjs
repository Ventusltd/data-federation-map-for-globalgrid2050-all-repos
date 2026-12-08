import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {openTrustedInventory} from './public-offline-admission.mjs';
if(!globalThis.crypto) Object.defineProperty(globalThis,'crypto',{value:webcrypto});
const hash=b=>createHash('sha256').update(b).digest('hex');
const data=new TextEncoder().encode('public data fixture');
const pin={file_id:'tile/1',bytes:data.length,sha256:hash(data)};
const m={schema:'cc001-public-offline-pins.v1',generation:'g1',public_data:true,license:'ODbL-1.0',attribution:'OpenStreetMap contributors',files:[pin]};
const encode=m=>new TextEncoder().encode(JSON.stringify(m));
const open=(m2=m,opts)=>{const b=encode(m2);return openTrustedInventory(b,hash(b),opts)};
test('offline content verifies against externally pinned inventory, without claiming routing',async()=>{
 const a=await open();const r=await a.admit(pin.file_id,new Blob([data]));
 assert.deepEqual(r.bytes,data);assert.equal(r.receipt.content_verified,true);
 assert.equal(r.receipt.navigation_allowed,false);assert.equal(r.receipt.duckdb_readback_verified,false);
 assert.equal(r.receipt.generation,'g1');assert.equal(a.license,'ODbL-1.0');
});
test('reject forged manifest, duplicate identities and private inventory',async()=>{
 await assert.rejects(openTrustedInventory(encode(m),'0'.repeat(64)));
 await assert.rejects(open({...m,files:[pin,pin]}));await assert.rejects(open({...m,public_data:false}));
 await assert.rejects(open({...m,attribution:''}));await assert.rejects(open({...m,files:[{...pin,file_id:'a/../b'}]}));
});
test('reject unknown files, wrong size and same-size corrupted bytes',async()=>{
 const a=await open();await assert.rejects(a.admit('other',new Blob([data])));
 await assert.rejects(a.admit(pin.file_id,new Blob(['x'])));
 await assert.rejects(a.admit(pin.file_id,new Blob([new Uint8Array(data.length)])));
 assert.equal((await a.admit(pin.file_id,new Blob([data]))).receipt.content_verified,true);
});
test('strict caller and built-in memory budgets',async()=>{
 await assert.rejects(open(m,{maxFileBytes:data.length-1}));
 await assert.rejects(open(m,{maxFileBytes:5000001}));
 await assert.rejects(open(m,{maxManifestBytes:1}));
 await assert.rejects(open({...m,files:[{...pin,bytes:5000001}]}));
});
test('one in-flight admission per inventory',async()=>{
 const a=await open();const first=a.admit(pin.file_id,new Blob([data]));
 await assert.rejects(a.admit(pin.file_id,new Blob([data])),/already in progress/);
 await first;
});
