import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {validatePromotion} from './national-roads-promotion-gate.mjs';
const h=s=>s.repeat(64), c='a'.repeat(40);
const encode=o=>Buffer.from(JSON.stringify(o));
const hash=b=>createHash('sha256').update(b).digest('hex');
const planBytes=readFileSync(new URL('../config/national-roads-federation-plan.json',import.meta.url));
const plan=JSON.parse(planBytes);
function fixture(){
 const common={generation:'fixture-1',schema_version:'1',canonical_sha256:h('b'),source_sha256:plan.source.sha256,quarantine_ledger_sha256:h('c')};
 const regions=['England','Scotland','Wales','Northern Ireland'];
 const partitions=regions.map((region,i)=>({partition_id:'cell-'+i,region,crs:i===3?'EPSG:2157':'EPSG:27700',extent:[i,0,i+1,1],coverage_status:'verified'}));
 const files=partitions.map((p,i)=>({file_id:'f'+i,partition_id:p.partition_id,sha256:h('d'),bytes:100+i}));
 const inv={...common,schema:'globalgrid2050.national_roads.inventory_adapter.v1',regions,partitions,files,reference_audit_verified:true,geographic_coverage_verified:true};
 const cat={...common,schema:'globalgrid2050.national_roads.catalogue_adapter.v1',license:plan.source.license,attribution:plan.source.attribution,partitions:structuredClone(partitions),files:files.map((f,i)=>({...f,repository:'Ventusltd/roads-national',commit:c,path:'data/f'+i+'.parquet',url:'https://raw.githubusercontent.com/Ventusltd/roads-national/'+c+'/data/f'+i+'.parquet'}))};
 const delivery={...common,schema:'globalgrid2050.national_roads.delivery_adapter.v1',files:cat.files.map(f=>({...f,http_status:200,cors_verified:true,browser_readback_verified:true,content_sha256:f.sha256,content_bytes:f.bytes}))};
 return {inv,cat,delivery};
}
function input(f){
 const inventoryBytes=encode(f.inv),inventory=hash(inventoryBytes);
 f.delivery.inventory_sha256=inventory;f.cat.inventory_sha256=inventory;
 const deliveryBytes=encode(f.delivery),delivery=hash(deliveryBytes);
 f.cat.delivery_sha256=delivery;
 return {planBytes,inventoryBytes,deliveryBytes,catalogueBytes:encode(f.cat),pins:{plan:hash(planBytes),inventory,delivery}};
}
test('complete synthetic receipt returns non-active candidate, deterministic digest',()=>{
 const i=input(fixture());const r=validatePromotion(i);assert.equal(r.files,4);assert.equal(r.publication_enabled,false);assert.equal(r.navigation_allowed,false);assert.equal(r.catalogue_sha256,hash(i.catalogueBytes));assert.deepEqual(r,validatePromotion(i));
});
for(const [name,mutate,pattern] of [
 ['missing region',f=>f.inv.regions.pop(),/four-country/],
 ['mixed generation',f=>f.cat.generation='old',/generation mismatch/],
 ['coverage flag false',f=>f.inv.geographic_coverage_verified=false,/coverage/],
 ['degraded cell',f=>{f.inv.partitions[0].coverage_status='degraded';f.cat.partitions[0].coverage_status='degraded'},/degraded/],
 ['missing partition',f=>f.cat.partitions.pop(),/partition coverage/],
 ['duplicate file identity',f=>f.cat.files[1].file_id='f0',/duplicate/],
 ['wrong CRS',f=>f.cat.partitions[3].crs='EPSG:27700',/CRS/],
 ['wrong bytes',f=>f.cat.files[0].bytes++,/bytes/],
 ['unavailable file',f=>f.delivery.files[0].http_status=404,/readback/],
 ['wrong response checksum',f=>f.delivery.files[0].content_sha256=h('e'),/readback/],
 ['CORS failure',f=>f.delivery.files[0].cors_verified=false,/readback/],
 ['mutable URL',f=>{f.cat.files[0].url=f.delivery.files[0].url='https://raw.githubusercontent.com/Ventusltd/roads-national/main/data/f0.parquet'},/locator/],
 ['missing attribution',f=>delete f.cat.attribution,/provenance/],
 ['strict Git ceiling',f=>f.inv.files[0].bytes=90_000_000,/invalid inventory/],
 ['duplicate locator',f=>{for(const x of [f.cat,f.delivery]){x.files[1].path=x.files[0].path;x.files[1].url=x.files[0].url}},/duplicate physical/],
 ['false empty tile',f=>{for(const x of [f.inv,f.cat])x.partitions[0].coverage_status='verified_empty'},/inconsistent/]
])test(name,()=>{const f=fixture();mutate(f);assert.throws(()=>validatePromotion(input(f)),pattern)});
test('trusted inventory pin mismatch',()=>{const i=input(fixture());i.pins.inventory=h('f');assert.throws(()=>validatePromotion(i),/trusted digest mismatch/)});
test('trusted delivery pin mismatch',()=>{const i=input(fixture());i.pins.delivery=h('f');assert.throws(()=>validatePromotion(i),/trusted digest mismatch/)});
test('verified empty tile allowed only with no files',()=>{const f=fixture();for(const x of [f.inv,f.cat])x.partitions[0].coverage_status='verified_empty';for(const x of [f.inv,f.cat,f.delivery])x.files.shift();assert.equal(validatePromotion(input(f)).files,3)});
