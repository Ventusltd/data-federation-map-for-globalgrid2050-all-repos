import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildDeliveryAdapter} from './national-roads-delivery-adapter.mjs';
import {validatePromotion} from './national-roads-promotion-gate.mjs';
import {readFileSync} from 'node:fs';
const planBytes=readFileSync(new URL('../config/national-roads-federation-plan.json',import.meta.url));
const plan=JSON.parse(planBytes),origin='https://www.globalgrid2050.com';
const digest=b=>createHash('sha256').update(b).digest('hex'),enc=o=>Buffer.from(JSON.stringify(o));
const h=c=>c.repeat(64),commit='a'.repeat(40);
function fixture(){
 const common={generation:'g1',schema_version:'1',canonical_sha256:h('b'),source_sha256:plan.source.sha256,quarantine_ledger_sha256:h('c')};
 const regions=['England','Scotland','Wales','Northern Ireland'];
 const partitions=regions.map((region,i)=>({partition_id:'p'+i,region,crs:i===3?'EPSG:2157':'EPSG:27700',extent:[i,0,i+1,1],coverage_status:'verified'}));
 const files=partitions.map((p,i)=>({file_id:'f'+i,partition_id:p.partition_id,sha256:h('d'),bytes:100+i}));
 const inventory={...common,schema:'globalgrid2050.national_roads.inventory_adapter.v1',regions,partitions,files,reference_audit_verified:true,geographic_coverage_verified:true};
 const locations=files.map((f,i)=>({...f,repository:'Ventusltd/roads-national',commit,path:'data/f'+i+'.parquet',url:'https://cdn.jsdelivr.net/gh/Ventusltd/roads-national@'+commit+'/data/f'+i+'.parquet'}));
 const catalogue={...common,schema:'globalgrid2050.national_roads.catalogue_adapter.v1',license:plan.source.license,attribution:plan.source.attribution,partitions:structuredClone(partitions),files:locations};
 const http={...common,schema:'globalgrid2050.national_roads.http_receipts.v1',origin,files:locations.map(f=>({...f,origin,http_status:200,cors_header_verified:true,range:'verified_prefix_only',verified_at:'2026-12-08T01:00:00Z',scope:'single-file HTTP readback; not browser, DuckDB, capacity or national coverage proof'}))};
 const browser={...common,schema:'globalgrid2050.national_roads.browser_receipts.v1',origin,files:locations.map(f=>({...f,origin,http_status:200,browser_readback_verified:true,duckdb_readback_verified:true,content_sha256:f.sha256,content_bytes:f.bytes,range_verified:true,verified_at:'2026-12-08T01:01:00Z'}))};
 return {inventory,catalogue,http,browser};
}
function input(f){
 const inventoryBytes=enc(f.inventory),inventory=digest(inventoryBytes);
 for(const b of [f.catalogue,f.http,f.browser])b.inventory_sha256=inventory;
 const catalogueBytes=enc(f.catalogue),httpBytes=enc(f.http),browserBytes=enc(f.browser);
 return {inventoryBytes,catalogueBytes,httpBytes,browserBytes,pins:{inventory,catalogue:digest(catalogueBytes),http:digest(httpBytes),browser:digest(browserBytes)},origin,requireRange:true};
}
test('actual adapter shape passes existing admission gate with synthetic evidence only',()=>{
 const f=fixture(),i=input(f),out=buildDeliveryAdapter(i),deliveryBytes=enc(out);
 f.catalogue.delivery_sha256=digest(deliveryBytes);
 const result=validatePromotion({planBytes,inventoryBytes:i.inventoryBytes,deliveryBytes,catalogueBytes:enc(f.catalogue),pins:{plan:digest(planBytes),inventory:i.pins.inventory,delivery:digest(deliveryBytes)}});
 assert.equal(result.files,4);assert.equal(result.publication_enabled,false);assert.equal(result.navigation_allowed,false);
 assert.deepEqual(out,buildDeliveryAdapter(i));
});
for(const [name,mutate,pattern] of [
 ['HTTP receipt cannot replace browser',f=>f.browser.files=f.http.files,/browser\/DuckDB evidence/],
 ['missing browser file',f=>f.browser.files.pop(),/cardinality/],
 ['duplicate HTTP receipt',f=>f.http.files[1].file_id='f0',/duplicate/],
 ['mixed generation',f=>f.browser.generation='g2',/generation mismatch/],
 ['wrong browser origin',f=>f.browser.files[0].origin='https://other.example',/browser\/DuckDB evidence/],
 ['HTTP origin mismatch',f=>f.http.origin='https://other.example',/bundle origin/],
 ['HTTP bytes wrong',f=>f.http.files[0].bytes++,/HTTP mismatch/],
 ['browser checksum wrong',f=>f.browser.files[0].content_sha256=h('e'),/browser\/DuckDB evidence/],
 ['DuckDB readback missing',f=>delete f.browser.files[0].duckdb_readback_verified,/browser\/DuckDB evidence/],
 ['range HTTP unverified',f=>f.http.files[0].range='not_requested',/HTTP range/],
 ['range browser unverified',f=>f.browser.files[0].range_verified=false,/browser range/],
 ['mutable URL',f=>{for(const x of [f.catalogue,f.http,f.browser])x.files[0].url='https://cdn.jsdelivr.net/gh/Ventusltd/roads-national@main/data/f0.parquet'},/delivery channel/]
])test(name,()=>{const f=fixture();mutate(f);assert.throws(()=>buildDeliveryAdapter(input(f)),pattern)});
test('independent browser pin mismatch',()=>{const i=input(fixture());i.pins.browser=h('e');assert.throws(()=>buildDeliveryAdapter(i),/browser receipt bundle digest/);});
test('independent HTTP pin mismatch',()=>{const i=input(fixture());i.pins.http=h('e');assert.throws(()=>buildDeliveryAdapter(i),/HTTP receipt bundle digest/);});
