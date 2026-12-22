#!/usr/bin/env node
/**
 * 2-scrape-reviews.mjs
 * Stratifies and deep-scrapes newest-first Google Maps reviews (with text, stars,
 * date, and owner reply status) via Apify `compass/google-maps-reviews-scraper`.
 * Resumable: saves progress to raw/apify-reviews.json after every chunk.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'raw');
const STORES_PATH = path.join(RAW_DIR, 'stores-discovered.json');
const REVIEWS_PATH = path.join(RAW_DIR, 'apify-reviews.json');

// Load .env
const envPath = path.join(ROOT, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

const MAX_REVIEWS = Number(process.env.APIFY_MAX_REVIEWS || 48);
const CHUNK_SIZE = Number(process.env.APIFY_CHUNK_SIZE || 15);
const TARGET_STORES = Number(process.env.TARGET_STORES || 165);
const CONCURRENCY = Number(process.env.APIFY_CONCURRENCY || 2);

const discovered = JSON.parse(fs.readFileSync(STORES_PATH, 'utf8')).stores;

// Load existing scraped reviews if resuming
let reviewsByPlaceId = {};
if (fs.existsSync(REVIEWS_PATH)) {
  try {
    reviewsByPlaceId = JSON.parse(fs.readFileSync(REVIEWS_PATH, 'utf8'));
  } catch {
    reviewsByPlaceId = {};
  }
}

function saveReviews() {
  fs.writeFileSync(REVIEWS_PATH, JSON.stringify(reviewsByPlaceId));
}

function isoDateOnly(val) {
  if (!val) return null;
  const s = String(val).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const ts = Date.parse(s);
  if (!Number.isNaN(ts)) return new Date(ts).toISOString().slice(0, 10);
  return null;
}

/**
 * Select a balanced, stratified sample of operational India stores with >= 50 total ratings
 * so every brand (KFC, Pizza Hut, Costa Coffee, Vaango), shared cities, and all 5 formats
 * (airport, food court, mall, high street, highway) are thoroughly represented.
 */
function selectStratifiedStores(allStores, targetCount) {
  const eligible = allStores.filter((s) => s.total_review_count >= 50 && typeof s.rating === 'number');
  const selected = new Map();

  // Always preserve already-scraped stores first
  for (const s of allStores) {
    if (reviewsByPlaceId[s.place_id] && reviewsByPlaceId[s.place_id].length >= 25) {
      selected.set(s.place_id, s);
    }
  }

  const pick = (pool, count, sortFn) => {
    const sorted = [...pool].filter((s) => !selected.has(s.place_id)).sort(sortFn);
    for (const s of sorted.slice(0, count)) selected.set(s.place_id, s);
  };

  // Priority cities where KFC, Pizza Hut, and Costa Coffee overlap
  const sharedCities = new Set([
    'Delhi', 'Gurugram', 'Noida', 'Mumbai', 'Bengaluru', 'Hyderabad',
    'Pune', 'Kolkata', 'Jaipur', 'Chandigarh', 'Lucknow', 'Chennai',
  ]);

  // 1. Guarantee Costa Coffee (~35) and Vaango (~25) across shared cities & formats
  pick(eligible.filter((s) => s.brand === 'Costa Coffee' && s.format === 'airport'), 8, (a, b) => b.total_review_count - a.total_review_count);
  pick(eligible.filter((s) => s.brand === 'Costa Coffee' && sharedCities.has(s.city)), 20, (a, b) => b.total_review_count - a.total_review_count);
  pick(eligible.filter((s) => s.brand === 'Costa Coffee'), 8, (a, b) => b.total_review_count - a.total_review_count);

  pick(eligible.filter((s) => s.brand === 'Vaango' && (s.format === 'food court' || s.format === 'mall')), 15, (a, b) => b.total_review_count - a.total_review_count);
  pick(eligible.filter((s) => s.brand === 'Vaango'), 10, (a, b) => b.total_review_count - a.total_review_count);

  // 2. Guarantee balanced Pizza Hut (~50) and KFC (~55) across all 5 formats + shared cities + rating tails
  for (const [brand, quota] of [['Pizza Hut', 50], ['KFC', 55]]) {
    const curCount = [...selected.values()].filter((s) => s.brand === brand).length;
    const need = Math.max(0, quota - curCount);
    if (need === 0) continue;
    const pool = eligible.filter((s) => s.brand === brand);
    const sharedPool = pool.filter((s) => sharedCities.has(s.city));
    // Format diversity per brand
    pick(pool.filter((s) => s.format === 'airport'), 6, (a, b) => b.total_review_count - a.total_review_count);
    pick(pool.filter((s) => s.format === 'food court'), 8, (a, b) => b.total_review_count - a.total_review_count);
    pick(pool.filter((s) => s.format === 'highway'), 6, (a, b) => b.total_review_count - a.total_review_count);
    // Shared-city lowest-rated (real problem stores) & highest-rated
    pick(sharedPool.filter((s) => s.total_review_count >= 120), 12, (a, b) => a.rating - b.rating);
    pick(sharedPool.filter((s) => s.total_review_count >= 120), 10, (a, b) => b.rating - a.rating);
    // Remaining up to brand quota across malls & high street in shared + Tier-2 cities
    const stillNeed = Math.max(0, quota - [...selected.values()].filter((s) => s.brand === brand).length);
    if (stillNeed > 0) {
      pick(sharedPool.filter((s) => s.format === 'mall'), Math.ceil(stillNeed / 2), (a, b) => b.total_review_count - a.total_review_count);
      const stillNeed2 = Math.max(0, quota - [...selected.values()].filter((s) => s.brand === brand).length);
      if (stillNeed2 > 0) pick(pool.filter((s) => s.total_review_count >= 100), stillNeed2, (a, b) => b.total_review_count - a.total_review_count);
    }
  }

  return [...selected.values()].slice(0, targetCount);
}

async function getWorkingTokens() {
  const rawTokens = [...new Set([
    process.env.APIFY_ACTIVE_TOKEN,
    process.env.APIFY_FRESH_TOKEN,
    ...(process.env.APIFY_TOKENS || '').split(','),
  ].map((s) => s?.trim()).filter(Boolean))];

  const usable = [];
  for (const token of rawTokens) {
    try {
      const r = await fetch(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(token)}`);
      if (!r.ok) continue;
      const d = await r.json();
      const max = d.data?.limits?.maxMonthlyUsageUsd || 0;
      const cur = d.data?.current?.monthlyUsageUsd || 0;
      const rem = max - cur;
      // Skip the $85 plans that block public actors
      if (max >= 80) continue;
      if (rem >= 0.15) usable.push({ token, rem });
    } catch {}
  }
  return usable.sort((a, b) => b.rem - a.rem);
}

async function runApifyChunk(token, chunk, maxReviews, label) {
  const input = {
    placeIds: chunk.map((s) => s.place_id),
    maxReviews,
    reviewsSort: 'newest',
    reviewsOrigin: 'google',
    language: 'en',
    personalData: false,
  };

  console.log(`[${label}] Starting ${chunk.length} stores (maxReviews=${maxReviews})...`);
  const startRes = await fetch(
    `https://api.apify.com/v2/acts/compass~google-maps-reviews-scraper/runs?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  );
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`HTTP ${startRes.status}: ${txt.slice(0, 180)}`);
  }

  const runData = (await startRes.json()).data;
  const runId = runData.id;
  const datasetId = runData.defaultDatasetId;
  let status = runData.status;
  let usageUsd = 0;
  const t0 = Date.now();

  while (status === 'READY' || status === 'RUNNING') {
    if (Date.now() - t0 > 8 * 60 * 1000) throw new Error(`${label} timed out`);
    await new Promise((r) => setTimeout(r, 5000));
    const cr = await fetch(`https://api.apify.com/v2/actor-runs/${runId}?token=${encodeURIComponent(token)}`);
    if (!cr.ok) continue;
    const cj = await cr.json();
    status = cj.data?.status;
    usageUsd = cj.data?.usageTotalUsd || 0;
  }

  const itemsRes = await fetch(
    `https://api.apify.com/v2/datasets/${datasetId}/items?clean=true&format=json&token=${encodeURIComponent(token)}`
  );
  const items = itemsRes.ok ? await itemsRes.json() : [];

  const byPid = {};
  for (const s of chunk) byPid[s.place_id] = [];

  for (const r of items) {
    const pid = r.placeId && byPid[r.placeId] ? r.placeId : null;
    if (!pid) continue;
    const text = (r.text || r.textTranslated || '').trim();
    const stars = Number(r.stars);
    if (!stars || stars < 1 || stars > 5) continue;
    const date = isoDateOnly(r.publishedAtDate || r.publishAt);
    const hasOwnerReply = Boolean(r.responseFromOwnerText && String(r.responseFromOwnerText).trim().length > 0);
    byPid[pid].push({
      text,
      stars,
      date,
      has_owner_reply: hasOwnerReply,
    });
  }

  let totalWritten = 0;
  for (const [pid, list] of Object.entries(byPid)) {
    // Keep written reviews (non-empty text)
    const written = list.filter((x) => x.text.length > 0);
    reviewsByPlaceId[pid] = written;
    totalWritten += written.length;
  }

  console.log(
    `[${label}] ${status} in ${((Date.now() - t0) / 1000).toFixed(1)}s | cost=$${usageUsd.toFixed(3)} | raw=${items.length} | written=${totalWritten}`
  );
  return { status, usageUsd, totalWritten };
}

async function main() {
  const target = selectStratifiedStores(discovered, TARGET_STORES);

  const brandCounts = {}, fmtCounts = {};
  for (const s of target) {
    brandCounts[s.brand] = (brandCounts[s.brand] || 0) + 1;
    fmtCounts[s.format] = (fmtCounts[s.format] || 0) + 1;
  }
  console.log('Stratified target stores:', target.length);
  console.log('  By brand:', brandCounts);
  console.log('  By format:', fmtCounts);

  const pending = target.filter((s) => !reviewsByPlaceId[s.place_id] || reviewsByPlaceId[s.place_id].length < 25);
  console.log('Already scraped:', target.length - pending.length, '| Pending:', pending.length);

  if (pending.length === 0) {
    console.log('Nothing pending!');
    return;
  }

  const tokens = await getWorkingTokens();
  console.log('Usable Apify tokens:', tokens.map((t, i) => `#${i + 1}=$${t.rem.toFixed(2)}`).join(', '));
  if (tokens.length === 0) {
    console.error('No Apify tokens with remaining balance.');
    process.exit(1);
  }

  // Build chunks
  const chunks = [];
  for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
    chunks.push(pending.slice(i, i + CHUNK_SIZE));
  }

  // Run chunks in parallel (CONCURRENCY workers sharing active token(s))
  let nextChunk = 0;
  const workerCount = Math.max(CONCURRENCY, tokens.length);
  await Promise.all(
    Array.from({ length: workerCount }, async (_, workerIdx) => {
      const tokObj = tokens[workerIdx % tokens.length];
      while (nextChunk < chunks.length) {
        const lr = await fetch(`https://api.apify.com/v2/users/me/limits?token=${encodeURIComponent(tokObj.token)}`);
        if (lr.ok) {
          const ld = await lr.json();
          const rem = (ld.data?.limits?.maxMonthlyUsageUsd || 0) - (ld.data?.current?.monthlyUsageUsd || 0);
          if (rem < 0.20) {
            console.log(`[Worker ${workerIdx + 1}] Token exhausted ($${rem.toFixed(2)} left). Stopping worker.`);
            return;
          }
        }
        const ci = nextChunk++;
        if (ci >= chunks.length) return;
        try {
          await runApifyChunk(tokObj.token, chunks[ci], MAX_REVIEWS, `W${workerIdx + 1}-C${ci + 1}/${chunks.length}`);
          saveReviews();
        } catch (e) {
          console.error(`[W${workerIdx + 1}-C${ci + 1}] ERR: ${e.message}`);
          if (/402|403|limit|usage/i.test(e.message)) return;
        }
      }
    })
  );

  saveReviews();
  const scrapedPids = Object.keys(reviewsByPlaceId);
  const qualifying = scrapedPids.filter((pid) => reviewsByPlaceId[pid].length >= 30).length;
  const totalWritten = scrapedPids.reduce((acc, pid) => acc + reviewsByPlaceId[pid].length, 0);
  console.log('\n=== REVIEW SCRAPE SUMMARY ===');
  console.log(`Scraped stores: ${scrapedPids.length} | Qualifying (30+ written): ${qualifying} | Total written reviews: ${totalWritten}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
