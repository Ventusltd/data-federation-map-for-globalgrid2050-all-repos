// Transport-independent admission for public immutable data only.
// No network, peer discovery, cache worker, or DuckDB instance.
const sha=/^[a-f0-9]{64}$/;
const idPattern=/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/;
const MAX=5_000_000;
const validId=s=>typeof s==='string'&&idPattern.test(s)&&!s.split('/').includes('..');
const fail=(ok,msg)=>{if(!ok)throw new Error(msg);};
const digest=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export async function openTrustedInventory(manifestBytes,expectedSha,{maxFileBytes=MAX,maxManifestBytes=MAX}={}) {
  fail(Number.isSafeInteger(maxFileBytes)&&maxFileBytes>0&&maxFileBytes<=MAX&&Number.isSafeInteger(maxManifestBytes)&&maxManifestBytes>0&&maxManifestBytes<=MAX,'Invalid local budget');
  fail(manifestBytes instanceof Uint8Array&&manifestBytes.length>0&&manifestBytes.length<=maxManifestBytes&&typeof expectedSha==='string'&&sha.test(expectedSha),'Invalid manifest pin');
  const snapshot=new Uint8Array(manifestBytes);
  fail(await digest(snapshot)===expectedSha,'Untrusted manifest bytes');
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(snapshot));
  fail(m?.schema==='cc001-public-offline-pins.v1'&&validId(m.generation)&&m.public_data===true&&typeof m.license==='string'&&m.license.length>0&&typeof m.attribution==='string'&&m.attribution.length>0&&Array.isArray(m.files)&&m.files.length>0,'Invalid public inventory projection');
  const pins=new Map();
  for(const p of m.files) {
    fail(validId(p?.file_id)&&!pins.has(p.file_id)&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.bytes<=maxFileBytes&&typeof p.sha256==='string'&&sha.test(p.sha256),'Invalid or duplicate file pin');
    pins.set(p.file_id,Object.freeze({file_id:p.file_id,bytes:p.bytes,sha256:p.sha256}));
  }
  let busy=false;
  return Object.freeze({
    generation:m.generation,manifest_sha256:expectedSha,license:m.license,attribution:m.attribution,
    fileCount:pins.size,
    // Caller must supply an immutable native Blob, e.g. explicit local file or received bytes.
    async admit(fileId,blob) {
      const p=pins.get(fileId);
      fail(p,'Unknown logical file ID');
      fail(blob instanceof Blob&&blob.size===p.bytes,'Local file size/type mismatch');
      fail(!busy,'Local admission already in progress');
      busy=true;
      try {
      const bytes=new Uint8Array(await blob.arrayBuffer());
      fail(bytes.length===p.bytes&&await digest(bytes)===p.sha256,'Local content integrity mismatch');
      // Fresh caller-owned bytes. Caller must not mutate before shared DuckDB consumption.
      return {bytes,receipt:Object.freeze({file_id:fileId,generation:m.generation,manifest_sha256:expectedSha,bytes:p.bytes,sha256:p.sha256,content_verified:true,transport:'local-input',duckdb_readback_verified:false,navigation_allowed:false,publication_authorized:false})};
      } finally {busy=false;}
    }
  });
}
