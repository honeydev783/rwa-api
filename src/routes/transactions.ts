import { Router, Request, Response } from "express";
import axios from "axios";

const router = Router();

const BASE_URL = "https://api.etherscan.io/v2/api";
const CHAIN_ID = 56; // BSC mainnet

// TTL for considering cache "fresh" (client-visible). We will refresh in background every REFRESH_INTERVAL.
// But we will keep stale data forever until a successful replacement occurs.
const FRESH_TTL = 5 * 60 * 1000; // 5 minutes
const REFRESH_INTERVAL = 2 * 60 * 1000; // 2 minutes (background refresh interval)
const OFFSET = 50; // page size

// Load API keys from .env (ensure dotenv.config() is called before importing routes)
const API_KEYS = (process.env.ETHERSCAN_KEYS || "")
  .split(",")
  .map((k) => k.trim())
  .filter(Boolean);

if (!API_KEYS.length) {
  console.warn("[Transactions] No ETHERSCAN_KEYS found in .env");
}

function getRandomKey() {
  return API_KEYS[Math.floor(Math.random() * API_KEYS.length)];
}

// -------------------------
// Cache structures
// -------------------------
type CachePayload = any[];

interface CacheEntry {
  data: CachePayload;         // last successful payload
  lastUpdated: number;        // timestamp of last successful update
  isRefreshing: boolean;      // whether a background refresh is in progress
  lastError?: string | null;  // last error message (if any)
}

const cache = new Map<string, CacheEntry>();

function makeCacheKey(prefix: string, wallet: string, contract = "", page = 1) {
  return `${prefix}|${wallet.toLowerCase()}|${contract.toLowerCase()}|${page}`;
}

// -------------------------
// Etherscan fetch helper with small retry attempts using different keys
// returns payload (array) on success or throws
// -------------------------
async function fetchFromEtherscan(params: Record<string, string | number | undefined>, maxAttempts = 3): Promise<any[]> {
  if (!API_KEYS.length) throw new Error("No API keys configured");

  let lastErr: any = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const key = getRandomKey();
    // filter out undefined/null values so we don't send "undefined" as a param value
    const entries = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]);
    const urlParams = new URLSearchParams({
      apikey: key,
      chainid: CHAIN_ID.toString(),
      ...Object.fromEntries(entries),
    });
    const url = `${BASE_URL}?${urlParams.toString()}`;
    try {
      const resp = await axios.get(url, { timeout: 10_000 });
      const body = resp.data;
      // Etherscan-style success: status === "1"
      if (body && (body.status === "1" || body.status === 1 || body.ok)) {
        return body.result || [];
      }
      // If body.status === "0", treat as an error (rate limit / empty / notok)
      // but sometimes body.status is "0" with empty result - we'll treat as error to retry other keys
      lastErr = new Error(body?.result || body?.message || "Etherscan returned NOTOK or empty");
      console.warn(`[Etherscan] Key ${key.slice(0,6)} failed: ${String(lastErr.message)}`);
    } catch (err: any) {
      lastErr = err;
      console.warn(`[Etherscan] Key ${key.slice(0,6)} request error: ${err?.message || err}`);
    }
  }
  throw lastErr || new Error("All attempts failed");
}

// -------------------------
// Background refresher
// Will iterate cache entries every REFRESH_INTERVAL and attempt to refresh each
// If fetch succeeds -> replace cached data and update lastUpdated
// If fetch fails   -> keep old data, store lastError, do not delete cache
// -------------------------
async function refreshOneEntry(key: string, entry: CacheEntry, paramsFactory: () => Record<string, string | number | undefined>) {
  if (entry.isRefreshing) return; // skip concurrent refreshes for same key
  entry.isRefreshing = true;
  try {
    const params = paramsFactory();
    const result = await fetchFromEtherscan(params);
    entry.data = result;
    entry.lastUpdated = Date.now();
    entry.lastError = null;
    // console.log(`[Refresh] Updated cache ${key} (rows=${result.length})`);
  } catch (err: any) {
    entry.lastError = err?.message || String(err);
    console.warn(`[Refresh] Failed to refresh ${key}: ${entry.lastError}`);
    // keep existing entry.data unchanged
  } finally {
    entry.isRefreshing = false;
  }
}

async function backgroundRefresher() {
  // create a snapshot of keys to avoid blocking
  const entries = Array.from(cache.entries());
  for (const [key, entry] of entries) {
    try {
      // decide params for this key by parsing the key
      // key format: prefix|wallet|contract|page
      const parts = key.split("|");
      const prefix = parts[0];
      const wallet = parts[1];
      const contract = parts[2] || "";
      const page = Number(parts[3] || 1);

      const paramsFactory = () => {
        if (prefix === "txlist") {
          return {
            module: "account",
            action: "txlist",
            address: wallet,
            startblock: 0,
            endblock: "latest",
            page,
            offset: OFFSET,
            sort: "desc",
          };
        } else {
          // tokentx
          return {
            module: "account",
            action: "tokentx",
            address: wallet,
            contractaddress: contract,
            startblock: 0,
            endblock: 9999999999,
            page,
            offset: OFFSET,
            sort: "desc",
          };
        }
      };

      // Refresh only if lastUpdated older than REFRESH_INTERVAL OR never updated
      const needsRefresh = !entry.lastUpdated || (Date.now() - entry.lastUpdated > REFRESH_INTERVAL);
      if (needsRefresh) {
        // run refresh in background but await a small throttle to avoid bursts
        // We await each to limit concurrency — if you want more concurrency, remove await
        await refreshOneEntry(key, entry, paramsFactory);
      }
    } catch (err) {
      console.warn("[Refresher] Unexpected error:", err);
    }
  }
}

// schedule periodic background refresh
setInterval(() => {
  backgroundRefresher().catch((e) => console.error("[Refresher] Error:", e));
}, REFRESH_INTERVAL);

// -------------------------
// Route helpers
// -------------------------
async function ensureCacheExistsOrFetch(prefix: string, wallet: string, contract: string, page: number) {
  const key = makeCacheKey(prefix, wallet, contract, page);
  let entry = cache.get(key);
  if (!entry) {
    // create placeholder entry and attempt initial fetch synchronously
    entry = {
      data: [], lastUpdated: 0, isRefreshing: true, lastError: null
    };
    cache.set(key, entry);

    try {
      const params = (prefix === "txlist")
        ? { module: "account", action: "txlist", address: wallet, startblock: 0, endblock: "latest", page, offset: OFFSET, sort: "desc" }
        : { module: "account", action: "tokentx", address: wallet, contractaddress: contract, startblock: 0, endblock: 9999999999, page, offset: OFFSET, sort: "desc" };

      const result = await fetchFromEtherscan(params);
      entry.data = result;
      entry.lastUpdated = Date.now();
      entry.lastError = null;
      entry.isRefreshing = false;
    } catch (err: any) {
      // initial fetch failed — remove placeholder so we don't keep an empty entry with isRefreshing true
      entry.isRefreshing = false;
      entry.lastError = err?.message || String(err);
      // keep the empty entry (with empty data) so subsequent background refresher can try again,
      // but also signal to caller that initial fetch failed (they may not want an empty response)
      // We *do not delete* the entry here to allow background refresher to attempt later.
      console.warn(`[InitialFetch] Failed for ${key}: ${entry.lastError}`);
    }
  }
  return key;
}

// -------------------------
// Endpoint: /bnb  (txlist)
// -------------------------
router.get("/bnb", async (req: Request, res: Response) => {
  const wallet = (req.query.wallet as string || "").trim();
  const page = Math.max(1, Number(req.query.page) || 1);

  if (!wallet) return res.status(400).json({ ok: false, code: 1, msg: "Missing 'wallet' query param" });
  if (!API_KEYS.length) return res.status(500).json({ ok: false, code: 2, msg: "No API keys configured" });

  const cacheKey = await ensureCacheExistsOrFetch("txlist", wallet, "", page);
  const entry = cache.get(cacheKey)!;

  // If we have data (even empty array), decide whether it's fresh
  const age = entry.lastUpdated ? Date.now() - entry.lastUpdated : Infinity;
  const isFresh = age <= FRESH_TTL;

  // If cache exists and is fresh — return immediately
  if (entry.data && isFresh) {
    return res.json({
      ok: true,
      code: 0,
      cached: true,
      stale: false,
      page,
      count: entry.data.length,
      data: entry.data,
      lastUpdated: entry.lastUpdated
    });
  }

  // If cache exists but not fresh, we will attempt an on-demand fetch (not mandatory)
  try {
    // start an on-demand fetch attempt to immediately refresh; but do not delete old data if fails
    // We attempt fetch once with retries inside fetchFromEtherscan
    const params = { module: "account", action: "txlist", address: wallet, startblock: 0, endblock: "latest", page, offset: OFFSET, sort: "desc" };
    const result = await fetchFromEtherscan(params).catch((e) => { throw e; });

    // success -> update cache & return new data
    entry.data = result;
    entry.lastUpdated = Date.now();
    entry.lastError = null;
    return res.json({
      ok: true,
      code: 0,
      cached: false,
      stale: false,
      page,
      count: result.length,
      data: result,
      lastUpdated: entry.lastUpdated
    });
  } catch (err: any) {
    // on-demand fetch failed — but we still return the old cached data if available
    if (entry.data && entry.data.length > 0) {
      return res.json({
        ok: true,
        code: 0,
        cached: true,
        stale: true,
        page,
        count: entry.data.length,
        data: entry.data,
        lastUpdated: entry.lastUpdated,
        warning: "Serving stale data due to fetch failure",
        fetchError: entry.lastError || err?.message
      });
    }

    // No cached data to serve
    return res.status(500).json({
      ok: false,
      code: 3,
      msg: "Failed to fetch transactions and no cached data available",
      error: err?.message || String(err)
    });
  }
});

// -------------------------
// Endpoint: /tokens  (tokentx)
// -------------------------
router.get("/tokens", async (req: Request, res: Response) => {
  const wallet = (req.query.wallet as string || "").trim();
  const contract = (req.query.contractaddress as string || "").trim();
  const page = Math.max(1, Number(req.query.page) || 1);

  if (!wallet) return res.status(400).json({ ok: false, code: 1, msg: "Missing 'wallet' query param" });
  if (!API_KEYS.length) return res.status(500).json({ ok: false, code: 2, msg: "No API keys configured" });

  const cacheKey = await ensureCacheExistsOrFetch("tokentx", wallet, contract, page);
  const entry = cache.get(cacheKey)!;

  const age = entry.lastUpdated ? Date.now() - entry.lastUpdated : Infinity;
  const isFresh = age <= FRESH_TTL;

  if (entry.data && isFresh) {
    return res.json({
      ok: true,
      code: 0,
      cached: true,
      stale: false,
      page,
      count: entry.data.length,
      data: entry.data,
      lastUpdated: entry.lastUpdated
    });
  }

  try {
    const params = { module: "account", action: "tokentx", address: wallet, contractaddress: contract, startblock: 0, endblock: 9999999999, page, offset: OFFSET, sort: "desc" };
    const result = await fetchFromEtherscan(params);

    entry.data = result;
    entry.lastUpdated = Date.now();
    entry.lastError = null;

    return res.json({
      ok: true,
      code: 0,
      cached: false,
      stale: false,
      page,
      count: result.length,
      data: result,
      lastUpdated: entry.lastUpdated
    });
  } catch (err: any) {
    if (entry.data && entry.data.length > 0) {
      return res.json({
        ok: true,
        code: 0,
        cached: true,
        stale: true,
        page,
        count: entry.data.length,
        data: entry.data,
        lastUpdated: entry.lastUpdated,
        warning: "Serving stale data due to fetch failure",
        fetchError: entry.lastError || err?.message
      });
    }

    return res.status(500).json({
      ok: false,
      code: 3,
      msg: "Failed to fetch token transactions and no cached data available",
      error: err?.message || String(err)
    });
  }
});

// ensure background refresher runs initially after short delay so initial empty caches can be tried
setTimeout(() => {
  backgroundRefresher().catch(e => console.error("[Refresher initial] ", e));
}, 2000);

export default router;
