// Read-only artifact retention assurance. Metadata is not byte verification.
// No downloads, publication, placement, or credentials.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const hash = /^[a-f0-9]{64}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const utc = s => {
  if(typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) throw Error('Expected UTC timestamp');
  const t=Date.parse(s);
  if(!Number.isFinite(t) || new Date(t).toISOString().replace('.000Z','Z')!==s) throw Error('Invalid timestamp');
  return t;
};

export function auditRetention(expected, metadata, asOf, warningDays=14) {
  const now=utc(asOf);
  if(!positive(warningDays) || warningDays>365) throw Error('Invalid warning horizon');
  if(!Array.isArray(expected)||!expected.length||!Array.isArray(metadata)) throw Error('Missing artifact inventory');
  const byId=new Map();
  for(const a of metadata) {
    if(!positive(a?.id)||byId.has(a.id)) throw Error('Invalid or duplicate artifact metadata ID');
    byId.set(a.id,a);
  }
  const ids=new Set();
  const rows=expected.map(e=>{
    if(!positive(e?.id)||ids.has(e.id)||typeof e.name!=='string'||!e.name||
      !hash.test(e.sha256)||!positive(e.bytes)) throw Error('Invalid or duplicate expected artifact');
    ids.add(e.id);
    const a=byId.get(e.id);
    if(!a) return {id:e.id,status:'MISSING'};
    const expiry=utc(a.expires_at);
    if(a.name!==e.name||a.digest!=='sha256:'+e.sha256||a.size_in_bytes!==e.bytes||
      typeof a.expired!=='boolean') return {id:e.id,status:'METADATA_MISMATCH'};
    if(a.expired||expiry<=now) return {id:e.id,status:'EXPIRED',expires_at:a.expires_at};
    return {id:e.id,status:expiry-now<=warningDays*86400000?'EXPIRING':'TEMPORARY',
      expires_at:a.expires_at,remaining_seconds:(expiry-now)/1000};
  }).sort((a,b)=>a.id-b.id);
  return {as_of:asOf,warning_days:warningDays,artifacts:rows,
    metadata_matches:rows.every(x=>['TEMPORARY','EXPIRING'].includes(x.status)),
    preservation_verified:false,publication_authorized:false,
    note:'Metadata comparison only; permanent preservation requires an independently verified durable copy.'};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [expected,metadata,asOf]=process.argv.slice(2);
  if(!expected||!metadata||!asOf) throw Error('Usage: node scripts/artifact-retention-audit.mjs EXPECTED_JSON METADATA_JSON AS_OF_UTC');
  const receipt=auditRetention(JSON.parse(readFileSync(expected,'utf8')),JSON.parse(readFileSync(metadata,'utf8')),asOf);
  console.log(JSON.stringify(receipt,null,2));
  if(!receipt.metadata_matches) process.exitCode=1;
}
