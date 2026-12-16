# cbc-ebird-worker

A Cloudflare Worker that serves eBird hotspots, recent sightings, and recent notable sightings for one Christmas Bird Count circle, so a count's website map can show them without putting an eBird API key in the browser. Each count deploys its own copy with its own key.

The Worker asks eBird once per day, in the circle's time zone, and serves that copy for the rest of the day.

You must follow the [eBird API Terms of Use](https://www.birds.cornell.edu/home/ebird-api-terms-of-use/) when you deploy and use this Worker.

## Deploy

You need [Node.js](https://nodejs.org/) 24 and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

1. Get an eBird API key at [ebird.org/api/keygen](https://ebird.org/api/keygen). You must be signed in to eBird.
2. Clone this repo and install its tools:

   ```sh
   npm ci
   ```

3. Sign in to Cloudflare:

   ```sh
   npx wrangler login
   ```

4. Create the KV namespace that holds the daily copy:

   ```sh
   npx wrangler kv namespace create EBIRD_CACHE
   ```

   Paste the `id` it prints into `wrangler.jsonc`, in place of `<your-kv-namespace-id>`.

5. Set the vars in `wrangler.jsonc`:

   | Var                   | What to set                                                                                                                                                          | Default |
   | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
   | `CIRCLE_LATITUDE`     | Latitude of the circle center, in decimal degrees                                                                                                                    | none    |
   | `CIRCLE_LONGITUDE`    | Longitude of the circle center, in decimal degrees (negative west of Greenwich)                                                                                      | none    |
   | `CIRCLE_RADIUS_MILES` | Search radius in miles, more than 0 and at most 31 (eBird's 50 km limit). A CBC circle is 15 miles across.                                                           | `7.5`   |
   | `BACK_DAYS`           | Days of sightings to include, a whole number from 1 to 30                                                                                                            | `7`     |
   | `TIME_ZONE`           | The circle's [IANA time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), such as `America/New_York`. A new copy is fetched after midnight here.  | none    |
   | `ALLOWED_ORIGINS`     | Comma-separated origins of the sites that call the Worker, such as `https://www.example.org,http://localhost:4321`. Scheme and host only, no path or trailing slash. | none    |

6. Store the eBird key as a secret. Wrangler asks for the value:

   ```sh
   npx wrangler secret put EBIRD_API_KEY
   ```

7. Deploy:

   ```sh
   npm run deploy
   ```

   Wrangler prints the Worker's URL. Your site fetches `<that URL>/ebird`.

To run it on your own machine, copy `.dev.vars.example` to `.dev.vars`, fill in your key, and run `npm run dev`.

## Route

### `GET /ebird`

Answers `200` with JSON:

```json
{
	"fetchedAt": "2026-12-19T13:05:22.481Z",
	"hotspots": [],
	"sightings": [],
	"notableSightings": []
}
```

| Field              | Content                                                                                                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetchedAt`        | When the Worker asked eBird, as an ISO 8601 UTC time                                                                                                                                |
| `hotspots`         | eBird's [nearby hotspots](https://documenter.getpostman.com/view/664302/S1ENwy59#674e81c1-6a0c-4836-8a7e-6ea1fe8e6677) for the circle, as eBird returns them                        |
| `sightings`        | eBird's [recent nearby observations](https://documenter.getpostman.com/view/664302/S1ENwy59#62b5ffb3-006e-4e8a-8e50-21d90d036edc) for `BACK_DAYS`                                   |
| `notableSightings` | eBird's [recent nearby notable observations](https://documenter.getpostman.com/view/664302/S1ENwy59#caa348bb-71f6-471c-b203-9e1643377cbc) for `BACK_DAYS`, with provisional records |

Other answers:

| Status | Meaning                                                                        |
| ------ | ------------------------------------------------------------------------------ |
| `404`  | Any path other than `/ebird`                                                   |
| `405`  | A method other than `GET`, `HEAD`, or `OPTIONS`                                |
| `500`  | A setting is missing or bad. The Worker log names it.                          |
| `502`  | eBird failed or timed out. Nothing is stored, so the next request tries again. |
| `503`  | Workers KV could not be read. eBird is not asked.                              |

Browsers on an origin in `ALLOWED_ORIGINS` can read the answer. Other origins get no CORS permission.

## Show hotspots on a map

A [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) example that adds the hotspots as a point layer:

```js
const map = new maplibregl.Map({
	container: 'map',
	style: 'https://demotiles.maplibre.org/style.json',
	center: [-105.57, 40.12],
	zoom: 10,
});

map.on('load', async () => {
	const response = await fetch('https://<your-worker-url>/ebird');
	if (!response.ok) return;
	const { hotspots } = await response.json();
	map.addSource('hotspots', {
		type: 'geojson',
		data: {
			type: 'FeatureCollection',
			features: hotspots.map((hotspot) => ({
				type: 'Feature',
				geometry: { type: 'Point', coordinates: [hotspot.lng, hotspot.lat] },
				properties: { name: hotspot.locName },
			})),
		},
	});
	map.addLayer({
		id: 'hotspots',
		type: 'circle',
		source: 'hotspots',
		paint: { 'circle-radius': 5, 'circle-color': '#2a7f62' },
	});
});
```

## License

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).
