import { readConfig, type WorkerConfig } from './config';
import { describeEbirdError, fetchCircleEbirdCopy, isEbirdError, type CircleArea } from './ebird';

const EBIRD_ROUTE = '/ebird';
// Only cleans the entry up: the date in its key already keeps it from being served on another day.
// Longer than a 25-hour daylight-saving day, so a copy outlives its local date.
const EBIRD_COPY_TTL_SECONDS = 48 * 60 * 60;
const READ_METHODS = new Set(['GET', 'HEAD']);
// Every route response varies by Origin, so a shared cache never serves one origin's CORS headers to another.
const ROUTE_HEADERS = { 'Cache-Control': 'no-store', Vary: 'Origin' };

export default {
	async fetch(request, env): Promise<Response> {
		if (new URL(request.url).pathname !== EBIRD_ROUTE) return new Response(null, { status: 404 });
		const result = readConfig(env);
		if (result.status === 'invalid') {
			console.error(`config invalid: ${result.badSettings.join(', ')}`);
			return new Response(null, { status: 500, headers: ROUTE_HEADERS });
		}
		const headers = { ...ROUTE_HEADERS, ...corsHeadersFor(request, result.config.allowedOrigins) };
		if (request.method === 'OPTIONS') return withHeaders(preflight(headers), headers);
		if (!READ_METHODS.has(request.method)) {
			return withHeaders(new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS' } }), headers);
		}
		return withHeaders(await serveEbirdCopy(result.config, env.EBIRD_CACHE), headers);
	},
} satisfies ExportedHandler<Env>;

async function serveEbirdCopy(config: WorkerConfig, store: KVNamespace): Promise<Response> {
	const copyKey = copyKeyFor(config.area, isoDateIn(config.timeZone, new Date()));
	let stored: ReadableStream | null;
	try {
		stored = await store.get(copyKey, 'stream');
	} catch (err) {
		// Asking eBird instead would call it on every request while KV is down or over its read limit.
		console.error(`ebird copy not read: ${err instanceof Error ? err.name : 'unknown error'}`);
		return new Response(null, { status: 503 });
	}
	if (stored) return jsonResponse(stored);
	try {
		const json = JSON.stringify(await fetchCircleEbirdCopy(config.apiKey, config.area));
		await storeEbirdCopy(store, copyKey, json);
		return jsonResponse(json);
	} catch (err) {
		if (!isEbirdError(err)) throw err;
		console.error(`ebird copy failed: ${describeEbirdError(err)}`);
		return new Response(null, { status: 502 });
	}
}

// The circle settings are part of the key, so a deployer who corrects them sees the new circle at once, not at midnight.
function copyKeyFor(area: CircleArea, date: string): string {
	return `ebird:${date}:${area.latitude},${area.longitude},${area.radiusMiles},${area.backDays}`;
}

function isoDateIn(timeZone: string, instant: Date): string {
	const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
	const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((candidate) => candidate.type === type)?.value ?? '';
	return `${part('year')}-${part('month')}-${part('day')}`;
}

// Two first requests that miss at once both fetch, and KV rejects a second write to one key within a second.
// The copy in hand is still today's, so a failed write is logged and the copy served.
async function storeEbirdCopy(store: KVNamespace, key: string, json: string): Promise<void> {
	try {
		await store.put(key, json, { expirationTtl: EBIRD_COPY_TTL_SECONDS });
	} catch (err) {
		console.error(`ebird copy not stored: ${err instanceof Error ? err.name : 'unknown error'}`);
	}
}

function jsonResponse(body: BodyInit): Response {
	return new Response(body, { headers: { 'Content-Type': 'application/json' } });
}

function corsHeadersFor(request: Request, allowedOrigins: readonly string[]): Record<string, string> {
	const origin = request.headers.get('Origin');
	if (origin === null || !allowedOrigins.includes(origin)) return {};
	return { 'Access-Control-Allow-Origin': origin };
}

function preflight(headers: Record<string, string>): Response {
	if (!('Access-Control-Allow-Origin' in headers)) return new Response(null, { status: 204 });
	return new Response(null, {
		status: 204,
		headers: { 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Max-Age': '86400' },
	});
}

function withHeaders(response: Response, headers: Record<string, string>): Response {
	for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
	return response;
}
