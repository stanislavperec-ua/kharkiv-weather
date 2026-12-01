// Test of the WeatherNow RPC entry point (v1.65.0) in bot/src/index.js.
// Loads the REAL bot module (the 'cloudflare:workers' import is stubbed),
// runs WeatherNow.now() with a fake env and compares the answer with the
// existing code path: fetchWeather(lat, lon, { source: 'smart' }, env) and
// hourly.temperature_2m[findNowIdx(...)].
//
// The fake env holds a copy of the accuracy cell acc:loc:49.9_36.0 (Budy):
//   node scripts/test-weather-now.mjs <path-to-acc-cell.json>
// Without an argument the script reads it read-only with
//   npx wrangler kv key get "acc:loc:49.9_36.0" --namespace-id <STATS> --remote
//
// Runs in UTC like the Workers runtime (findNowIdx parses local times as UTC):
// the script sets process.env.TZ = 'UTC' itself; `TZ=UTC node ...` also works.
// Makes real requests to Open-Meteo; one case waits for the 10 s timeout.
process.env.TZ = 'UTC';

import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BOT_SRC = join(ROOT, 'bot', 'src', 'index.js');
const I18N = join(ROOT, 'bot', 'src', 'i18n.js');
const STATS_NS = '32f4dd2c3a4a4d488fbfc92538035c30';
const BUDY = { lat: 49.8913, lon: 36.021, cell: '49.9_36.0' };

let failed = 0;
const assert = (cond, name, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`);
  if (!cond) failed++;
};
const round1 = (v) => (typeof v === 'number' && Number.isFinite(v)) ? Math.round(v * 10) / 10 : null;
const isRound1 = (v) => v === null || (typeof v === 'number' && Math.abs(v * 10 - Math.round(v * 10)) < 1e-9);

if (new Date().getTimezoneOffset() !== 0) {
  console.error('Timezone is not UTC; run with TZ=UTC');
  process.exit(2);
}

// --- accuracy cell copy (read-only) ---
let cellJson;
if (process.argv[2]) {
  cellJson = readFileSync(process.argv[2], 'utf8');
} else {
  cellJson = execFileSync('npx', ['wrangler', 'kv', 'key', 'get', `acc:loc:${BUDY.cell}`,
    '--namespace-id', STATS_NS, '--remote'],
    { cwd: join(ROOT, 'bot'), encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32' });
}
const cell = JSON.parse(cellJson);
const cellSamples = cell.records.filter(r => r && r.actual).length;
console.log(`acc:loc:${BUDY.cell}: ${cell.records.length} records, ${cellSamples} with actual`);

// --- load the real module with the Workers-only import stubbed ---
const src = readFileSync(BOT_SRC, 'utf8');
const stubRe = /import\s*\{\s*WorkerEntrypoint\s*\}\s*from\s*['"]cloudflare:workers['"];?/;
if (!stubRe.test(src)) throw new Error('cloudflare:workers import not found');
const patched = src
  .replace(stubRe, 'class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
  .replace(/from\s*['"]\.\/i18n\.js['"]/, `from ${JSON.stringify(pathToFileURL(I18N).href)}`)
  + '\nexport { fetchWeather, findNowIdx, getSmartConfig };\n';
const tmpFile = join(tmpdir(), `meteo-weather-now-test-${process.pid}.mjs`);
writeFileSync(tmpFile, patched);
let mod;
try {
  mod = await import(pathToFileURL(tmpFile).href);
} finally {
  unlinkSync(tmpFile);
}

// --- fetch: memoized real network, so both paths see identical upstream data ---
const realFetch = globalThis.fetch;
const memo = new Map();
let fetchCalls = 0;
const memoFetch = async (url, init) => {
  fetchCalls++;
  const key = String(url);
  if (!memo.has(key)) {
    const r = await realFetch(url, init);
    memo.set(key, { status: r.status, ok: r.ok, body: await r.text() });
  }
  const m = memo.get(key);
  return new Response(m.body, { status: m.status });
};
globalThis.fetch = memoFetch;

// --- fake env and ctx ---
function makeEnv(initial, { throwOnGet = false } = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  const puts = [];
  return {
    puts,
    store,
    STATS: {
      async get(key, opts) {
        if (throwOnGet) throw new Error('KV down');
        const v = store.get(key);
        if (v == null) return null;
        return (opts && opts.type === 'json') ? JSON.parse(v) : v;
      },
      async put(key, value) { puts.push(key); store.set(key, value); }
    }
  };
}
function makeCtx() {
  const pending = [];
  return { pending, waitUntil(p) { pending.push(p); }, async settle() { await Promise.all(pending); } };
}

const HOUR = 3600 * 1000;
const env = makeEnv({
  [`acc:loc:${BUDY.cell}`]: cell,
  // registry: the cell is present but stale (13 h), another cell is fresh
  'acc:registry': { locations: [
    { lat: 49.9, lon: 36, lastReq: Date.now() - 13 * HOUR },
    { lat: 50, lon: 36.2, lastReq: Date.now() - 1 * HOUR }
  ] }
});

// ============ 1. Budy through the entry point class ============
const ctx = makeCtx();
const entry = new mod.WeatherNow(ctx, env);
const ans = await entry.now(BUDY.lat, BUDY.lon);
await ctx.settle();
console.log('\nAnswer for Budy:', JSON.stringify(ans, null, 2));
assert(ans && ans.ok === true, 'Budy: ok:true');
assert(ans.source === 'smart', 'Budy: source smart (cell has weights)', ans.source);
assert(ans.cell === BUDY.cell, 'Budy: cell 49.9_36.0', ans.cell);
assert(ans.samples === cellSamples, 'Budy: samples = records with actual', `${ans.samples}`);
assert(['t', 'feels', 'tMin', 'tMax'].every(k => isRound1(ans[k])), 'Budy: numbers rounded to 0.1');
assert(Number.isInteger(ans.code), 'Budy: code is an integer WMO code', String(ans.code));
assert(/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(ans.hour), 'Budy: hour is local ISO hour', ans.hour);
assert(typeof ans.utcOffsetSec === 'number', 'Budy: utcOffsetSec present', String(ans.utcOffsetSec));
assert(ans.credit === 'Open-Meteo.com, CC BY 4.0', 'Budy: credit');
assert(typeof ans.at === 'number' && Math.abs(Date.now() - ans.at) < 60000, 'Budy: at = Date.now()');

// ============ 2. Same value as the existing code path ============
const fc = await mod.fetchWeather(BUDY.lat, BUDY.lon, { source: 'smart' }, env);
const idx = mod.findNowIdx(fc.hourly.time, fc.utcOffsetSec);
const expectT = round1(fc.hourly.temperature_2m[idx]);
assert(ans.t === expectT, 't equals existing Smart path (fetchWeather + findNowIdx)', `${ans.t} vs ${expectT}`);
assert(ans.feels === round1(fc.hourly.apparent_temperature[idx]), 'feels matches the same hour');
assert(ans.code === Math.round(fc.hourly.weather_code[idx]), 'code matches the same hour');
assert(ans.tMin === round1(fc.daily.temperature_2m_min[0]) && ans.tMax === round1(fc.daily.temperature_2m_max[0]),
  'tMin/tMax = today daily min/max');
assert(ans.hour === fc.hourly.time[idx], 'hour = hourly.time[nowIdx]');
const fcAvg = await mod.fetchWeather(BUDY.lat, BUDY.lon, { source: 'avg' }, env);
const avgT = round1(fcAvg.hourly.temperature_2m[mod.findNowIdx(fcAvg.hourly.time, fcAvg.utcOffsetSec)]);
console.log(`Reference now (${ans.hour} local): Smart ${expectT} °C, AVG ${avgT} °C`);

// ============ 3. Registry keep-alive ============
const reg1 = JSON.parse(env.store.get('acc:registry'));
const budyEntry = reg1.locations.find(l => l.lat === 49.9 && l.lon === 36);
assert(env.puts.filter(k => k === 'acc:registry').length === 1, 'registry: stale cell refreshed once');
assert(budyEntry && Date.now() - budyEntry.lastReq < 60000, 'registry: lastReq updated');
assert(reg1.locations.length === 2 && reg1.locations.some(l => l.lat === 50 && l.lon === 36.2),
  'registry: format and other cells untouched');
// another point of the same cell (different cache key) while lastReq is fresh: no write
const ctx2 = makeCtx();
const putsBefore = env.puts.length;
const ans2 = await new mod.WeatherNow(ctx2, env).now(49.92, 36.03);
await ctx2.settle();
assert(ans2.ok === true && ans2.cell === BUDY.cell, 'same cell, other point: ok');
assert(env.puts.length === putsBefore, 'registry: no write when lastReq is fresh');
// a cell missing from the registry gets registered
const env3 = makeEnv({ 'acc:registry': { locations: [] } });
const ctx3 = makeCtx();
const ans3 = await new mod.WeatherNow(ctx3, env3).now(50.45, 30.52);
await ctx3.settle();
const reg3 = JSON.parse(env3.store.get('acc:registry'));
assert(ans3.ok === true && ans3.source === 'smart' && ans3.samples === 0,
  'empty cell: ok, source smart (uniform weights), samples 0', `${ans3.source}/${ans3.samples}`);
assert(reg3.locations.length === 1 && reg3.locations[0].lat === 50.5 && reg3.locations[0].lon === 30.5,
  'registry: missing cell added', JSON.stringify(reg3.locations));

// ============ 4. Answer cache ============
const callsBefore = fetchCalls;
const again = await new mod.WeatherNow(makeCtx(), env).now(BUDY.lat, BUDY.lon);
assert(again.at === ans.at && fetchCalls === callsBefore, 'cache: repeated call served from memory, no upstream request');

// ============ 5. Invalid coordinates ============
const bad = [[NaN, 36], [49, Infinity], ['49.9', 36], [null, 36], [undefined, undefined], [91, 0], [0, -181], [-90.1, 0]];
let allBad = true;
for (const [la, lo] of bad) {
  let r;
  try { r = await new mod.WeatherNow(makeCtx(), env).now(la, lo); } catch (e) { r = { threw: e.message }; }
  if (!(r && r.ok === false && r.error === 'invalid_coords')) { allBad = false; console.log('  bad case', la, lo, JSON.stringify(r)); }
}
assert(allBad, 'invalid coordinates -> { ok:false, error:"invalid_coords" }, no exception');
const edge = await new mod.WeatherNow(makeCtx(), env).now(-90, 180);
assert(edge.error !== 'invalid_coords', 'edge coordinates -90/180 are accepted');

// ============ 6. Rejecting fetch: ok:false, no exception, failure cached ============
let rejectCalls = 0;
globalThis.fetch = async () => { rejectCalls++; throw new Error('network down'); };
let up;
try { up = await new mod.WeatherNow(makeCtx(), makeEnv({})).now(10, 10); } catch (e) { up = { threw: e.message }; }
assert(up && up.ok === false && up.error === 'upstream', 'rejecting fetch -> { ok:false, error:"upstream" }', JSON.stringify(up));
const rejBefore = rejectCalls;
const up2 = await new mod.WeatherNow(makeCtx(), makeEnv({})).now(10, 10);
assert(up2.ok === false && rejectCalls === rejBefore, 'failure cached: no new upstream request within 5 min');

// ============ 7. KV failure: falls back to AVG, still answers ============
// A cell not used above: getSmartConfig caches per cell for 25 minutes.
globalThis.fetch = memoFetch;
const kvDown = makeEnv({}, { throwOnGet: true });
const avgAns = await new mod.WeatherNow(makeCtx(), kvDown).now(48.46, 35.04);
assert(avgAns.ok === true && avgAns.source === 'avg' && avgAns.samples === null,
  'KV read fails: source avg, samples null, still ok', `${avgAns.source}/${avgAns.samples}`);

// ============ 8. Hanging upstream: timeout -> upstream, no exception ============
globalThis.fetch = () => new Promise(() => {});
const t0 = Date.now();
let hang;
try { hang = await new mod.WeatherNow(makeCtx(), makeEnv({})).now(20, 20); } catch (e) { hang = { threw: e.message }; }
assert(hang && hang.ok === false && hang.error === 'upstream' && Date.now() - t0 < 15000,
  'hanging upstream -> upstream after the 10 s budget', `${Date.now() - t0} ms`);
globalThis.fetch = realFetch;

console.log(failed ? `\n${failed} FAIL` : '\nALL PASS');
process.exit(failed ? 1 : 0);
