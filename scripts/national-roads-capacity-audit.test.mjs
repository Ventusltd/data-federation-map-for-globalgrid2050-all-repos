import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {auditCapacity,FILE_CEILING,REPO_CEILING} from './national-roads-capacity-audit.mjs';
const plan=JSON.parse(readFileSync(new URL('../config/national-roads-federation-plan.json',import.meta.url)));
const r=(name,size=1,extra={})=>({name,size,owner:{login:'Ventusltd'},archived:false,visibility:'public',permissions:{push:true},...extra});
const c=(...repositories)=>({owner:'Ventusltd',complete:true,repository_count:repositories.length,repositories});
test('relevant repos before low-fill overflow; deterministic sorting',()=>{
 const receipt=auditCapacity(plan,c(r('other',1),r('gridatlas',58000),r('roads-local',1100),r('roads-national',6),r('another',1),r('satnav',2500)));
 assert.deepEqual(receipt.eligible.map(x=>x.repository.split('/')[1]),['roads-national','roads-local','satnav','gridatlas','another','other']);
 assert.equal(receipt.publication_enabled,false);
 assert.ok(receipt.eligible.every(x=>x.approved_capacity_bytes===null&&!x.publication_enabled));
 assert.equal(receipt.exclusive_file_ceiling_bytes,90000000);
 assert.equal(receipt.repo_ceiling_bytes,500000000);
 assert.equal(receipt.cdn_file_ceiling_bytes,20000000);
});
test('reject private, archived, unwritable and >=500 MB',()=>{
 const receipt=auditCapacity(plan,c(r('private',1,{visibility:'private'}),r('archived',1,{archived:true}),r('readonly',1,{permissions:{push:false}}),r('large',Math.ceil(REPO_CEILING/1024)),r('small',Math.floor(REPO_CEILING/1024))));
 assert.equal(receipt.eligible.length,1);
 assert.equal(receipt.excluded.length,4);
});
test('fail closed on partial or duplicate capture and publication-enabled plan',()=>{
 assert.throws(()=>auditCapacity(plan,{...c(r('one')),complete:false}));
 assert.throws(()=>auditCapacity(plan,{...c(r('one')),repository_count:2}));
 assert.throws(()=>auditCapacity(plan,c(r('one'),r('ONE'))));
 assert.throws(()=>auditCapacity({...plan,publication_enabled:true},c(r('one'))));
 assert.throws(()=>auditCapacity(plan,c(r('one',-1))));
 assert.throws(()=>auditCapacity(plan,c(r('one',1,{owner:{login:'other'}}))));
});
