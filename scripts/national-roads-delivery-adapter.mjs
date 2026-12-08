// Read-only bridge from DELIVERY-01 HTTP receipts and independent A06 browser receipts
// into PROMOTION-04's existing delivery adapter. No network requests or pointer mutation.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const require=(ok,msg)=>{if(!ok)throw Error(msg)};
function pinned(bytes,pin,label){
 require(sha(pin)&&hash(bytes)===pin,label+' digest mismatch');
 return JSON.parse(bytes);
}
function index(arr,key,label){
 require(Array.isArray(arr),label+' array required');
 const m=new Map();
 for(const row of arr){const k=row?.[key];require(typeof k==='string'&&k.length>0&&!m.has(k),label+' duplicate/invalid identity');m.set(k,row);}
 return m;
}
function equal(a,b,fields,label){for(const f of fields)require(a[f]===b[f],label+' mismatch: '+f);}
const generationFields=['generation','schema_version','canonical_sha256','source_sha256','quarantine_ledger_sha256'];
const locatorFields=['repository','commit','path','url','bytes','sha256'];
const scope='single-file HTTP readback; not browser, DuckDB, capacity or national coverage proof';
export function buildDeliveryAdapter({inventoryBytes,catalogueBytes,httpBytes,browserBytes,pins,origin,requireRange=false}){
 const inv=pinned(inventoryBytes,pins.inventory,'inventory');
 const cat=pinned(catalogueBytes,pins.catalogue,'candidate catalogue');
 const http=pinned(httpBytes,pins.http,'HTTP receipt bundle');
 const browser=pinned(browserBytes,pins.browser,'browser receipt bundle');
 let parsed;try{parsed=new URL(origin)}catch{throw Error('explicit HTTPS browser origin required')}
 require(parsed.protocol==='https:'&&parsed.origin===origin&&typeof requireRange==='boolean','explicit HTTPS browser origin required');
 require(inv.schema==='globalgrid2050.national_roads.inventory_adapter.v1'&&cat.schema==='globalgrid2050.national_roads.catalogue_adapter.v1'&&http.schema==='globalgrid2050.national_roads.http_receipts.v1'&&browser.schema==='globalgrid2050.national_roads.browser_receipts.v1','adapter schema mismatch');
 require(typeof inv.generation==='string'&&inv.generation.length>0&&typeof inv.schema_version==='string'&&inv.schema_version.length>0&&generationFields.slice(2).every(k=>sha(inv[k])),'generation provenance missing');
 for(const bundle of [cat,http,browser]){
  equal(inv,bundle,generationFields,'generation');
  require(bundle.inventory_sha256===pins.inventory,'inventory pin mismatch');
 }
 require(http.origin===origin&&browser.origin===origin,'bundle origin mismatch');
 const expected=index(inv.files,'file_id','inventory');
 const listed=index(cat.files,'file_id','catalogue');
 const network=index(http.files,'file_id','HTTP receipt');
 const browsers=index(browser.files,'file_id','browser receipt');
 require(expected.size>0&&[listed,network,browsers].every(m=>m.size===expected.size),'file cardinality mismatch');
 const files=[];
 for(const [id,f] of expected){
  const p=listed.get(id),h=network.get(id),b=browsers.get(id);
  require(p&&h&&b,'missing receipt: '+id);
  equal(f,p,['partition_id','bytes','sha256'],id);
  require(typeof p.repository==='string'&&/^Ventusltd\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(p.repository)&&typeof p.commit==='string'&&/^[a-f0-9]{40}$/.test(p.commit)&&typeof p.path==='string'&&p.path.endsWith('.parquet')&&p.path.split('/').every(x=>/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(x))&&Number.isSafeInteger(f.bytes)&&f.bytes>=12&&sha(f.sha256),'invalid immutable file pin: '+id);
  require(p.url==='https://cdn.jsdelivr.net/gh/'+p.repository+'@'+p.commit+'/'+p.path,'unsupported delivery channel: '+id);
  equal(p,h,locatorFields,id+' HTTP');equal(p,b,locatorFields,id+' browser');
  require(h.origin===origin&&h.http_status===200&&h.cors_header_verified===true&&h.scope===scope&&typeof h.verified_at==='string'&&Number.isFinite(Date.parse(h.verified_at)),'HTTP evidence missing: '+id);
  require(!requireRange||h.range==='verified_prefix_only','HTTP range evidence missing: '+id);
  // A06 must generate this separately from a real browser and its existing DuckDB runtime.
  require(b.origin===origin&&b.http_status===200&&b.browser_readback_verified===true&&b.duckdb_readback_verified===true&&b.content_sha256===f.sha256&&b.content_bytes===f.bytes&&typeof b.verified_at==='string'&&Number.isFinite(Date.parse(b.verified_at)),'browser/DuckDB evidence missing: '+id);
  require(!requireRange||b.range_verified===true,'browser range evidence missing: '+id);
  files.push({file_id:id,partition_id:f.partition_id,...Object.fromEntries(locatorFields.map(k=>[k,p[k]])),http_status:200,cors_verified:true,browser_readback_verified:true,duckdb_readback_verified:true,content_sha256:f.sha256,content_bytes:f.bytes});
 }
 files.sort((a,b)=>a.file_id<b.file_id?-1:a.file_id>b.file_id?1:0);
 return {schema:'globalgrid2050.national_roads.delivery_adapter.v1',...Object.fromEntries(generationFields.map(k=>[k,inv[k]])),inventory_sha256:pins.inventory,origin,http_receipts_sha256:pins.http,browser_receipts_sha256:pins.browser,files};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [inventory,catalogue,http,browser,inventoryPin,cataloguePin,httpPin,browserPin,origin,mode]=process.argv.slice(2);
 require((process.argv.length===11||process.argv.length===12)&&(!mode||mode==='--require-range'),'Usage: node bridge.mjs INVENTORY CATALOGUE HTTP BROWSER INV_SHA CAT_SHA HTTP_SHA BROWSER_SHA ORIGIN [--require-range]');
 console.log(JSON.stringify(buildDeliveryAdapter({inventoryBytes:readFileSync(inventory),catalogueBytes:readFileSync(catalogue),httpBytes:readFileSync(http),browserBytes:readFileSync(browser),pins:{inventory:inventoryPin,catalogue:cataloguePin,http:httpPin,browser:browserPin},origin,requireRange:!!mode}),null,2));
}
