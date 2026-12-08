// Archival release preflight and bounded local byte readback; no uploads/downloads.
import {createHash} from 'node:crypto';
import {open,readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
export const RELEASE_LIMIT=2**31;
const sha=/^[a-f0-9]{64}$/;
const name=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const require=(condition,message)=>{if(!condition)throw Error(message);};

export function planArchive(pins) {
  require(Array.isArray(pins)&&pins.length>0,'Missing archive pins');
  const ids=new Set(), names=new Set();
  let total=0;
  for(const p of pins) {
    require(positive(p?.id)&&!ids.has(p.id)&&name.test(p.name||'')&&!names.has(p.name)&&
      positive(p.bytes)&&p.bytes<RELEASE_LIMIT&&typeof p.sha256==='string'&&sha.test(p.sha256),'Invalid, duplicate or oversized archive pin');
    ids.add(p.id);names.add(p.name);total+=p.bytes;
    require(Number.isSafeInteger(total),'Unsafe total size');
  }
  return {assets:pins.length,total_bytes:total,exclusive_asset_ceiling_bytes:RELEASE_LIMIT,
    channel:'github-release-archive-only',publication_authorized:false,preservation_verified:false};
}

export function matchReleaseAsset(pin,release,{repository,releaseId,tag,assetId}) {
  planArchive([pin]);
  require(typeof repository==='string'&&/^Ventusltd\/[A-Za-z0-9_.-]+$/.test(repository)&&positive(releaseId)&&
    typeof tag==='string'&&name.test(tag)&&positive(assetId),'Invalid trusted release locator');
  require(release?.id===releaseId&&release.tag_name===tag&&release.draft===false&&release.immutable===true&&
    release.html_url==='https://github.com/'+repository+'/releases/tag/'+tag&&Array.isArray(release.assets),'Release not pinned, published and immutable');
  const matches=release.assets.filter(a=>a.id===assetId||a.name===pin.name);
  require(matches.length===1,'Missing or ambiguous release asset');
  const a=matches[0];
  require(a.id===assetId&&a.name===pin.name&&a.size===pin.bytes&&a.state==='uploaded'&&
    a.digest==='sha256:'+pin.sha256&&a.browser_download_url==='https://github.com/'+repository+'/releases/download/'+tag+'/'+pin.name,
    'Release asset metadata mismatch');
  return {repository,release_id:releaseId,tag,asset_id:assetId,name:pin.name,bytes:pin.bytes,sha256:pin.sha256,
    release_metadata_matches:true,readback_verified:false};
}

export async function verifyLocalReadback(pin,path) {
  planArchive([pin]);
  const handle=await open(path,'r');
  try {
    const before=await handle.stat();
    require(before.isFile()&&before.size===pin.bytes,'Readback file size/type mismatch');
    const digest=createHash('sha256');
    let bytes=0;
    for await(const chunk of handle.createReadStream({autoClose:false,highWaterMark:1024*1024})) {
      bytes+=chunk.length;require(bytes<=pin.bytes,'Readback exceeded pinned size');digest.update(chunk);
    }
    const after=await handle.stat();
    require(bytes===pin.bytes&&after.size===before.size&&after.mtimeMs===before.mtimeMs&&after.ctimeMs===before.ctimeMs&&
      digest.digest('hex')===pin.sha256,'Readback digest/size changed or mismatched');
    return {name:pin.name,bytes,sha256:pin.sha256,local_bytes_verified:true};
  } finally {await handle.close();}
}

export async function verifyArchive(pin,release,locator,localPath) {
  const metadata=matchReleaseAsset(pin,release,locator);
  const bytes=await verifyLocalReadback(pin,localPath);
  return {...metadata,...bytes,readback_verified:true,
    preservation_verified:false,publication_authorized:false,
    caveat:'Local bytes match pinned release metadata; independently prove download provenance and retention. No runtime approval.'};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [pinsPath]=process.argv.slice(2);
  require(pinsPath,'Usage: node scripts/artifact-release-archive.mjs PINS_JSON');
  console.log(JSON.stringify(planArchive(JSON.parse(await readFile(pinsPath,'utf8'))),null,2));
}
