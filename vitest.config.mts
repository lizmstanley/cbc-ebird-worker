import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: './wrangler.jsonc' },
			miniflare: {
				bindings: {
					EBIRD_API_KEY: 'test-ebird-key',
					CIRCLE_LATITUDE: '40.1234',
					CIRCLE_LONGITUDE: '-105.5678',
					CIRCLE_RADIUS_MILES: '7.5',
					BACK_DAYS: '7',
					TIME_ZONE: 'America/Denver',
					ALLOWED_ORIGINS: 'https://example.org, https://maps.example.net',
				},
			},
		}),
	],
});
