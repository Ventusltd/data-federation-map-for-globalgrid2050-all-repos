// Optional local input adapter for GridAtlas's existing VEDIC readVerifiedShard.
// Browser-compatible: no network, storage, signalling, new worker or database.
// The caller supplies a geographically selected, independently trusted catalogue view.
// Peer/user metadata is never used to create or change a trusted file pin.
const fail=message=>{throw Error(message)};
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_.:/-]{1,240}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const FILE_CEILING=90_000_000;
const safeSegment=/^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function validatePin(p,maxFileBytes){
  if(!id(p?.file_id)||!id(p.partition_id)||!sha(p.sha256)||
     !integer(p.bytes,12,maxFileBytes)||p.bytes>=FILE_CEILING||
     typeof p.repository!=='string'||!/^Ventusltd\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(p.repository)||
     typeof p.commit!=='string'||!/^[a-f0-9]{40}$/.test(p.commit)||
     typeof p.path!=='string'||!p.path.endsWith('.parquet')||
     !p.path.split('/').every(s=>safeSegment.test(s)))fail('Invalid trusted public Parquet pin');
  const raw='https://raw.githubusercontent.com/'+p.repository+'/'+p.commit+'/'+p.path;
  const cdn='https://cdn.jsdelivr.net/gh/'+p.repository+'@'+p.commit+'/'+p.path;
  if(p.url!==raw&&p.url!==cdn)fail('Immutable catalogue URL required');
}

// Files must be genuine immutable browser Blobs, not duck-typed stream providers.
// The adapter makes no readback claim; the existing reader verifies exact bytes and SHA.
export function createLocalShardTransport({trustedEntries,localFiles,maxEntries,maxBytes,maxFileBytes,
    license,attribution,consent}={}){
  if(consent!==true||license!=='ODbL-1.0'||attribution!=='© OpenStreetMap contributors')
    fail('Explicit consent and public road-data provenance required');
  if(!integer(maxEntries,1,256)||!integer(maxBytes,12,Number.MAX_SAFE_INTEGER)||
     !integer(maxFileBytes,12,FILE_CEILING-1)||
     !Array.isArray(trustedEntries)||trustedEntries.length>maxEntries||
     !Array.isArray(localFiles)||localFiles.length>maxEntries)fail('Explicit bounded local window required');
  const pins=new Map(), urls=new Set(), physical=new Set();
  for(const p of trustedEntries){
    validatePin(p,maxFileBytes);
    const location=p.repository.toLowerCase()+'@'+p.commit+'/'+p.path;
    if(pins.has(p.file_id)||urls.has(p.url)||physical.has(location))fail('Duplicate trusted identity');
    // Copy only the fields required; never retain mutable caller pin objects.
    pins.set(p.file_id,{file_id:p.file_id,partition_id:p.partition_id,url:p.url,bytes:p.bytes,sha256:p.sha256});
    urls.add(p.url);physical.add(location);
  }
  const residents=new Map(), offered=new Set();
  let retained=0,closed=false,requests=0,misses=0;
  for(const item of localFiles){
    const p=pins.get(item?.file_id);
    if(!p||offered.has(item.file_id))fail('Unselected or duplicate local file');
    if(!(item.blob instanceof Blob)||item.blob.size!==p.bytes)fail('Local file length/type mismatch');
    if(p.bytes>maxBytes-retained)fail('Local input byte budget exceeded');
    // Slice returns a native immutable Blob rather than retaining a caller subclass.
    const blob=Blob.prototype.slice.call(item.blob,0,p.bytes);
    residents.set(p.url,{blob,bytes:p.bytes});offered.add(item.file_id);retained+=p.bytes;
  }
  async function fetcher(url,{signal,method='GET',credentials,redirect}={}){
    if(closed)fail('Local transport closed');
    signal?.throwIfAborted();
    if(method!=='GET'||(credentials!==undefined&&credentials!=='omit')||
       (redirect!==undefined&&redirect!=='error')||typeof url!=='string')fail('Local read only');
    requests++;
    const found=residents.get(url);
    if(!found){misses++;fail('Local shard unavailable; no automatic network fallback')}
    // Response is an in-process transport shim, NOT an HTTP/CORS receipt.
    // GridAtlas's existing reader bounds and hashes the stream before admission.
    return new Response(found.blob.stream(),{status:200,headers:{
      'Content-Length':String(found.bytes),'Content-Type':'application/octet-stream',
      'X-GridAtlas-Source':'local-unverified-input'}});
  }
  const snapshot=()=>({local_entries:residents.size,retained_blob_bytes:retained,
    requests,misses,closed,network_requests:0,automatic_seeding:false,
    scope:'local input references only; not browser process memory or admitted data'});
  function close(){closed=true;residents.clear();pins.clear();urls.clear();physical.clear();offered.clear();retained=0;return snapshot()}
  return {fetcher,snapshot,close};
}
