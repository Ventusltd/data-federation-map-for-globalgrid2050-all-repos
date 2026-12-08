import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditRetention} from './artifact-retention-audit.mjs';
const now='2026-12-08T00:00:00Z';
const e={id:1,name:'fixture',sha256:'a'.repeat(64),bytes:100};
const a={id:1,name:e.name,digest:'sha256:'+e.sha256,size_in_bytes:e.bytes,expired:false,expires_at:'2027-01-07T00:00:00Z'};
const run=(m=[a],t=now)=>auditRetention([e],m,t);
test('matches metadata but never claims permanent preservation or publication',()=>{
 const r=run(); assert.equal(r.artifacts[0].status,'TEMPORARY');assert.equal(r.metadata_matches,true);
 assert.equal(r.preservation_verified,false);assert.equal(r.publication_authorized,false);
});
test('warns at exactly 14 days',()=>assert.equal(run([a],'2026-12-24T00:00:00Z').artifacts[0].status,'EXPIRING'));
test('expiration boundary and server expiry flag',()=>{
 assert.equal(run([a],a.expires_at).artifacts[0].status,'EXPIRED');
 assert.equal(run([{...a,expired:true}]).metadata_matches,false);
});
test('missing artifact is not an empty or valid result',()=>assert.equal(run([]).artifacts[0].status,'MISSING'));
test('reject digest, size, name and missing expiry flag',()=>{
 for(const patch of [{digest:'sha256:'+'b'.repeat(64)},{size_in_bytes:99},{name:'different'},{expired:undefined}])
 assert.equal(run([{...a,...patch}]).artifacts[0].status,'METADATA_MISMATCH');
});
test('reject duplicate IDs and invalid timestamp',()=>{
 assert.throws(()=>run([a,a]));assert.throws(()=>auditRetention([e,e],[a],now));
 assert.throws(()=>run([{...a,expires_at:'2027-02-30T00:00:00Z'}]));
 assert.throws(()=>run([a],'2026-12-08'));
});
test('deterministic sort and no confusion between artifacts',()=>{
 const e2={...e,id:2,name:'another'};const a2={...a,id:2,name:'another'};
 assert.deepEqual(auditRetention([e2,e],[a,a2],now).artifacts.map(x=>x.id),[1,2]);
});
