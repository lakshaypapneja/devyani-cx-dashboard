# Devyani International Store Review Audit - India

Public Google Maps review audit of Devyani International's India QSR brand footprint (**KFC**, **Pizza Hut**, **Costa Coffee**, and **Vaango**), outlet by outlet, as of **2026-12-22**.

## Architecture

- Plain `index.html` + `data/stores.json`
- Zero build step, zero backend, zero API keys in the page
- Deployable directly to GitHub Pages as-is

## Data & Methodology

- **Store discovery:** Google Places API (New) text searches across Indian metros, Tier-2/3 cities, states, airports, food courts, and highways for `"KFC India"`, `"Pizza Hut India"`, `"Costa Coffee India"`, and `"Vaango"`. Deduplicated on `place_id`; permanently closed listings dropped.
- **Review capture:** Apify `compass/google-maps-reviews-scraper` (newest-first Google reviews with text, stars, date, and owner reply status).
- **Strict 30+ threshold:** Only outlets with 30+ captured written reviews enter any average, chart, or rank. Outlets with fewer than 30 written reviews are isolated in the low-data table.
- **Public-data notice:** Every number comes from publicly visible Google Maps listings and reviews. This is not a survey, and nothing on the page describes company practice.

## Local Preview

```bash
python3 -m http.server 8080
# Open http://localhost:8080
```

## Reproducing the Data Pipeline

Requires `GOOGLE_PLACES_API_KEY` and an Apify token in `.env` (never committed):

```bash
node scripts/1-discover-stores.mjs
node scripts/1b-discover-costa-vaango.mjs
node scripts/2-scrape-reviews.mjs
node scripts/3-build-stores-json.mjs
```
