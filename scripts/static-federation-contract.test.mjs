import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url)));
const p=read('../config/national-roads-federation-plan.json'),d=read('../.cvaa/contracts/static-federation.json');
test('CVAA candidate contract matches actual federation plan limits',()=>{
 assert.equal(d.exclusive_git_file_ceiling_bytes,p.policy.exclusive_git_file_ceiling_bytes);
 assert.equal(d.preferred_runtime_file_bytes,p.policy.preferred_max_file_bytes);
 assert.equal(d.cdn_file_ceiling_bytes,p.policy.default_cdn_file_ceiling_bytes);
 assert.equal(d.cdn_package_ceiling_bytes,p.policy.default_cdn_package_ceiling_bytes);
 assert.equal(d.cdn_package_ceiling_bytes,50000000);
 assert.equal(p.policy.require_provider_approved_capacity,true);
 assert.equal(d.provider_limits_confirmed_before_publication,true);
});
test('public-good static architecture is consistent and remains inactive',()=>{
 assert.equal(d.dedicated_runtime_server,false);assert.equal(p.policy.zero_dedicated_runtime_server,true);
 assert.equal(d.runtime_compute,'browser-local');assert.equal(p.policy.browser_local_compute,true);
 assert.equal(d.mandatory_api_key,p.policy.mandatory_runtime_api_key);assert.equal(d.mandatory_api_key,false);
 assert.equal(d.national_browser_download,p.policy.national_browser_download);assert.equal(d.national_browser_download,false);
 assert.equal(d.public_good,p.policy.public_good);assert.equal(d.public_good,true);
 assert.equal(d.runtime_estate_crawl,false);assert.equal(d.no_quota_evasion,true);
 assert.equal(d.new_repositories,p.policy.new_repositories);assert.equal(d.new_repositories,false);
 assert.equal(d.publication_enabled,p.publication_enabled);assert.equal(d.publication_enabled,false);
 assert.match(d.cvaa_candidate_commit,/^[a-f0-9]{40}$/);
});
