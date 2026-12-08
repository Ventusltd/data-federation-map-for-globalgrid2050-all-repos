#!/usr/bin/env node
// Read-only capacity audit for the existing national-roads federation plan.
// Input: a complete owner repository metadata capture, not a runtime catalogue.
// No crawling of data blobs, publication, writes to candidate repositories, or new registry.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

const OWNER = 'Ventusltd';
export const REPO_CEILING = 500_000_000;
export const FILE_CEILING = 90_000_000;
const safeName = /^[A-Za-z0-9_.-]+$/;
const fail = message => {throw new Error(message)};
const cmp = (a,b) => a<b?-1:a>b?1:0;

export function auditCapacity(plan, capture) {
  if(plan?.schema !== 'globalgrid2050.national_roads.federation_plan.v1' ||
     plan.publication_enabled !== false ||
     plan.roles?.catalogue !== OWNER+'/data-federation-map-for-globalgrid2050-all-repos' ||
     plan.policy?.require_provider_approved_capacity !== true ||
     plan.policy?.require_existing_data_preservation !== true ||
     plan.policy?.new_repositories !== false) fail('Federation plan invalid or not in audit state');
  if(plan.policy.repository_reported_size_ceiling_bytes !== REPO_CEILING ||
     plan.policy.exclusive_git_file_ceiling_bytes !== FILE_CEILING ||
     !Array.isArray(plan.candidate_storage)) fail('Missing size policy or relevant storage candidates');
  const priority = plan.candidate_storage.map(x=>x.repository);
  if(priority.length<1 || new Set(priority).size!==priority.length ||
     priority.some(x=>typeof x!=='string'||!x.startsWith(OWNER+'/')||!safeName.test(x.slice(OWNER.length+1))))
     fail('Malformed relevant storage candidates');
  if(capture?.owner !== OWNER || capture.complete !== true ||
     !Number.isSafeInteger(capture.repository_count) ||
     !Array.isArray(capture.repositories) || capture.repositories.length !== capture.repository_count ||
     capture.repository_count < 1) fail('Complete owner inventory required');
  const seen = new Set(), eligible = [], excluded = [];
  for(const r of capture.repositories) {
    if(r?.owner?.login !== OWNER || !safeName.test(r.name||'') ||
       !Number.isSafeInteger(r.size) || r.size < 0 || r.size > Number.MAX_SAFE_INTEGER/1024 ||
       typeof r.archived !== 'boolean' || typeof r.permissions?.push !== 'boolean' ||
       !['public','private','internal'].includes(r.visibility) ||
       seen.has(r.name.toLowerCase())) fail('Malformed or duplicate repository metadata');
    seen.add(r.name.toLowerCase());
    const estimated = r.size*1024; // conservative conversion of reported KB
    const reason = r.archived?'archived':r.visibility!=='public'?'not public':
      !r.permissions.push?'not writable':estimated>=REPO_CEILING?'at or above 500 MB':null;
    if(reason) {excluded.push({repository:OWNER+'/'+r.name,reason}); continue;}
    const rank=priority.indexOf(OWNER+'/'+r.name);
    eligible.push({repository:OWNER+'/'+r.name,reported_kb:r.size,estimated_bytes:estimated,
      nominal_headroom_bytes:REPO_CEILING-estimated,priority:rank<0?'overflow':'relevant',
      priority_order:rank<0?priority.length:rank,approved_capacity_bytes:null,
      publication_enabled:false});
  }
  eligible.sort((a,b)=>a.priority_order-b.priority_order||a.estimated_bytes-b.estimated_bytes||cmp(a.repository,b.repository));
  excluded.sort((a,b)=>cmp(a.repository,b.repository));
  return {schema:'globalgrid2050.national_roads.capacity_audit.v1',
    catalogue:plan.roles.catalogue,repository_count:capture.repository_count,
    repo_ceiling_bytes:REPO_CEILING,exclusive_file_ceiling_bytes:FILE_CEILING,
    preferred_runtime_file_bytes:plan.policy.preferred_max_file_bytes,
    cdn_file_ceiling_bytes:plan.policy.default_cdn_file_ceiling_bytes,
    cdn_package_ceiling_bytes:plan.policy.default_cdn_package_ceiling_bytes,
    source_sha256:plan.source.sha256,eligible,excluded,
    publication_enabled:false,allocation_status:'pending measured national inventory and approved serving capacity',
    caveat:'Reported Git size is not measured remaining hosting capacity. Do not sum nominal headroom as a hosting entitlement.'};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [planPath,capturePath]=process.argv.slice(2);
  if(!planPath||!capturePath) fail('Usage: node scripts/national-roads-capacity-audit.mjs PLAN CAPTURE');
  const p=readFileSync(planPath), c=readFileSync(capturePath);
  const receipt=auditCapacity(JSON.parse(p),JSON.parse(c));
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  console.log(JSON.stringify({...receipt,plan_sha256:digest(p),capture_sha256:digest(c)},null,2));
}
