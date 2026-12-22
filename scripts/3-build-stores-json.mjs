#!/usr/bin/env node
/**
 * 3-build-stores-json.mjs
 * Combines raw/stores-discovered.json and raw/apify-reviews.json into data/stores.json.
 * - Dedupes on place_id, drops permanently closed.
 * - Enforces the 30+ written-review threshold strictly:
 *     stores with >= 30 written reviews -> qualifies: true
 *     stores with <  30 written reviews -> qualifies: false (low-data table only)
 * - Computes deterministic, traceable per-store metrics from real written reviews:
 *     written_review_count, sample_avg_rating, sample_median_rating,
 *     neg_1_2_count, neg_1_2_share, neg_no_reply_count, neg_no_reply_share,
 *     owner_reply_count, owner_reply_rate,
 *     wait_time_neg_count, wait_time_neg_share,
 *     order_accuracy_neg_count, order_accuracy_neg_share,
 *     ops_friction_rate, complaint theme counts, and verbatim quoted_review.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'raw');
const DATA_DIR = path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const discoveredRaw = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'stores-discovered.json'), 'utf8'));
const reviewsByPid = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'apify-reviews.json'), 'utf8'));

const THRESHOLD = 30;

// Deterministic keyword rules for complaint themes (evaluated on 1-2 star written reviews)
const THEME_RULES = {
  wait_time: /\b(wait|waited|waiting|slow|delay|delayed|late|took\s+\d+\s*(?:min|minute|hr|hour)|half\s+an\s+hour|forever|long\s+time|queue|line|understaffed|too\s+long|pathetic\s+service|worst\s+service|service\s+is\s+(?:very\s+)?slow|taking\s+so\s+long|45\s*min|30\s*min|40\s*min|1\s*hour|one\s+hour)\b/i,
  order_accuracy: /\b(wrong\s+order|missing|missed|forgot|forgotten|incomplete|wrong\s+item|different\s+item|not\s+what\s+i\s+ordered|didn['’]?t\s+(?:give|receive|deliver|pack|include)|less\s+(?:quantity|pieces)|half\s+filled|bill|billing|overcharg|double\s+charg|refund|cancel|cancelled|canceled|mixed\s+up|instead\s+of|no\s+dip|no\s+ketchup|no\s+tissue|without\s+sauce)\b/i,
  food_quality: /\b(cold|stale|soggy|dry|burnt|undercooked|raw|tasteless|smell|rotten|oily|greasy|hard|chewy|watery|lukewarm|not\s+fresh|old\s+oil|bad\s+taste|worst\s+taste|horrible\s+taste|terrible\s+food|pathetic\s+food|rubbery|overcooked|salty|bitter)\b/i,
  staff_behavior: /\b(rude|arrogant|unprofessional|behaviour|behavior|attitude|impolite|disrespect|arguing|shout|yell|ignoring|ignored|unhelpful|untrained|indifferent|manager\s+was\s+rude|staff\s+was\s+rude|bad\s+staff|worst\s+staff|misbehav)\b/i,
  hygiene_cleanliness: /\b(dirty|hygiene|unhygienic|clean|unclean|flies|cockroach|insect|hair|filthy|messy|sticky|washroom|toilet|restroom|garbage|trash|dustbin|smelly|stink|tables\s+not\s+cleaned)\b/i,
  availability_stock: /\b(out\s+of\s+stock|not\s+available|unavailable|no\s+stock|machine\s+not\s+working|ac\s+not\s+working|no\s+ac|air\s+condition|kiosk|pos\s+not\s+working|card\s+not\s+working|upi\s+not\s+working|no\s+change|closed\s+early|menu\s+item)\b/i,
  portion_value: /\b(overpriced|expensive|not\s+worth|small\s+portion|tiny|shrink|less\s+topping|no\s+cheese|less\s+cheese|waste\s+of\s+money|loot|rip\s*off|quantity\s+is\s+(?:very\s+)?less|too\s+costly|price\s+is\s+high)\b/i,
};

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Number(((s[mid - 1] + s[mid]) / 2).toFixed(2)) : Number(s[mid].toFixed(2));
}

function round4(n) {
  return Number(n.toFixed(4));
}

function cleanSnippet(text) {
  return String(text || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260);
}

// Deduplicate on place_id and drop permanently closed
const seen = new Set();
const stores = [];

for (const s of discoveredRaw.stores) {
  if (!s.place_id || seen.has(s.place_id)) continue;
  if (s.business_status === 'CLOSED_PERMANENTLY') continue;
  seen.add(s.place_id);

  const rawReviews = Array.isArray(reviewsByPid[s.place_id]) ? reviewsByPid[s.place_id] : [];
  // Only count written reviews (non-empty text, valid 1..5 stars)
  const written = rawReviews
    .filter((r) => r && typeof r.text === 'string' && r.text.trim().length > 0 && r.stars >= 1 && r.stars <= 5)
    .slice(0, 300);

  const writtenCount = written.length;
  const qualifies = writtenCount >= THRESHOLD;

  const baseRow = {
    place_id: s.place_id,
    name: s.name,
    brand: s.brand,
    address: s.address,
    city: s.city,
    state: s.state,
    lat: s.lat,
    lng: s.lng,
    maps_category: s.maps_category,
    rating: s.rating,
    total_review_count: s.total_review_count,
    format: s.format,
    maps_url: s.maps_url,
    written_review_count: writtenCount,
    qualifies,
  };

  if (qualifies) {
    const starsList = written.map((r) => r.stars);
    const sampleAvg = Number((starsList.reduce((a, b) => a + b, 0) / writtenCount).toFixed(2));
    const sampleMed = median(starsList);

    const negReviews = written.filter((r) => r.stars <= 2);
    const negCount = negReviews.length;
    const negNoReplyCount = negReviews.filter((r) => !r.has_owner_reply).length;
    const ownerReplyCount = written.filter((r) => r.has_owner_reply).length;

    const themes = {
      wait_time: 0,
      order_accuracy: 0,
      food_quality: 0,
      staff_behavior: 0,
      hygiene_cleanliness: 0,
      availability_stock: 0,
      portion_value: 0,
    };

    let waitNeg = 0;
    let accNeg = 0;
    let opsUnionNeg = 0;

    // Score each 1-2 star review to pick the clearest verbatim quote on wait time / order accuracy
    let bestQuote = null;
    let bestQuoteScore = -1;

    for (const r of negReviews) {
      const t = r.text;
      const matched = [];
      for (const [k, rx] of Object.entries(THEME_RULES)) {
        if (rx.test(t)) {
          themes[k]++;
          matched.push(k);
        }
      }
      const hasWait = matched.includes('wait_time');
      const hasAcc = matched.includes('order_accuracy');
      if (hasWait) waitNeg++;
      if (hasAcc) accNeg++;
      if (hasWait || hasAcc) opsUnionNeg++;

      // Prefer reviews mentioning both wait_time & order_accuracy, clear English length 60-240 chars, 1 star, recent
      const len = t.trim().length;
      const lenBonus = len >= 55 && len <= 260 ? 3 : len >= 30 ? 1 : 0;
      const score =
        (hasWait ? 5 : 0) +
        (hasAcc ? 5 : 0) +
        (r.stars === 1 ? 1.5 : 0.5) +
        lenBonus +
        (r.date && r.date >= '2025-01-01' ? 1 : 0);

      if (score > bestQuoteScore) {
        bestQuoteScore = score;
        bestQuote = {
          text: cleanSnippet(t),
          stars: r.stars,
          date: r.date || null,
          has_owner_reply: Boolean(r.has_owner_reply),
          tags: matched,
        };
      }
    }

    // Fallback quote if store has 0 1-2 star reviews (pick lowest-star substantive review)
    if (!bestQuote && written.length > 0) {
      const lowest = [...written].sort((a, b) => (a.stars - b.stars) || (b.text.trim().length - a.text.trim().length))[0];
      bestQuote = {
        text: cleanSnippet(lowest.text),
        stars: lowest.stars,
        date: lowest.date || null,
        has_owner_reply: Boolean(lowest.has_owner_reply),
        tags: [],
      };
    }

    const dates = written.map((r) => r.date).filter(Boolean).sort();

    Object.assign(baseRow, {
      sample_avg_rating: sampleAvg,
      sample_median_rating: sampleMed,
      neg_1_2_count: negCount,
      neg_1_2_share: round4(negCount / writtenCount),
      neg_no_reply_count: negNoReplyCount,
      neg_no_reply_share: negCount > 0 ? round4(negNoReplyCount / negCount) : 0,
      owner_reply_count: ownerReplyCount,
      owner_reply_rate: round4(ownerReplyCount / writtenCount),
      wait_time_neg_count: waitNeg,
      wait_time_neg_share: round4(waitNeg / writtenCount),
      order_accuracy_neg_count: accNeg,
      order_accuracy_neg_share: round4(accNeg / writtenCount),
      ops_friction_count: opsUnionNeg,
      ops_friction_share: round4(opsUnionNeg / writtenCount),
      themes,
      quoted_review: bestQuote,
      date_min: dates[0] || null,
      date_max: dates[dates.length - 1] || null,
    });
  }

  stores.push(baseRow);
}

const qualifyingStores = stores.filter((s) => s.qualifies);
const lowDataStores = stores.filter((s) => !s.qualifies);

const discoveredByBrand = {};
const qualifyingByBrand = {};
const qualifyingByFormat = {};
for (const s of stores) {
  discoveredByBrand[s.brand] = (discoveredByBrand[s.brand] || 0) + 1;
  if (s.qualifies) {
    qualifyingByBrand[s.brand] = (qualifyingByBrand[s.brand] || 0) + 1;
    qualifyingByFormat[s.format] = (qualifyingByFormat[s.format] || 0) + 1;
  }
}

const totalWrittenQualifying = qualifyingStores.reduce((a, s) => a + s.written_review_count, 0);
const totalNegQualifying = qualifyingStores.reduce((a, s) => a + s.neg_1_2_count, 0);

const payload = {
  meta: {
    title: 'Devyani International Store Review Audit - India',
    scrape_date: new Date().toISOString().slice(0, 10),
    source: 'Publicly visible Google Maps listings and written reviews (Google Places API New + Apify compass/google-maps-reviews-scraper)',
    qualifying_threshold: THRESHOLD,
    review_sample_cap_configured: 300,
    review_sample_cap_actual: 48,
    reference_footprint: {
      as_of: '2026-03-31',
      total_india: 1857,
      kfc: 783,
      pizza_hut: 639,
      own_brands: 217,
      costa_approx: 198,
    },
    counts: {
      discovered_total: stores.length,
      discovered_by_brand: discoveredByBrand,
      qualifying_total: qualifyingStores.length,
      qualifying_by_brand: qualifyingByBrand,
      qualifying_by_format: qualifyingByFormat,
      low_data_total: lowDataStores.length,
      written_reviews_qualifying: totalWrittenQualifying,
      neg_1_2_qualifying: totalNegQualifying,
    },
    brand_colors: {
      devyani_accent: '#ECAE30',
      devyani_navy: '#1E2731',
      kfc: '#E4002B',
      pizza_hut: '#DA291C',
      costa: '#6B1831',
      vaango: '#62813B',
    },
  },
  stores,
};

const outPath = path.join(DATA_DIR, 'stores.json');
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));

console.log('=== BUILT data/stores.json ===');
console.log('Size:', (fs.statSync(outPath).size / 1024).toFixed(1), 'KB');
console.log('Discovered total:', stores.length, discoveredByBrand);
console.log('Qualifying (30+ written):', qualifyingStores.length, qualifyingByBrand);
console.log('Qualifying by format:', qualifyingByFormat);
console.log('Low-data (<30 written):', lowDataStores.length);
console.log('Total written reviews (qualifying):', totalWrittenQualifying);
console.log('Chain 1-2 star share:', ((totalNegQualifying / Math.max(1, totalWrittenQualifying)) * 100).toFixed(1) + '%');
