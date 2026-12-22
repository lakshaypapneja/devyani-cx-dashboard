#!/usr/bin/env node
/**
 * 1-discover-stores.mjs
 * Discovers India outlets for Devyani International's core QSR brands:
 *   - KFC ("KFC India")
 *   - Pizza Hut ("Pizza Hut India")
 *   - Costa Coffee ("Costa Coffee India")
 *   - Vaango ("Vaango")
 * Uses Google Places API (New) text search with geographic sharding across
 * metros, Tier-2/3 cities, states, airports, food courts, and highways.
 * Deduplicates on place_id, drops permanently closed and non-food listings,
 * normalizes city/state, and classifies format (mall, high street, food court, airport, highway).
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'raw');
fs.mkdirSync(RAW_DIR, { recursive: true });

// Load .env
const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
}

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;
if (!API_KEY) {
  console.error('Missing GOOGLE_PLACES_API_KEY in .env');
  process.exit(1);
}

const LOCATIONS = [
  // Delhi NCR
  'South Delhi India', 'West Delhi India', 'North Delhi India', 'East Delhi India',
  'Central Delhi Connaught Place India', 'Dwarka Rohini Delhi India',
  'Gurugram India', 'Noida India', 'Greater Noida India', 'Ghaziabad India', 'Faridabad India',
  // Mumbai MMR
  'South Mumbai Bandra Lower Parel India', 'Andheri Malad Goregaon Mumbai India',
  'Powai Ghatkopar Kurla Mumbai India', 'Borivali Kandivali Dahisar Mumbai India',
  'Thane India', 'Navi Mumbai Vashi Seawoods India', 'Kalyan Dombivli Mira Road India',
  // Bengaluru
  'Central Bengaluru MG Road Indiranagar Koramangala India',
  'Whitefield Marathahalli Bellandur Bengaluru India',
  'North Bengaluru Hebbal Yelahanka Malleswaram India',
  'South Bengaluru Jayanagar Bannerghatta Electronic City India',
  'West Bengaluru Rajajinagar Vijayanagar Mysuru Road India',
  // Hyderabad
  'Hyderabad Jubilee Hills Banjara Hills Hitech City Gachibowli India',
  'Hyderabad Secunderabad Kukatpally Miyapur India',
  'Hyderabad LB Nagar Uppal Dilsukhnagar Begumpet India',
  // Pune
  'Pune Koregaon Park Viman Nagar Hadapsar Kharadi India',
  'Pune Wakad Hinjewadi Baner Aundh Pimpri Chinchwad India',
  'Pune Kothrud Deccan Camp Kondhwa India',
  // Chennai
  'Chennai Anna Nagar Velachery Adyar T Nagar India',
  'Chennai OMR Porur Ambattur Tambaram India',
  'Chennai Nungambakkam Mylapore Perambur Avadi India',
  // Kolkata
  'Kolkata Park Street Salt Lake New Town Rajarhat India',
  'Kolkata South City Ballygunge Behala Howrah Dum Dum India',
  // Major Tier-2/3 Cities & Capitals
  'Ahmedabad India', 'Surat India', 'Vadodara India', 'Rajkot India', 'Gandhinagar India',
  'Jaipur India', 'Udaipur India', 'Jodhpur India', 'Kota India', 'Ajmer India',
  'Lucknow India', 'Kanpur India', 'Agra India', 'Varanasi India', 'Prayagraj India',
  'Meerut India', 'Bareilly India', 'Gorakhpur India', 'Aligarh Moradabad India',
  'Chandigarh India', 'Mohali Zirakpur India', 'Panchkula India',
  'Ludhiana India', 'Amritsar India', 'Jalandhar India', 'Patiala India', 'Bathinda India',
  'Dehradun India', 'Haridwar Rishikesh Haldwani India',
  'Shimla Himachal Pradesh India', 'Jammu Srinagar India',
  'Indore India', 'Bhopal India', 'Jabalpur Gwalior Ujjain India',
  'Raipur Bilaspur Chhattisgarh India',
  'Nagpur India', 'Nashik India', 'Aurangabad Chhatrapati Sambhajinagar India',
  'Kolhapur Solapur Sangli India', 'Goa Panaji Margao India',
  'Kochi Ernakulam India', 'Thiruvananthapuram Trivandrum India',
  'Kozhikode Calicut India', 'Thrissur Kannur Kollam Kottayam India',
  'Coimbatore India', 'Madurai India', 'Tiruchirappalli Trichy India',
  'Salem Vellore Erode Pondicherry Puducherry India',
  'Visakhapatnam Vizag India', 'Vijayawada Guntur Tirupati India',
  'Warangal Karimnagar Telangana India',
  'Mysuru Mysore India', 'Mangaluru Mangalore India', 'Hubballi Belagavi Karnataka India',
  'Bhubaneswar Cuttack Odisha India', 'Rourkela Puri Odisha India',
  'Patna Bihar India', 'Ranchi Jamshedpur Dhanbad Jharkhand India',
  'Guwahati Assam India', 'Siliguri Durgapur Asansol West Bengal India',
  'Shillong Imphal Agartala Aizawl Gangtok Northeast India',
  // Format-specific sweeps
  'Airport India', 'International Airport India', 'Highway Expressway India', 'Food Court Mall India',
];

const BRAND_CONFIGS = [
  {
    brand: 'KFC',
    rootQuery: 'KFC India',
    prefix: 'KFC',
    matchName: (name) => /\bkfc\b/i.test(name) || /kentucky fried chicken/i.test(name),
    excludeName: (name) => /\b(salon|spa|travels|cargo|furniture|gym|fitness|clinic|hospital|school|college|academy|motors|tyres|hardware|tailor|builders|realty|finance|electronics|mobile|jewellers|optical)\b/i.test(name),
  },
  {
    brand: 'Pizza Hut',
    rootQuery: 'Pizza Hut India',
    prefix: 'Pizza Hut',
    matchName: (name) => /\bpizza\s*hut\b/i.test(name),
    excludeName: (name) => /\b(fake|office|warehouse|headquarters|corporate)\b/i.test(name),
  },
  {
    brand: 'Costa Coffee',
    rootQuery: 'Costa Coffee India',
    prefix: 'Costa Coffee',
    matchName: (name) => /\bcosta\s*coffee\b/i.test(name) || /^costa\b/i.test(name),
    excludeName: (name) => /\b(resort|hotel|villa|cruise|travels|apartments|realty|office|warehouse)\b/i.test(name),
  },
  {
    brand: 'Vaango',
    rootQuery: 'Vaango',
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
  'bangalore': 'Bengaluru',
  'bengaluru': 'Bengaluru',
  'gurgaon': 'Gurugram',
  'gurugram': 'Gurugram',
  'new delhi': 'Delhi',
  'delhi': 'Delhi',
  'mumbai': 'Mumbai',
  'bombay': 'Mumbai',
  'navi mumbai': 'Navi Mumbai',
  'greater noida': 'Greater Noida',
  'calcutta': 'Kolkata',
  'kolkata': 'Kolkata',
  'madras': 'Chennai',
  'chennai': 'Chennai',
  'trivandrum': 'Thiruvananthapuram',
  'thiruvananthapuram': 'Thiruvananthapuram',
  'cochin': 'Kochi',
  'kochi': 'Kochi',
  'ernakulam': 'Kochi',
  'calicut': 'Kozhikode',
  'kozhikode': 'Kozhikode',
  'mysore': 'Mysuru',
  'mysuru': 'Mysuru',
  'mangalore': 'Mangaluru',
  'mangaluru': 'Mangaluru',
  'pondicherry': 'Puducherry',
  'puducherry': 'Puducherry',
  'vizag': 'Visakhapatnam',
  'visakhapatnam': 'Visakhapatnam',
  'secunderabad': 'Hyderabad',
  'hyderabad': 'Hyderabad',
  'pimpri-chinchwad': 'Pune',
  'pimpri chinchwad': 'Pune',
  'sahibzada ajit singh nagar': 'Mohali',
  'mohali': 'Mohali',
  's.a.s. nagar': 'Mohali',
  'chhatrapati sambhajinagar': 'Chhatrapati Sambhajinagar',
  'aurangabad': 'Chhatrapati Sambhajinagar',
  'allahabad': 'Prayagraj',
  'prayagraj': 'Prayagraj',
  'trichy': 'Tiruchirappalli',
  'tiruchirappalli': 'Tiruchirappalli',
  'panjim': 'Panaji',
  'panaji': 'Panaji',
  'howrah': 'Kolkata',
  'haora': 'Kolkata',
  'bidhannagar': 'Kolkata',
  'new town': 'Kolkata',
  'rajarhat': 'Kolkata',
};

function normalizeCity(rawCity, address) {
  let c = (rawCity || '').trim();
  if (c) {
    const low = c.toLowerCase();
    if (CITY_ALIASES[low]) return CITY_ALIASES[low];
    return c;
  }
  // Fallback from formattedAddress
  const parts = (address || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    const cand = parts[parts.length - 3].replace(/\d{6}/g, '').trim();
    const low = cand.toLowerCase();
    return CITY_ALIASES[low] || cand || 'Unknown';
  }
  return 'Unknown';
}

function extractCityState(place) {
  const comps = place.addressComponents || [];
  let country = '';
  let state = '';
  let locality = '';
  let sublocality = '';
  let admin2 = '';
  for (const c of comps) {
    const types = c.types || [];
    if (types.includes('country')) country = c.shortText || c.longText || '';
    if (types.includes('administrative_area_level_1')) state = c.longText || '';
    if (types.includes('locality')) locality = c.longText || '';
    if (types.includes('administrative_area_level_2') && !admin2) admin2 = c.longText || '';
    if (types.includes('sublocality_level_1') && !sublocality) sublocality = c.longText || '';
  }
  const city = normalizeCity(locality || admin2 || sublocality, place.formattedAddress);
  return { country, state: state || 'Unknown', city };
}

function classifyFormat(name, address, category) {
  const text = `${name || ''} ${address || ''} ${category || ''}`.toLowerCase();
  // Airport
  if (
    /\b(airport|terminal\s*[1-4]|t[1-4]\s*(?:departure|arrival|domestic|international|airport)|kempegowda\s*int|indira\s*gandhi\s*int|chhatrapati\s*shivaji.*int|rajiv\s*gandhi\s*int|netaji\s*subhas.*airport|airside|boarding\s*gate|departure\s*lounge|arrival\s*hall|domestic\s*terminal|international\s*terminal|sha\s*level)\b/i.test(text) &&
    !/\bairport\s*road\b/i.test(text.replace(/international\s*airport|terminal/gi, ''))
  ) {
    return 'airport';
  }
  // Food court
  if (/\b(food\s*court|foodcourt|food\s*plaza|food\s*lounge|food\s*hub|dining\s*hall|metro\s*food)\b/i.test(text)) {
    return 'food court';
  }
  // Highway
  if (
    /\b(nh[\s-]?\d+|national\s*highway|expressway|toll\s*plaza|wayside\s*amenit|highway\s*plaza|grand\s*trunk\s*road|gt\s*road\s*highway|dhaba|service\s*plaza|rest\s*stop|midway)\b/i.test(text)
  ) {
    return 'highway';
  }
  // Mall
  if (
    /\b(mall|city\s*centre|city\s*center|inorbit|oberoi\s*mall|phoenix\s*(?:market|palladium|citadel|united|millennium)|select\s*citywalk|ambience\s*mall|dlf\s*(?:promenade|avenue|mall|cyber\s*hub|cyberhub)|pacific\s*mall|vegas\s*mall|elante|lulu\s*(?:mall|international)|orion\s*mall|mantri\s*square|forum\s*(?:mall|shantiniketan|south|fiza|vijaya|sujana)|nexus\s*(?:mall|koramangala|shantiniketan|esplanade|ahmedabad|seawoods|westend|vijaya|hyderabad|celebration)|express\s*avenue|vr\s*(?:chennai|bengaluru|punjab|nagpur|surat)|sarath\s*city|r\s*city|viviana|infiniti\s*mall|quest\s*mall|south\s*city\s*mall|acropolis\s*mall|pavillion\s*mall|great\s*india\s*place|logix|gaur\s*city\s*mall|crown\s*interiorz|world\s*mark|worldmark|galleria\s*mall|prozone|trillium|db\s*city|treasure\s*island|alpha\s*one|centaurus|esplanade\s*one|hilite\s*mall|brookefields|fun\s*republic|magneto|p&m\s*mall|city\s*mall|shopping\s*mall|shopping\s*centre|shopping\s*center)\b/i.test(text)
  ) {
    return 'mall';
  }
  return 'high street';
}

const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.addressComponents',
  'places.location',
  'places.primaryType',
  'places.primaryTypeDisplayName',
  'places.types',
  'places.rating',
  'places.userRatingCount',
  'places.businessStatus',
  'places.googleMapsUri',
].join(',');

async function searchPlacesText(textQuery, pageToken = null) {
  const body = { textQuery, pageSize: 20, regionCode: 'IN', languageCode: 'en' };
  if (pageToken) body.pageToken = pageToken;
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': API_KEY,
      'X-Goog-FieldMask': FIELD_MASK + ',nextPageToken',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`HTTP ${res.status}: ${err.slice(0, 180)}`);
  }
  return res.json();
}

async function runQueryAllPages(textQuery) {
  const results = [];
  let token = null;
  for (let page = 0; page < 3; page++) {
    const data = await searchPlacesText(textQuery, token);
    if (Array.isArray(data.places)) results.push(...data.places);
    if (!data.nextPageToken) break;
    token = data.nextPageToken;
    await new Promise((r) => setTimeout(r, 150));
  }
  return results;
}

async function mapConcurrent(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const storesById = new Map();
  let totalQueries = 0;
  let errors = 0;

  for (const cfg of BRAND_CONFIGS) {
    // Build query list: root query + sharded locations
    // For Vaango (smaller footprint), we still sweep all major hubs + India-wide
    const locList = cfg.brand === 'Vaango'
      ? LOCATIONS.slice(0, 45).concat(['Airport India', 'Highway Expressway India', 'Food Court Mall India', 'Delhi NCR India', 'Uttar Pradesh India', 'Haryana India', 'Punjab India', 'Maharashtra India', 'Karnataka India', 'Telangana India', 'Tamil Nadu India', 'West Bengal India', 'Gujarat India', 'Rajasthan India', 'Madhya Pradesh India'])
      : LOCATIONS;

    const queries = [cfg.rootQuery, ...locList.map((loc) => `${cfg.prefix} ${loc}`)];
    let brandNew = 0;
    console.log(`\n[${cfg.brand}] Running ${queries.length} queries...`);

    await mapConcurrent(queries, 10, async (q) => {
      totalQueries++;
      try {
        const places = await runQueryAllPages(q);
        for (const p of places) {
          if (!p.id) continue;
          if (p.businessStatus === 'CLOSED_PERMANENTLY') continue;
          const name = p.displayName?.text || '';
          if (!cfg.matchName(name) || cfg.excludeName(name)) continue;

          // Verify food/restaurant type (unless clearly named)
          const types = p.types || [];
          const hasFoodType = types.some((t) => FOOD_TYPES.has(t)) || FOOD_TYPES.has(p.primaryType);
          if (!hasFoodType) continue;

          const lat = p.location?.latitude;
          const lng = p.location?.longitude;
          if (typeof lat !== 'number' || typeof lng !== 'number') continue;
          if (lat < 6 || lat > 37.5 || lng < 68 || lng > 97.5) continue;

          const { country, state, city } = extractCityState(p);
          if (country && country !== 'IN' && country !== 'India') continue;
          if (!country && !/india/i.test(p.formattedAddress || '')) continue;

          if (!storesById.has(p.id)) {
            const category = p.primaryTypeDisplayName?.text || p.primaryType || 'Restaurant';
            const format = classifyFormat(name, p.formattedAddress, category);
            storesById.set(p.id, {
              place_id: p.id,
              name,
              brand: cfg.brand,
              address: p.formattedAddress || '',
              city,
              state,
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6)),
              maps_category: category,
              rating: typeof p.rating === 'number' ? Number(p.rating.toFixed(2)) : null,
              total_review_count: Number(p.userRatingCount || 0),
              business_status: p.businessStatus || 'OPERATIONAL',
              format,
              maps_url: p.googleMapsUri || `https://www.google.com/maps/place/?q=place_id:${p.id}`,
            });
            brandNew++;
          }
        }
      } catch (e) {
        errors++;
        if (errors <= 3) console.error(`[ERR] ${q}:`, e.message);
      }
    });

    console.log(`[${cfg.brand}] Discovered ${brandNew} unique operational India outlets.`);
  }

  const stores = [...storesById.values()];
  const outPath = path.join(RAW_DIR, 'stores-discovered.json');
  fs.writeFileSync(outPath, JSON.stringify({
    scraped_at: new Date().toISOString().slice(0, 10),
    total_queries: totalQueries,
    errors,
    total_stores: stores.length,
    stores,
  }, null, 2));

  // Summary
  const byBrand = {};
  const byFormat = {};
  const byCity = {};
  for (const s of stores) {
    byBrand[s.brand] = (byBrand[s.brand] || 0) + 1;
    byFormat[s.format] = (byFormat[s.format] || 0) + 1;
    byCity[s.city] = (byCity[s.city] || 0) + 1;
  }
  console.log('\n=== DISCOVERY SUMMARY ===');
  console.log('Total unique operational India stores:', stores.length, '(errors:', errors, ')');
  console.log('By brand:', byBrand);
  console.log('By format:', byFormat);
  console.log('Top 15 cities:', Object.entries(byCity).sort((a, b) => b[1] - a[1]).slice(0, 15));
  console.log('Saved to:', outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
