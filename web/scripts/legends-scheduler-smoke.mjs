import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../server/index.js', import.meta.url), 'utf8');
const routeStart = source.indexOf("url.pathname==='/api/internal/legends/scheduler'");
assert.notEqual(routeStart, -1, 'authenticated scheduler route exists');
const route = source.slice(Math.max(0, routeStart - 1200), routeStart + 3600);
assert.match(route, /req\.method==='POST'/, 'scheduler is POST-only');
assert.match(route, /FANTAHUB_LEGENDS_SCHEDULER_TOKEN/, 'scheduler requires a dedicated secret');
assert.match(route, /timingSafeEqual/, 'bearer token comparison is constant-time');
assert.ok(route.includes("replace(/^Bearer\\s+/i,''))"), 'Authorization header accepts the standard Bearer scheme');
assert.match(route, /pg_try_advisory_lock/, 'overlapping scheduler runs are serialized');
assert.match(route, /api\/legends\/world/, 'scheduler reuses the normal Legends match endpoint');
assert.match(route, /action:'match'/, 'scheduler invokes the existing match action');
assert.match(route, /DELETE FROM fantahub\.sessions WHERE token_hash=\$1/, 'temporary sessions are cleaned up');
assert.match(route, /finally\s*\{\s*if\(locked\).*pg_advisory_unlock/s, 'scheduler lock is released');
assert.match(route, /send\(res,failed\?500:200/, 'scheduler reports partial failures to GitHub Actions');
console.log('Legends scheduler contract smoke passed.');
