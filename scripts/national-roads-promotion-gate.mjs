// Read-only pre-promotion gate; no publishing, allocation, network crawling or active-pointer writes.
// Candidate adapter contract: independently pinned inventory and delivery receipts, exact byte hashes.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {FILE_CEILING} from './national-roads-capacity-audit.mjs';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const commit = s => typeof s==='string' && /^[a-f0-9]{40}$/.test(s);
const id = s => typeof s==='string' && /^[A-Za-z0-9_.:/-]{1,240}$/.test(s);
const repo = s => typeof s==='string' && /^Ventusltd\/[A-Za-z0-9_.-]+$/.test(s);
const path = s => typeof s==='string' && s.endsWith('.parquet') && s.split('/').every(x=>/^[A-Za-z0-9_.-]+$/.test(x) && x!=='.' && x!=='..');
const fail = msg => { throw new Error(msg); };
const require = (ok,msg) => {if(!ok) fail(msg);};
function parsePinned(bytes,pin,label){
  require(sha(pin)&&digest(bytes)===pin,label+' trusted digest mismatch');
  return JSON.parse(bytes);
}
function unique(items,key,label){
  require(Array.isArray(items),label+' array required');
  const m=new Map();
  for(const item of items){const k=key(item); require(id(k)&&!m.has(k),label+' invalid or duplicate identity');m.set(k,item);}
  return m;
}
function exact(a,b,fields,label){
  for(const f of fields) require(a[f]===b[f],label+' mismatch: '+f);
}
const fileFields=['partition_id','sha256','bytes'];
const deliveryFields=['repository','commit','path','url',...fileFields];
const regionNames=['England','Scotland','Wales','Northern Ireland'];
export function validatePromotion({planBytes,inventoryBytes,deliveryBytes,catalogueBytes,pins}){
  const plan=parsePinned(planBytes,pins.plan,'plan');
  const inv=parsePinned(inventoryBytes,pins.inventory,'inventory');
  const delivery=parsePinned(deliveryBytes,pins.delivery,'delivery');
  const cat=JSON.parse(catalogueBytes);
  require(plan.schema==='globalgrid2050.national_roads.federation_plan.v1' &&
    plan.publication_enabled===false && plan.policy?.require_atomic_catalogue_promotion===true &&
    plan.policy.exclusive_git_file_ceiling_bytes===FILE_CEILING,'candidate plan required');
  require(inv.schema==='globalgrid2050.national_roads.inventory_adapter.v1' &&
    delivery.schema==='globalgrid2050.national_roads.delivery_adapter.v1' &&
    cat.schema==='globalgrid2050.national_roads.catalogue_adapter.v1','candidate adapter schema mismatch');
  require(id(inv.generation)&&id(inv.schema_version)&&sha(inv.canonical_sha256)&&
    inv.source_sha256===plan.source.sha256&&sha(inv.quarantine_ledger_sha256)&&
    inv.reference_audit_verified===true&&inv.geographic_coverage_verified===true,'independent national coverage/reference evidence required');
  require(Array.isArray(inv.regions)&&inv.regions.length===4&&regionNames.every(x=>inv.regions.includes(x)),'four-country coverage required');
  for(const x of [delivery,cat]){
    exact(inv,x,['generation','schema_version','canonical_sha256','source_sha256','quarantine_ledger_sha256'],'generation');
    require(x.inventory_sha256===pins.inventory,'inventory pin mismatch');
  }
  require(cat.delivery_sha256===pins.delivery&&cat.license===plan.source.license&&cat.attribution===plan.source.attribution,'delivery or ODbL provenance mismatch');
  const expected=unique(inv.partitions,x=>x.partition_id,'inventory partitions');
  const listed=unique(cat.partitions,x=>x.partition_id,'catalogue partitions');
  require(expected.size>0&&expected.size===listed.size,'partition coverage mismatch');
  for(const [k,p] of expected){
    const q=listed.get(k);
    require(q&&regionNames.includes(p.region)&&id(p.crs)&&p.crs===q.crs&&p.region===q.region,'partition CRS/region mismatch: '+k);
    require(['verified','verified_empty'].includes(p.coverage_status)&&p.coverage_status===q.coverage_status,'missing/degraded partition: '+k);
    require(Array.isArray(p.extent)&&p.extent.length===4&&p.extent.every(Number.isFinite)&&
      p.extent[0]<p.extent[2]&&p.extent[1]<p.extent[3]&&JSON.stringify(p.extent)===JSON.stringify(q.extent),'extent mismatch: '+k);
  }
  require(regionNames.every(r=>inv.partitions.some(p=>p.region===r)),'region has no partition evidence');
  const files=unique(inv.files,x=>x.file_id,'inventory files');
  const published=unique(cat.files,x=>x.file_id,'catalogue files');
  const received=unique(delivery.files,x=>x.file_id,'delivery files');
  require(files.size>0&&files.size===published.size&&files.size===received.size,'file cardinality mismatch');
  const occupied=new Set(), counts=new Map();
  for(const [k,f] of files){
    require(expected.has(f.partition_id)&&sha(f.sha256)&&Number.isSafeInteger(f.bytes)&&f.bytes>0&&f.bytes<FILE_CEILING,'invalid inventory file: '+k);
    const p=published.get(k),d=received.get(k);
    require(p&&d,'missing file: '+k);
    exact(f,p,fileFields,k);exact(p,d,deliveryFields,k);
    require(repo(p.repository)&&commit(p.commit)&&path(p.path),'unsafe immutable locator: '+k);
    const raw='https://raw.githubusercontent.com/'+p.repository+'/'+p.commit+'/'+p.path;
    const cdn='https://cdn.jsdelivr.net/gh/'+p.repository+'@'+p.commit+'/'+p.path;
    require(p.url===raw||p.url===cdn,'unsupported or mutable locator: '+k);
    if(p.url===cdn)require(f.bytes<=plan.policy.default_cdn_file_ceiling_bytes,'CDN individual file ceiling: '+k);
    require(d.http_status===200&&d.cors_verified===true&&d.browser_readback_verified===true&&d.content_sha256===f.sha256&&d.content_bytes===f.bytes,'delivery readback failed: '+k);
    const location=[p.repository.toLowerCase(),p.commit,p.path].join('/');
    require(!occupied.has(location),'duplicate physical file location: '+k);occupied.add(location);
    counts.set(f.partition_id,(counts.get(f.partition_id)||0)+1);
  }
  for(const [k,p] of expected)require(p.coverage_status==='verified_empty'?!counts.has(k):counts.has(k),'partition files inconsistent: '+k);
  // Receipt only. The allocator's independent capacity/budget gate and explicit
  // Course of Time approval are still required before any pointer change.
  return {schema:'globalgrid2050.national_roads.promotion_candidate.v1',generation:inv.generation,
    catalogue_sha256:digest(catalogueBytes),inventory_sha256:pins.inventory,delivery_sha256:pins.delivery,
    plan_sha256:pins.plan,partitions:expected.size,files:files.size,
    admission_checks_passed:true,publication_enabled:false,navigation_allowed:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [plan,inventory,delivery,catalogue,planPin,inventoryPin,deliveryPin]=process.argv.slice(2);
  require(process.argv.length===9,'Usage: node gate.mjs PLAN INVENTORY DELIVERY CATALOGUE TRUSTED_PLAN_SHA TRUSTED_INVENTORY_SHA TRUSTED_DELIVERY_SHA');
  console.log(JSON.stringify(validatePromotion({planBytes:readFileSync(plan),inventoryBytes:readFileSync(inventory),deliveryBytes:readFileSync(delivery),catalogueBytes:readFileSync(catalogue),pins:{plan:planPin,inventory:inventoryPin,delivery:deliveryPin}}),null,2));
}
