export type EbirdEndpoint = 'hotspots' | 'sightings' | 'notable-sightings';

/** An eBird request failed, timed out, or answered with an error status. */
export class EbirdRequestError extends Error {
	constructor(
		readonly endpoint: EbirdEndpoint,
		readonly status: number | null,
		options?: ErrorOptions,
	) {
		super(`ebird ${endpoint}: request failed${status === null ? '' : ` with status ${status}`}`, options);
		this.name = 'EbirdRequestError';
	}
}

/** eBird answered, but not with a JSON array. */
export class EbirdFormatError extends Error {
	constructor(
		readonly endpoint: EbirdEndpoint,
		options?: ErrorOptions,
	) {
		super(`ebird ${endpoint}: response is not a JSON array`, options);
		this.name = 'EbirdFormatError';
	}
}

export type EbirdError = EbirdRequestError | EbirdFormatError;

export function isEbirdError(err: unknown): err is EbirdError {
	return err instanceof EbirdRequestError || err instanceof EbirdFormatError;
}

/** Names the failure by type, endpoint, and status only, so no request detail reaches the logs. */
export function describeEbirdError(err: EbirdError): string {
	const status = err instanceof EbirdRequestError && err.status !== null ? `, status ${err.status}` : '';
	return `${err.name}, endpoint ${err.endpoint}${status}`;
}

/** The count circle and how far back to look for sightings. */
export interface CircleArea {
	readonly latitude: number;
	readonly longitude: number;
	readonly radiusMiles: number;
	readonly backDays: number;
}

export interface CircleEbirdCopy {
	readonly fetchedAt: string;
	readonly hotspots: readonly unknown[];
	readonly sightings: readonly unknown[];
	readonly notableSightings: readonly unknown[];
}

const EBIRD_API_ORIGIN = 'https://api.ebird.org';
const TIMEOUT_MS = 10_000;
const KM_PER_MILE = 1.609344;

/**
 * Reads a count circle's hotspots, recent sightings, and recent notable sightings from eBird.
 * @throws EbirdRequestError or EbirdFormatError when any of the three cannot be read
 */
export async function fetchCircleEbirdCopy(apiKey: string, area: CircleArea): Promise<CircleEbirdCopy> {
	const near = new URLSearchParams({
		lat: String(area.latitude),
		lng: String(area.longitude),
		dist: (area.radiusMiles * KM_PER_MILE).toFixed(2),
	});
	const recent = new URLSearchParams([...near, ['back', String(area.backDays)]]);
	const notable = new URLSearchParams([...recent, ['detail', 'simple'], ['includeProvisional', 'true']]);
	const [hotspots, sightings, notableSightings] = await Promise.all([
		fetchEbirdArray('hotspots', '/v2/ref/hotspot/geo', near, apiKey),
		fetchEbirdArray('sightings', '/v2/data/obs/geo/recent', recent, apiKey),
		fetchEbirdArray('notable-sightings', '/v2/data/obs/geo/recent/notable', notable, apiKey),
	]);
	return { fetchedAt: new Date().toISOString(), hotspots, sightings, notableSightings };
}

async function fetchEbirdArray(endpoint: EbirdEndpoint, path: string, query: URLSearchParams, apiKey: string): Promise<unknown[]> {
	const url = new URL(path, EBIRD_API_ORIGIN);
	url.search = new URLSearchParams([...query, ['fmt', 'json']]).toString();
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { 'X-eBirdApiToken': apiKey },
			cache: 'no-store',
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (err) {
		throw new EbirdRequestError(endpoint, null, { cause: err });
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new EbirdRequestError(endpoint, response.status);
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch (err) {
		// The timeout signal also aborts a slow body read.
		if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
			throw new EbirdRequestError(endpoint, null, { cause: err });
		}
		throw new EbirdFormatError(endpoint, { cause: err });
	}
	if (!Array.isArray(body)) throw new EbirdFormatError(endpoint);
	return body;
}
