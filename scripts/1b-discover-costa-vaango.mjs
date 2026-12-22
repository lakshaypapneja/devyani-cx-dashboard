#!/usr/bin/env node
/**
 * 1b-discover-costa-vaango.mjs
 * Resumes store discovery for Costa Coffee and Vaango with 429 backoff
 * and merges into raw/stores-discovered.json.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'raw');
const STORES_PATH = path.join(RAW_DIR, 'stores-discovered.json');

const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;
const existing = JSON.parse(fs.readFileSync(STORES_PATH, 'utf8'));
const storesById = new Map(existing.stores.map((s) => [s.place_id, s]));

const LOCATIONS = [
  'Delhi India', 'South Delhi India', 'Gurugram India', 'Noida India', 'Faridabad Ghaziabad India',
  'Mumbai India', 'Navi Mumbai Thane India', 'Bengaluru India', 'Whitefield Koramangala Bengaluru India',
  'Hyderabad India', 'Pune India', 'Chennai India', 'Kolkata India',
  'Ahmedabad Surat Vadodara Gujarat India', 'Jaipur Udaipur Rajasthan India',
  'Lucknow Kanpur Agra Varanasi Uttar Pradesh India', 'Chandigarh Mohali Panchkula Ludhiana Amritsar Punjab India',
  'Dehradun Uttarakhand India', 'Indore Bhopal Madhya Pradesh India',
  'Nagpur Nashik Maharashtra India', 'Goa India', 'Kochi Thiruvananthapuram Kerala India',
  'Coimbatore Madurai Tamil Nadu India', 'Visakhapatnam Vijayawada Andhra Pradesh India',
  'Bhubaneswar Odisha India', 'Patna Bihar India', 'Ranchi Jamshedpur Jharkhand India',
  'Guwahati Assam India', 'Siliguri West Bengal India', 'Raipur Chhattisgarh India',
  'Airport India', 'International Airport India', 'Food Court Mall India', 'Highway Expressway India',
];

const BRANDS = [
  {
    brand: 'Costa Coffee',
    rootQuery: 'Costa Coffee India',
    prefix: 'Costa Coffee',
    matchName: (name) => /\bcosta\s*coffee\b/i.test(name) || /^costa\b/i.test(name),
    excludeName: (name) => /\b(resort|hotel|villa|cruise|travels|apartments|realty|office|warehouse)\b/i.test(name),
  },
  {
    brand: 'Vaango',
    rootQuery: 'Vaango India',
    prefix: 'Vaango',
    matchName: (name) => /\bvaango\b/i.test(name),
    excludeName: (name) => /\b(resort|hotel|travels|apartments|realty|office|warehouse|salon)\b/i.test(name),
  },
];

const FOOD_TYPES = new Set([
  'restaurant', 'fast_food_restaurant', 'pizza_restaurant', 'coffee_shop', 'cafe',
  'indian_restaurant', 'south_indian_restaurant', 'american_restaurant', 'chicken_restaurant',
  'food_court', 'meal_takeaway', 'meal_delivery', 'bakery', 'sandwich_shop', 'hamburger_restaurant',
  'breakfast_restaurant', 'brunch_restaurant', 'diner', 'food', 'vegetarian_restaurant',
  'family_restaurant', 'takeout_restaurant',
]);

const CITY_ALIASES = {
  'bangalore': 'Bengaluru', 'bengaluru': 'Bengaluru', 'gurgaon': 'Gurugram', 'gurugram': 'Gurugram',
  'new delhi': 'Delhi', 'delhi': 'Delhi', 'mumbai': 'Mumbai', 'bombay': 'Mumbai',
  'navi mumbai': 'Navi Mumbai', 'greater noida': 'Greater Noida', 'calcutta': 'Kolkata', 'kolkata': 'Kolkata',
  'madras': 'Chennai', 'chennai': 'Chennai', 'trivandrum': 'Thiruvananthapuram', 'thiruvananthapuram': 'Thiruvananthapuram',
  'cochin': 'Kochi', 'kochi': 'Kochi', 'ernakulam': 'Kochi', 'calicut': 'Kozhikode', 'kozhikode': 'Kozhikode',
  'mysore': 'Mysuru', 'mysuru': 'Mysuru', 'mangalore': 'Mangaluru', 'mangaluru': 'Mangaluru',
  'pondicherry': 'Puducherry', 'puducherry': 'Puducherry', 'vizag': 'Visakhapatnam', 'visakhapatnam': 'Visakhapatnam',
  'secunderabad': 'Hyderabad', 'hyderabad': 'Hyderabad', 'pimpri-chinchwad': 'Pune', 'pimpri chinchwad': 'Pune',
  'sahibzada ajit singh nagar': 'Mohali', 'mohali': 'Mohali', 'howrah': 'Kolkata', 'bidhannagar': 'Kolkata', 'new town': 'Kolkata',
};

function normalizeCity(rawCity, address) {
  const c = (rawCity || '').trim();
  if (c) return CITY_ALIASES[c.toLowerCase()] || c;
  const parts = (address || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const cand = parts[parts.length - 3].replace(/\d{6}/g, '').trim();
    return CITY_ALIASES[cand.toLowerCase()] || cand || 'Unknown';
  }
  return 'Unknown';
}

function extractCityState(place) {
  const comps = place.addressComponents || [];
  let country = '', state = '', locality = '', admin2 = '', sublocality = '';
  for (const c of comps) {
    const t = c.types || [];
    if (t.includes('country')) country = c.shortText || c.longText || '';
    if (t.includes('administrative_area_level_1')) state = c.longText || '';
    if (t.includes('locality')) locality = c.longText || '';
    if (t.includes('administrative_area_level_2') && !admin2) admin2 = c.longText || '';
    if (t.includes('sublocality_level_1') && !sublocality) sublocality = c.longText || '';
  }
  return { country, state: state || 'Unknown', city: normalizeCity(locality || admin2 || sublocality, place.formattedAddress) };
}

function classifyFormat(name, address, category) {
  const text = `${name || ''} ${address || ''} ${category || ''}`.toLowerCase();
  if (
    /\b(airport|terminal\s*[1-4]|t[1-4]\s*(?:departure|arrival|domestic|international|airport)|kempegowda\s*int|indira\s*gandhi\s*int|chhatrapati\s*shivaji.*int|rajiv\s*gandhi\s*int|netaji\s*subhas.*airport|airside|boarding\s*gate|departure\s*lounge|arrival\s*hall|domestic\s*terminal|international\s*terminal|sha\s*level)\b/i.test(text) &&
    !/\bairport\s*road\b/i.test(text.replace(/international\s*airport|terminal/gi, ''))
  ) return 'airport';
  if (/\b(food\s*court|foodcourt|food\s*plaza|food\s*lounge|food\s*hub|dining\s*hall|metro\s*food)\b/i.test(text)) return 'food court';
  if (/\b(nh[\s-]?\d+|national\s*highway|expressway|toll\s*plaza|wayside\s*amenit|highway\s*plaza|grand\s*trunk\s*road|dhaba|service\s*plaza|rest\s*stop|midway)\b/i.test(text)) return 'highway';
  if (/\b(mall|city\s*centre|city\s*center|inorbit|oberoi\s*mall|phoenix|select\s*citywalk|ambience\s*mall|dlf\s*(?:promenade|avenue|mall|cyber\s*hub|cyberhub)|pacific\s*mall|vegas\s*mall|elante|lulu|orion\s*mall|mantri\s*square|forum|nexus|express\s*avenue|vr\s*(?:chennai|bengaluru|punjab|nagpur|surat)|sarath\s*city|r\s*city|viviana|infiniti\s*mall|quest\s*mall|south\s*city\s*mall|acropolis\s*mall|pavillion\s*mall|great\s*india\s*place|logix|gaur\s*city|crown\s*interiorz|world\s*mark|worldmark|galleria|prozone|trillium|db\s*city|treasure\s*island|esplanade|hilite|brookefields|shopping\s*mall|shopping\s*centre)\b/i.test(text)) return 'mall';
  return 'high street';
}

const FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents',
  'places.location', 'places.primaryType', 'places.primaryTypeDisplayName', 'places.types',
  'places.rating', 'places.userRatingCount', 'places.businessStatus', 'places.googleMapsUri', 'nextPageToken',
].join(',');

async function searchWithRetry(textQuery, pageToken = null) {
  const body = { textQuery, pageSize: 20, regionCode: 'IN', languageCode: 'en' };
  if (pageToken) body.pageToken = pageToken;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask': FIELD_MASK,
      },
      body: JSON.stringify(body),
    });
    if (res.status === 429) {
      const wait = 15000 + attempt * 5000;
      console.log(`  [429] Rate limited, sleeping ${wait / 1000}s...`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  throw new Error('Max retries exceeded');
}

async function runQuery(textQuery) {
  const results = [];
  let token = null;
  for (let p = 0; p < 3; p++) {
    const d = await searchWithRetry(textQuery, token);
    if (Array.isArray(d.places)) results.push(...d.places);
    if (!d.nextPageToken) break;
    token = d.nextPageToken;
    await new Promise((r) => setTimeout(r, 350));
  }
  return results;
}

async function main() {
  for (const cfg of BRANDS) {
    const queries = [cfg.rootQuery, ...LOCATIONS.map((l) => `${cfg.prefix} ${l}`)];
    let added = 0;
    console.log(`\n[${cfg.brand}] Running ${queries.length} queries (throttled)...`);
    for (const q of queries) {
      try {
        const places = await runQuery(q);
        for (const p of places) {
          if (!p.id || p.businessStatus === 'CLOSED_PERMANENTLY') continue;
          const name = p.displayName?.text || '';
          if (!cfg.matchName(name) || cfg.excludeName(name)) continue;
          const types = p.types || [];
          if (!types.some((t) => FOOD_TYPES.has(t)) && !FOOD_TYPES.has(p.primaryType)) continue;
          const lat = p.location?.latitude, lng = p.location?.longitude;
          if (typeof lat !== 'number' || lat < 6 || lat > 37.5 || lng < 68 || lng > 97.5) continue;
          const { country, state, city } = extractCityState(p);
          if (country && country !== 'IN' && country !== 'India') continue;
          if (!country && !/india/i.test(p.formattedAddress || '')) continue;
          if (!storesById.has(p.id)) {
            const category = p.primaryTypeDisplayName?.text || p.primaryType || 'Restaurant';
            storesById.set(p.id, {
              place_id: p.id, name, brand: cfg.brand,
              address: p.formattedAddress || '', city, state,
              lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)),
              maps_category: category,
              rating: typeof p.rating === 'number' ? Number(p.rating.toFixed(2)) : null,
              total_review_count: Number(p.userRatingCount || 0),
              business_status: p.businessStatus || 'OPERATIONAL',
              format: classifyFormat(name, p.formattedAddress, category),
              maps_url: p.googleMapsUri || `https://www.google.com/maps/place/?q=place_id:${p.id}`,
            });
            added++;
          }
        }
      } catch (e) {
        console.error(`  [ERR] ${q}: ${e.message}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    console.log(`[${cfg.brand}] Added ${added} new outlets.`);
  }

  const stores = [...storesById.values()];
  fs.writeFileSync(STORES_PATH, JSON.stringify({
    scraped_at: new Date().toISOString().slice(0, 10),
    total_stores: stores.length,
    stores,
  }, null, 2));

  const byBrand = {}, byFormat = {};
  for (const s of stores) {
    byBrand[s.brand] = (byBrand[s.brand] || 0) + 1;
    byFormat[s.format] = (byFormat[s.format] || 0) + 1;
  }
  console.log('\n=== MERGED DISCOVERY SUMMARY ===');
  console.log('Total unique operational India stores:', stores.length);
  console.log('By brand:', byBrand);
  console.log('By format:', byFormat);
}

main().catch((e) => { console.error(e); process.exit(1); });
