import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planArchive,matchReleaseAsset,verifyArchive,verifyLocalReadback,RELEASE_LIMIT} from './artifact-release-archive.mjs';
const data=Buffer.from('fixture archive bytes');
const pin={id:1,name:'archive.zip',bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')};
const locator={repository:'Ventusltd/roads-local',releaseId:10,tag:'archive-v1',assetId:20};
const base='https://github.com/'+locator.repository+'/releases/';
const asset={id:20,name:pin.name,size:pin.bytes,state:'uploaded',digest:'sha256:'+pin.sha256,browser_download_url:base+'download/archive-v1/archive.zip'};
const release={id:10,tag_name:'archive-v1',draft:false,immutable:true,html_url:base+'tag/archive-v1',assets:[asset]};
test('actual national archive sizes fit release preflight, no authorisation',()=>{
 const r=planArchive([{...pin,id:16123172050,name:'canonical.zip',bytes:1306800274,sha256:'afbac6639785d555f9ebdf2ce20c2ae6907e0cc57acd9cac82d26807ed3d0455'},{...pin,id:16123203520,name:'evidence.zip',bytes:981604,sha256:'49bedaba0c13b0501e701595ae7660bd265cda64013c3c51a808c9130d477284'}]);
 assert.equal(r.total_bytes,1307781878);assert.equal(r.publication_authorized,false);assert.equal(r.preservation_verified,false);
});
test('exclusive release size ceiling and invalid pin',()=>{
 assert.equal(planArchive([{...pin,bytes:RELEASE_LIMIT-1}]).assets,1);
 for(const patch of [{bytes:RELEASE_LIMIT},{bytes:0},{name:'../x'},{sha256:'bad'},{id:0}])assert.throws(()=>planArchive([{...pin,...patch}]));
 assert.throws(()=>planArchive([pin,pin]));
});
test('pinned immutable release and asset metadata',()=>{
 assert.equal(matchReleaseAsset(pin,release,locator).readback_verified,false);
 for(const patch of [{draft:true},{immutable:false},{immutable:undefined},{id:11},{tag_name:'other'},{html_url:'https://example.com'}])assert.throws(()=>matchReleaseAsset(pin,{...release,...patch},locator));
 for(const patch of [{digest:'sha256:'+'0'.repeat(64)},{size:1},{state:'starter'},{browser_download_url:'https://example.com'},{id:21}])assert.throws(()=>matchReleaseAsset(pin,{...release,assets:[{...asset,...patch}]},locator));
 assert.throws(()=>matchReleaseAsset(pin,{...release,assets:[asset,asset]},locator));
});
test('bounded byte readback matches hash and rejects wrong same-size bytes and truncated file',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'archive-test-'));const path=join(dir,'archive.zip');
 try{
 await writeFile(path,data);const result=await verifyArchive(pin,release,locator,path);
 assert.equal(result.readback_verified,true);assert.equal(result.preservation_verified,false);
 await writeFile(path,Buffer.alloc(data.length));await assert.rejects(verifyLocalReadback(pin,path));
 await writeFile(path,'x');await assert.rejects(verifyLocalReadback(pin,path));
 }finally{await rm(dir,{recursive:true,force:true});}
});
