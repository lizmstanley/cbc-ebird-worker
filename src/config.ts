import type { CircleArea } from './ebird';

export type SettingName =
	'EBIRD_API_KEY' | 'CIRCLE_LATITUDE' | 'CIRCLE_LONGITUDE' | 'CIRCLE_RADIUS_MILES' | 'BACK_DAYS' | 'TIME_ZONE' | 'ALLOWED_ORIGINS';

export interface WorkerConfig {
	readonly apiKey: string;
	readonly area: CircleArea;
	readonly timeZone: string;
	readonly allowedOrigins: readonly string[];
}

export type ConfigResult =
	| { readonly status: 'valid'; readonly config: WorkerConfig }
	| { readonly status: 'invalid'; readonly badSettings: readonly SettingName[] };

const DEFAULT_RADIUS_MILES = 7.5;
const DEFAULT_BACK_DAYS = 7;
// eBird's recent-sightings endpoints accept a radius up to 50 km; 31 miles is 49.9 km.
const MAX_RADIUS_MILES = 31;
const MAX_BACK_DAYS = 30;

/**
 * Reads and checks the deployer's settings. A missing or bad setting is named, never echoed.
 * @param env the Worker's bindings; a var may arrive as undefined or a number despite its declared type
 */
export function readConfig(env: Env): ConfigResult {
	const apiKey = textOf(env.EBIRD_API_KEY);
	const latitude = numberIn(env.CIRCLE_LATITUDE, -90, 90);
	const longitude = numberIn(env.CIRCLE_LONGITUDE, -180, 180);
	const radiusMiles = radiusOf(env.CIRCLE_RADIUS_MILES);
	const backDays = backDaysOf(env.BACK_DAYS);
	const timeZone = timeZoneOf(env.TIME_ZONE);
	const allowedOrigins = originsOf(env.ALLOWED_ORIGINS);
	if (
		apiKey !== '' &&
		latitude !== null &&
		longitude !== null &&
		radiusMiles !== null &&
		backDays !== null &&
		timeZone !== null &&
		allowedOrigins !== null
	) {
		return { status: 'valid', config: { apiKey, area: { latitude, longitude, radiusMiles, backDays }, timeZone, allowedOrigins } };
	}
	const checks: readonly (readonly [SettingName, boolean])[] = [
		['EBIRD_API_KEY', apiKey !== ''],
		['CIRCLE_LATITUDE', latitude !== null],
		['CIRCLE_LONGITUDE', longitude !== null],
		['CIRCLE_RADIUS_MILES', radiusMiles !== null],
		['BACK_DAYS', backDays !== null],
		['TIME_ZONE', timeZone !== null],
		['ALLOWED_ORIGINS', allowedOrigins !== null],
	];
	return { status: 'invalid', badSettings: checks.filter(([, isValid]) => !isValid).map(([name]) => name) };
}

// wrangler.jsonc vars may be JSON numbers, which reach env as numbers.
function textOf(value: unknown): string {
	if (typeof value === 'number') return String(value);
	return typeof value === 'string' ? value.trim() : '';
}

function numberIn(value: unknown, min: number, max: number): number | null {
	const text = textOf(value);
	if (text === '') return null;
	const parsed = Number(text);
	return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function radiusOf(value: unknown): number | null {
	if (textOf(value) === '') return DEFAULT_RADIUS_MILES;
	const radius = numberIn(value, 0, MAX_RADIUS_MILES);
	return radius === null || radius === 0 ? null : radius;
}

function backDaysOf(value: unknown): number | null {
	if (textOf(value) === '') return DEFAULT_BACK_DAYS;
	const days = numberIn(value, 1, MAX_BACK_DAYS);
	return days !== null && Number.isInteger(days) ? days : null;
}

function timeZoneOf(value: unknown): string | null {
	const name = textOf(value);
	if (name === '') return null;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: name });
		return name;
	} catch (err) {
		if (err instanceof RangeError) return null;
		throw err;
	}
}

// An entry with a path or trailing slash never equals a browser's Origin header, so it would fail silently.
function originsOf(value: unknown): readonly string[] | null {
	const text = textOf(value);
	if (text === '') return null;
	const origins = text.split(',').map((entry) => entry.trim());
	return origins.every((entry) => URL.canParse(entry) && new URL(entry).origin === entry) ? origins : null;
}
