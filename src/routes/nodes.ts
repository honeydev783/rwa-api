import { Router, Request, Response } from 'express';
import axios from 'axios';
import crypto from 'crypto';

const router = Router();

const NODES = [
  "https://binance.llamarpc.com",
  "https://bsc-rpc.publicnode.com",
  "https://public-bsc-mainnet.fastnode.io",
  "https://rpc-bsc.48.club",
  "https://bsc.drpc.org",
  "https://bsc-mainnet.public.blastapi.io",
  "https://bsc.rpc.blxrbdn.com",
  "https://bsc.blockrazor.xyz",
  "https://rpc.poolz.finance/bsc",
  "https://binance-smart-chain-public.nodies.app",
  "https://endpoints.omniatech.io/v1/bsc/mainnet/public",
  "https://bsc-mainnet.gateway.tatum.io",
  "https://1rpc.io/bnb",
  "https://bsc-dataseed1.ninicoin.io",
  "https://bsc-dataseed2.ninicoin.io",
  "https://bsc-dataseed3.ninicoin.io",
  "https://bsc-dataseed4.ninicoin.io",
  "https://bsc-dataseed1.defibit.io",
  "https://bsc-dataseed2.defibit.io",
  "https://bsc-dataseed3.defibit.io",
  "https://bsc-dataseed4.defibit.io",
  "https://bsc-dataseed1.bnbchain.org",
  "https://bsc-dataseed2.bnbchain.org",
  "https://bsc-dataseed3.bnbchain.org",
  "https://bsc-dataseed4.bnbchain.org",
  "https://binance.nodereal.io"
];

const RPC_BODY = {
  jsonrpc: "2.0",
  method: "eth_blockNumber",
  params: [],
  id: 1
};

interface NodeResult {
  url: string;
  duration: number;
  md5: string;
}

interface CachedData {
  timestamp: number;
  data: any[];
}

let cache: CachedData | null = null;
const REFRESH_INTERVAL = 5 * 60 * 1000; // 5 minutes

async function measureNodeSpeed(url: string): Promise<NodeResult> {
  const start = Date.now();
  try {
    await axios.post(url, RPC_BODY, { timeout: 2000 });
    const duration = Date.now() - start;
    const md5 = crypto.createHash('md5').update(url).digest('hex');
    return { url, duration, md5 };
  } catch {
    return { url, duration: Infinity, md5: "" };
  }
}

async function refreshCache() {
  console.log(`[NodeSpeed] Refreshing cache at ${new Date().toLocaleTimeString()}`);
  const results = await Promise.all(NODES.map(measureNodeSpeed));
  const sorted = results
    .filter(r => r.duration !== Infinity)
    .sort((a, b) => a.duration - b.duration)

  const formatted = sorted.map((r, i) => ({
    title: `BSC-Node${i + 1}`,
    url: r.url,
    md5: r.md5,
    network: "bsc"
  }));

  cache = { timestamp: Date.now(), data: formatted };
  console.log(`[NodeSpeed] Cache refreshed (${formatted.length} nodes).`);
}

// schedule auto-refresh every 5 minutes
setInterval(refreshCache, REFRESH_INTERVAL);

// initial refresh on server start
refreshCache();

router.get('/', async (_req: Request, res: Response) => {
  try {
    if (!cache) {
      return res.status(503).json({
        msg: "Cache not ready yet, please try again in a few seconds.",
        code: 1,
        ok: false
      });
    }

    res.json({
      msg: "请求成功",
      code: 0,
      data: cache.data,
      ok: true,
      refreshedAt: new Date(cache.timestamp).toISOString()
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ msg: "内部错误", code: 1, ok: false });
  }
});

export default router;
