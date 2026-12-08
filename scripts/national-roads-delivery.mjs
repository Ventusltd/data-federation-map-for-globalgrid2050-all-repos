#!/usr/bin/env node
// Read-only delivery gate for a single existing federation file pin.
// This is not an allocator, catalogue, publication command or browser runtime.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {FILE_CEILING} from './national-roads-capacity-audit.mjs';

const fail = message => {throw new Error(message)};
const safe = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const magic = Buffer.from('PAR1');

export function deliveryURL(pin, policy) {
  if (!pin || typeof pin.repository !== 'string' ||
      !/^Ventusltd\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(pin.repository) ||
      !commit.test(pin.commit || '') || !sha.test(pin.sha256 || '') ||
      typeof pin.path !== 'string' || !pin.path.endsWith('.parquet') ||
      !pin.path.split('/').every(p => safe.test(p)) ||
      !Number.isSafeInteger(pin.bytes) || pin.bytes < 12 ||
      pin.bytes >= FILE_CEILING) fail('Invalid immutable Parquet pin');
  const ceiling = policy?.default_cdn_file_ceiling_bytes;
  if (!Number.isSafeInteger(ceiling) || ceiling < 12 || ceiling > FILE_CEILING ||
      pin.bytes > ceiling) fail('File exceeds configured CDN ceiling');
  return 'https://cdn.jsdelivr.net/gh/' + pin.repository + '@' + pin.commit + '/' + pin.path;
}

function checkOrigin(origin) {
  if (typeof origin !== 'string') fail('Explicit browser origin required');
  let parsed;
  try {parsed = new URL(origin)} catch {fail('Invalid origin')}
  if (parsed.protocol !== 'https:' || parsed.origin !== origin) fail('HTTPS origin only');
}
function cors(response, origin) {
  const allowed = response.headers.get('access-control-allow-origin');
  if (allowed !== '*' && allowed !== origin) fail('CORS origin not allowed');
}
async function cancel(response) {
  try {await response?.body?.cancel()} catch {}
}
async function request(url, origin, fetchImpl, signal, extra = {}) {
  const response = await fetchImpl(url, {method:'GET', redirect:'error',
    credentials:'omit', signal, headers:{Origin:origin, ...extra}});
  try {
    if (response.redirected || (response.url && response.url !== url)) fail('Unexpected delivery URL');
    if ([429,503].includes(response.status)) {
      const e = new Error('Provider deferred delivery: ' + response.status);
      e.retryAfter = response.headers.get('retry-after');
      throw e;
    }
    cors(response, origin);
    return response;
  } catch(e) {await cancel(response); throw e}
}
async function readBounded(response, expected) {
  if (!response.body) fail('Missing response body');
  // Content-Length can describe encoded wire bytes. Enforce it only when identity encoded.
  const length = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if (length !== null && (!encoding || encoding === 'identity') &&
      (!/^\d+$/.test(length) || Number(length) !== expected)) {
    await cancel(response); fail('Content-Length mismatch');
  }
  const reader = response.body.getReader(), hash = createHash('sha256');
  let size = 0, first = Buffer.alloc(0), tail = Buffer.alloc(0);
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > expected) fail('Response exceeds pinned length');
      const chunk = Buffer.from(value.buffer,value.byteOffset,value.byteLength);
      hash.update(chunk);
      if (first.length < 4) first = Buffer.concat([first,chunk.subarray(0,4-first.length)]);
      tail = Buffer.concat([tail,chunk.subarray(Math.max(0,chunk.length-4))]).subarray(-4);
    }
    if (size !== expected) fail('Truncated response');
    return {size,sha256:hash.digest('hex'),first,tail};
  } catch(e) {try {await reader.cancel()} catch {} throw e}
  finally {reader.releaseLock()}
}

export async function verifyDelivery(pin, policy, {origin, fetchImpl=fetch,
  timeoutMs=60000, requireRange=false, signal} = {}) {
  const url = deliveryURL(pin,policy);
  checkOrigin(origin);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000 ||
      typeof requireRange !== 'boolean') fail('Invalid verification settings');
  const deadline = AbortSignal.timeout(timeoutMs);
  const active = signal ? AbortSignal.any([signal,deadline]) : deadline;
  active.throwIfAborted();
  const response = await request(url,origin,fetchImpl,active);
  if (response.status !== 200) {await cancel(response); fail('Expected HTTP 200, got ' + response.status)}
  const read = await readBounded(response,pin.bytes);
  if (read.sha256 !== pin.sha256) fail('SHA256 mismatch');
  if (!read.first.equals(magic) || !read.tail.equals(magic)) fail('Parquet magic mismatch');
  let range = 'not_requested';
  if (requireRange) {
    const partial = await request(url,origin,fetchImpl,active,{Range:'bytes=0-3'});
    try {
      if (partial.status !== 206 ||
          partial.headers.get('content-range') !== 'bytes 0-3/'+pin.bytes) fail('Range response invalid');
      const exposed = (partial.headers.get('access-control-expose-headers') || '')
        .toLowerCase().split(',').map(x=>x.trim());
      if (!exposed.includes('*') && !exposed.includes('content-range')) fail('Content-Range not browser-exposed');
      const part = await readBounded(partial,4);
      if (!part.first.equals(read.first)) fail('Range bytes mismatch');
      range = 'verified_prefix_only';
    } catch(e) {await cancel(partial); throw e}
  }
  active.throwIfAborted();
  return {repository:pin.repository,commit:pin.commit,path:pin.path,bytes:read.size,
    sha256:read.sha256,url,origin,http_status:200,cors_header_verified:true,
    range,verified_at:new Date().toISOString(),
    scope:'single-file HTTP readback; not browser, DuckDB, capacity or national coverage proof'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [pinPath,planPath,origin,mode] = process.argv.slice(2);
  if (!pinPath || !planPath || !origin || (mode && mode !== '--require-range'))
    fail('Usage: node scripts/national-roads-delivery.mjs PIN_JSON PLAN_JSON HTTPS_ORIGIN [--require-range]');
  try {
    const pin = JSON.parse(readFileSync(pinPath,'utf8'));
    const plan = JSON.parse(readFileSync(planPath,'utf8'));
    console.log(JSON.stringify(await verifyDelivery(pin,plan.policy,{origin,requireRange:!!mode}),null,2));
  } catch(e) {
    console.error(JSON.stringify({verified:false,error:e.message,retry_after:e.retryAfter??null}));
    process.exitCode=1;
  }
}
