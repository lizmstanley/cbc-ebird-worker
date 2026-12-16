import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const APP_ORIGIN = 'https://example.org';
const OTHER_ORIGIN = 'https://elsewhere.example.com';
const EBIRD_KEY = env.EBIRD_API_KEY;
const COUNT_DAY_NOON = new Date('2026-12-19T19:00:00Z');
const AREA = '40.1234,-105.5678,7.5,7';
const COPY_KEY = `ebird:2026-12-19:${AREA}`;
const DAY_BEFORE_KEY = `ebird:2026-12-18:${AREA}`;

// The handler's type expects an incoming request's cf properties; a test request has none.
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const ebirdApi = (url: URL): Response => {
	if (url.pathname === '/v2/ref/hotspot/geo') return Response.json([{ locId: 'L1', locName: 'Lake' }]);
	if (url.pathname === '/v2/data/obs/geo/recent') return Response.json([{ speciesCode: 'baleag' }]);
	if (url.pathname === '/v2/data/obs/geo/recent/notable') return Response.json([{ speciesCode: 'snoowl1' }]);
	return new Response('not found', { status: 404 });
};

function stubEbird(api: (url: URL) => Response) {
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input);
		if (url.origin !== 'https://api.ebird.org') throw new Error(`unexpected request to ${url.origin}`);
		if (new Headers(init?.headers).get('X-eBirdApiToken') !== EBIRD_KEY) return new Response('no key', { status: 403 });
		return api(url);
	});
}

// Every console line the worker writes during a test, joined, so a key in any argument is caught.
function spyOnLogs(): () => string {
	const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')];
	return () =>
		spies
			.flatMap((spy) => spy.mock.calls.flat().map((arg) => (arg instanceof Error ? `${arg.message} ${String(arg.cause)}` : String(arg))))
			.join('\n');
}

async function call(path: string, init: RequestInit<IncomingRequestCfProperties> = {}, overrides: Partial<Env> = {}): Promise<Response> {
	return worker.fetch(new IncomingRequest(`https://worker.test${path}`, init), { ...env, ...overrides });
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(COUNT_DAY_NOON);
	const { keys } = await env.EBIRD_CACHE.list();
	await Promise.all(keys.map(({ name }) => env.EBIRD_CACHE.delete(name)));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('GET /ebird', () => {
	it('fetches one copy from eBird and serves it for the rest of the local day', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		const first = await call('/ebird');
		expect(first.status).toBe(200);
		expect(first.headers.get('Content-Type')).toBe('application/json');
		const copy = await first.json();
		expect(copy).toEqual({
			fetchedAt: '2026-12-19T19:00:00.000Z',
			hotspots: [{ locId: 'L1', locName: 'Lake' }],
			sightings: [{ speciesCode: 'baleag' }],
			notableSightings: [{ speciesCode: 'snoowl1' }],
		});
		const urls = fetchSpy.mock.calls.map(([input]) => String(input)).sort();
		expect(urls).toEqual([
			'https://api.ebird.org/v2/data/obs/geo/recent/notable?lat=40.1234&lng=-105.5678&dist=12.07&back=7&detail=simple&includeProvisional=true&fmt=json',
			'https://api.ebird.org/v2/data/obs/geo/recent?lat=40.1234&lng=-105.5678&dist=12.07&back=7&fmt=json',
			'https://api.ebird.org/v2/ref/hotspot/geo?lat=40.1234&lng=-105.5678&dist=12.07&fmt=json',
		]);

		fetchSpy.mockClear();
		vi.setSystemTime(new Date('2026-12-20T06:59:00Z'));
		const later = await call('/ebird');
		expect(await later.json()).toEqual(copy);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('asks eBird with the radius and lookback the deployer set', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		expect((await call('/ebird', {}, { CIRCLE_RADIUS_MILES: '15', BACK_DAYS: '30' })).status).toBe(200);
		const notable = fetchSpy.mock.calls.map(([input]) => String(input)).find((url) => url.includes('/notable'));
		expect(notable).toContain('dist=24.14&back=30&');
	});

	it('uses the default radius and lookback when they are unset', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		const unset = { CIRCLE_RADIUS_MILES: undefined, BACK_DAYS: ' ' } as unknown as Partial<Env>;
		expect((await call('/ebird', {}, unset)).status).toBe(200);
		const notable = fetchSpy.mock.calls.map(([input]) => String(input)).find((url) => url.includes('/notable'));
		expect(notable).toContain('dist=12.07&back=7&');
	});

	it('fetches a new copy as soon as the circle settings change', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		expect((await call('/ebird')).status).toBe(200);
		expect((await call('/ebird', {}, { CIRCLE_LATITUDE: '41' })).status).toBe(200);
		expect(fetchSpy).toHaveBeenCalledTimes(6);
		expect(String(fetchSpy.mock.calls[3]?.[0])).toContain('lat=41&');
	});

	it('keeps the key out of the response, the stored copy, and the logs', async () => {
		stubEbird(ebirdApi);
		const body = await (await call('/ebird')).text();
		expect(body).not.toContain(EBIRD_KEY);
		expect(await env.EBIRD_CACHE.get(COPY_KEY)).toBe(body);
		vi.restoreAllMocks();
		const logged = spyOnLogs();
		stubEbird(() => new Response('down', { status: 500 }));
		await env.EBIRD_CACHE.delete(COPY_KEY);
		expect((await call('/ebird')).status).toBe(502);
		expect(logged()).toMatch(/ebird copy failed: EbirdRequestError, endpoint \S+, status 500/);
		expect(logged()).not.toContain(EBIRD_KEY);
	});

	it('serves a copy stored for today without asking eBird', async () => {
		await env.EBIRD_CACHE.put(COPY_KEY, '{"fetchedAt":"stored"}');
		const fetchSpy = stubEbird(ebirdApi);
		expect(await (await call('/ebird')).json()).toEqual({ fetchedAt: 'stored' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('starts a new day at midnight in TIME_ZONE, not UTC', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		vi.setSystemTime(new Date('2026-12-19T06:59:00Z'));
		expect((await call('/ebird')).status).toBe(200);
		expect(await env.EBIRD_CACHE.get(DAY_BEFORE_KEY)).not.toBeNull();
		expect(await env.EBIRD_CACHE.get(COPY_KEY)).toBeNull();
		vi.setSystemTime(new Date('2026-12-19T07:00:00Z'));
		expect((await call('/ebird')).status).toBe(200);
		expect(await env.EBIRD_CACHE.get(COPY_KEY)).not.toBeNull();
		expect(fetchSpy).toHaveBeenCalledTimes(6);
	});

	it.each([
		[
			'an error status',
			(url: URL) => (url.pathname.endsWith('/notable') ? new Response('down', { status: 503 }) : ebirdApi(url)),
			/^ebird copy failed: EbirdRequestError, endpoint notable-sightings, status 503$/,
		],
		[
			'a body that is not JSON',
			(url: URL) => (url.pathname.endsWith('/notable') ? new Response('[') : ebirdApi(url)),
			/^ebird copy failed: EbirdFormatError, endpoint notable-sightings$/,
		],
		[
			'JSON that is not an array',
			(url: URL) => (url.pathname === '/v2/ref/hotspot/geo' ? Response.json({}) : ebirdApi(url)),
			/^ebird copy failed: EbirdFormatError, endpoint hotspots$/,
		],
		[
			'a network failure',
			() => {
				throw new TypeError('network down');
			},
			/^ebird copy failed: EbirdRequestError, endpoint [a-z-]+$/,
		],
	])('answers 502 and stores nothing when eBird gives %s, so a later request tries again', async (_, api, logLine) => {
		stubEbird(api);
		const logged = spyOnLogs();
		const failed = await call('/ebird');
		expect(failed.status).toBe(502);
		expect(logged()).toMatch(logLine);
		expect(failed.headers.get('Cache-Control')).toBe('no-store');
		expect((await env.EBIRD_CACHE.list()).keys).toEqual([]);
		vi.restoreAllMocks();
		const fetchSpy = stubEbird(ebirdApi);
		expect((await call('/ebird')).status).toBe(200);
		expect(fetchSpy).toHaveBeenCalledTimes(3);
	});

	it('serves the fetched copy when KV refuses to store it', async () => {
		stubEbird(ebirdApi);
		const logged = spyOnLogs();
		vi.spyOn(env.EBIRD_CACHE, 'put').mockRejectedValue(new Error('KV PUT failed: 429 Too Many Requests'));
		const response = await call('/ebird');
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ sightings: [{ speciesCode: 'baleag' }] });
		expect(logged()).toContain('ebird copy not stored: Error');
		expect(logged()).not.toContain(EBIRD_KEY);
	});

	it('answers 503 without asking eBird when KV cannot be read', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		const logged = spyOnLogs();
		vi.spyOn(env.EBIRD_CACHE, 'get').mockRejectedValue(new Error('KV GET failed: 429 Too Many Requests'));
		const response = await call('/ebird', { headers: { Origin: APP_ORIGIN } });
		expect(response.status).toBe(503);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe(APP_ORIGIN);
		expect(response.headers.get('Vary')).toBe('Origin');
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(logged()).toBe('ebird copy not read: Error');
	});

	it('logs a body read that times out as a request failure', async () => {
		const logged = spyOnLogs();
		const timedOut = () =>
			new Response(
				new ReadableStream({
					pull(controller) {
						controller.error(new DOMException('timed out', 'TimeoutError'));
					},
				}),
			);
		stubEbird((url) => (url.pathname.endsWith('/notable') ? timedOut() : ebirdApi(url)));
		expect((await call('/ebird')).status).toBe(502);
		expect(logged()).toBe('ebird copy failed: EbirdRequestError, endpoint notable-sightings');
	});
});

describe('config', () => {
	it.each([
		['EBIRD_API_KEY', ''],
		['CIRCLE_LATITUDE', undefined],
		['CIRCLE_LATITUDE', '90.5'],
		['CIRCLE_LONGITUDE', 'west'],
		['CIRCLE_LONGITUDE', '-180.1'],
		['CIRCLE_RADIUS_MILES', '0'],
		['CIRCLE_RADIUS_MILES', '31.5'],
		['BACK_DAYS', '0'],
		['BACK_DAYS', '31'],
		['BACK_DAYS', '2.5'],
		['TIME_ZONE', ''],
		['TIME_ZONE', 'Mars/Olympus_Mons'],
		['ALLOWED_ORIGINS', ''],
		['ALLOWED_ORIGINS', 'https://example.org/'],
		['ALLOWED_ORIGINS', 'https://example.org,'],
		['ALLOWED_ORIGINS', 'example.org'],
	])('answers 500 and names %s when it is %j, without asking eBird', async (name, value) => {
		const fetchSpy = stubEbird(ebirdApi);
		const logged = spyOnLogs();
		const response = await call('/ebird', { headers: { Origin: APP_ORIGIN } }, { [name]: value } as unknown as Partial<Env>);
		expect(response.status).toBe(500);
		expect(response.headers.get('Vary')).toBe('Origin');
		expect(logged()).toBe(`config invalid: ${name}`);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('names every bad setting and logs no value', async () => {
		const logged = spyOnLogs();
		const response = await call('/ebird', {}, { CIRCLE_LATITUDE: '91', TIME_ZONE: 'Nowhere/Here', BACK_DAYS: '99' });
		expect(response.status).toBe(500);
		expect(logged()).toBe('config invalid: CIRCLE_LATITUDE, BACK_DAYS, TIME_ZONE');
	});

	it('logs the name, not the value, of an API key that only whitespace fills', async () => {
		const logged = spyOnLogs();
		expect((await call('/ebird', {}, { EBIRD_API_KEY: '   ' })).status).toBe(500);
		expect(logged()).toBe('config invalid: EBIRD_API_KEY');
	});

	it('reads vars written as JSON numbers', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		const numbers = { CIRCLE_LATITUDE: 40.5, CIRCLE_RADIUS_MILES: 15, BACK_DAYS: 30 } as unknown as Partial<Env>;
		expect((await call('/ebird', {}, numbers)).status).toBe(200);
		const notable = fetchSpy.mock.calls.map(([input]) => String(input)).find((url) => url.includes('/notable'));
		expect(notable).toContain('lat=40.5&lng=-105.5678&dist=24.14&back=30&');
	});

	it('accepts the edge values of each range', async () => {
		stubEbird(ebirdApi);
		const edges = { CIRCLE_LATITUDE: '-90', CIRCLE_LONGITUDE: '180', CIRCLE_RADIUS_MILES: '31', BACK_DAYS: '1' };
		expect((await call('/ebird', {}, edges)).status).toBe(200);
	});
});

describe('routing and CORS', () => {
	it('answers 404 for any other path without reading config', async () => {
		const logged = spyOnLogs();
		for (const path of ['/', '/ebird/', '/ebird/extra', '/EBIRD']) {
			expect((await call(path, {}, { EBIRD_API_KEY: '' })).status).toBe(404);
		}
		expect(logged()).toBe('');
	});

	it('answers 405 to a write method', async () => {
		const fetchSpy = stubEbird(ebirdApi);
		const response = await call('/ebird', { method: 'POST', headers: { Origin: APP_ORIGIN } });
		expect(response.status).toBe(405);
		expect(response.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe(APP_ORIGIN);
		expect(response.headers.get('Vary')).toBe('Origin');
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it.each([APP_ORIGIN, 'https://maps.example.net'])('allows the listed origin %s', async (origin) => {
		stubEbird(ebirdApi);
		const response = await call('/ebird', { headers: { Origin: origin } });
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
		expect(response.headers.get('Vary')).toBe('Origin');
		expect(response.headers.get('Cache-Control')).toBe('no-store');
	});

	it('sends no CORS permission to any other origin or to a request with none', async () => {
		stubEbird(ebirdApi);
		const others = [OTHER_ORIGIN, 'https://example.org.evil.com', 'http://example.org', 'https://example.org:8443'];
		for (const init of [...others.map((origin) => ({ headers: { Origin: origin } })), {}]) {
			const response = await call('/ebird', init);
			expect(response.status).toBe(200);
			expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
			expect(response.headers.get('Vary')).toBe('Origin');
		}
	});

	it('answers a preflight from a listed origin with the allowed methods', async () => {
		const response = await call('/ebird', { method: 'OPTIONS', headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'GET' } });
		expect(response.status).toBe(204);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe(APP_ORIGIN);
		expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, HEAD, OPTIONS');
		expect(response.headers.get('Access-Control-Max-Age')).toBe('86400');
		expect(response.headers.get('Vary')).toBe('Origin');
	});

	it('gives a preflight from another origin no CORS permission', async () => {
		const response = await call('/ebird', { method: 'OPTIONS', headers: { Origin: OTHER_ORIGIN, 'Access-Control-Request-Method': 'GET' } });
		expect(response.status).toBe(204);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
		expect(response.headers.get('Access-Control-Allow-Methods')).toBeNull();
		expect(response.headers.get('Vary')).toBe('Origin');
	});
});
