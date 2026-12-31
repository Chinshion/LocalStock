const gbkDecoder = new TextDecoder('gbk');
const utf8Decoder = new TextDecoder('utf-8');

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Caches resolved US fullCode (e.g. usAAPL -> usAAPL.OQ) and Eastmoney secid
const usFullCodeCache = new Map();
const usSecidCache = new Map();

const US_INDEX_SECID = {
  '.IXIC': '100.NDX',
  '.DJI': '100.DJIA',
  '.INX': '100.SPX'
};

const US_INDEX_YAHOO = {
  '.IXIC': '^IXIC',
  '.DJI': '^DJI',
  '.INX': '^GSPC'
};

function decodeUnicodeEscapes(str) {
  return str.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

function getHeadersForUrl(url) {
  const headers = {
    'User-Agent': BROWSER_UA,
    'Cache-Control': 'no-cache'
  };
  if (url.includes('sina.com.cn') || url.includes('sinajs.cn')) {
    headers.Referer = 'https://finance.sina.com.cn/';
  } else if (url.includes('eastmoney.com')) {
    headers.Referer = 'https://quote.eastmoney.com/';
  } else if (url.includes('gtimg.cn')) {
    headers.Referer = 'https://gu.qq.com/';
  }
  return headers;
}

async function fetchBuffer(url, timeoutMs = 7000, retries = 1) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: getHeadersForUrl(url),
        cache: 'no-store',
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.arrayBuffer();
    } catch (err) {
      lastErr = err;
      // Do not retry HTTP 4xx/501 WAF responses; retry transient socket resets/timeouts once
      const msg = String(err && err.message || '');
      if (/HTTP (4\d\d|501)/.test(msg) || attempt === retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 180));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function fetchText(url, encoding = 'utf-8', timeoutMs = 7000) {
  const buf = await fetchBuffer(url, timeoutMs);
  return encoding === 'gbk' ? gbkDecoder.decode(buf) : utf8Decoder.decode(buf);
}

/**
 * Normalize any user/search symbol to Tencent quote code.
 */
function toQuoteSymbol(raw) {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (/^us\./i.test(trimmed)) {
    return 'us.' + trimmed.slice(3).toUpperCase();
  }
  if (/^us/i.test(trimmed)) {
    const body = trimmed.slice(2).toUpperCase();
    const dotIdx = body.indexOf('.');
    const ticker = dotIdx > 0 ? body.slice(0, dotIdx) : body;
    return 'us' + ticker;
  }
  if (/^(sh|sz|bj|hk)/i.test(trimmed)) {
    const prefix = trimmed.slice(0, 2).toLowerCase();
    const code = trimmed.slice(2).toUpperCase();
    return prefix + code;
  }
  return trimmed;
}

/**
 * Normalize fullCode used by K-line APIs (preserves .OQ / .N / .AM on US stocks).
 */
function toFullCode(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol || fullCode);
  if (!qSym.startsWith('us')) return qSym;

  if (fullCode && /^us[A-Z0-9_-]+\.[A-Z]+$/i.test(fullCode.trim())) {
    const body = fullCode.trim().slice(2).toUpperCase();
    return 'us' + body;
  }
  if (usFullCodeCache.has(qSym)) {
    return usFullCodeCache.get(qSym);
  }
  return qSym;
}

function detectMarket(symbol) {
  const s = String(symbol || '').toLowerCase();
  if (s.startsWith('sh')) return 'sh';
  if (s.startsWith('sz')) return 'sz';
  if (s.startsWith('bj')) return 'bj';
  if (s.startsWith('hk')) return 'hk';
  if (s.startsWith('us')) return 'us';
  return 'sh';
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function toOptionalNum(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Overlay real-time HK quotes from Sina Finance (`rt_hk...`) over Tencent's 15-min delayed HK prices.
 * Preserves Tencent's `volumeRatio` (量比) when available.
 */
async function overlaySinaRealtimeHkQuotes(hkSymbols, resultMap) {
  if (!hkSymbols || hkSymbols.length === 0) return;
  const chunkSize = 40;
  for (let i = 0; i < hkSymbols.length; i += chunkSize) {
    const chunk = hkSymbols.slice(i, i + chunkSize);
    const listParam = chunk.map((s) => `rt_${s}`).join(',');
    const url = `https://hq.sinajs.cn/list=${listParam}&_=${Date.now()}`;
    try {
      const text = await fetchText(url, 'gbk', 6000);
      for (const line of text.split('\n')) {
        const match = line.match(/hq_str_rt_(hk[^=]+)="([^"]*)"/);
        if (!match || !match[2]) continue;
        const symbol = toQuoteSymbol(match[1]);
        const f = match[2].split(',');
        if (f.length < 13) continue;

        const price = toNum(f[6]);
        if (price <= 0) continue;

        const prevClose = toNum(f[3]);
        const open = toNum(f[2]);
        const high = toNum(f[4]);
        const low = toNum(f[5]);
        const change = toNum(f[7]);
        const changePct = toNum(f[8]);
        const turnover = toNum(f[11]);
        const volume = toNum(f[12]);
        const time = [f[17], f[18]].filter(Boolean).join(' ').trim();
        const cnName = (f[1] || f[0] || '').trim();

        const prev = resultMap[symbol];
        resultMap[symbol] = {
          ...(prev || {}),
          symbol,
          fullCode: symbol,
          market: 'hk',
          code: symbol.slice(2),
          name: (prev && prev.name) || cnName || symbol,
          price,
          prevClose: prevClose || (prev && prev.prevClose) || 0,
          open: open || (prev && prev.open) || 0,
          high: high || (prev && prev.high) || 0,
          low: low || (prev && prev.low) || 0,
          volume: volume || (prev && prev.volume) || 0,
          turnover: turnover || (prev && prev.turnover) || 0,
          volumeRatio: prev ? prev.volumeRatio : null,
          change,
          changePct,
          time: time || (prev && prev.time) || '',
          currency: 'HKD'
        };
      }
    } catch {
      // Keep Tencent fallback quotes if Sina HK endpoint is unreachable
    }
  }
}

/**
 * Fallback batch quote fetcher via Eastmoney ulist (covers A-shares, HK, and known US secids).
 */
async function fetchEastmoneyFallbackQuotes(symbols) {
  const secidToSym = new Map();
  const secids = [];

  for (const sym of symbols) {
    const cands = buildEastmoneySecidCandidates(sym);
    if (cands.length > 0) {
      secidToSym.set(cands[0], sym);
      secids.push(cands[0]);
    }
  }
  if (secids.length === 0) return {};

  const out = {};
  const chunkSize = 40;
  for (let i = 0; i < secids.length; i += chunkSize) {
    const chunk = secids.slice(i, i + chunkSize);
    const url =
      `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2` +
      `&fields=f12,f13,f14,f2,f3,f4,f5,f6,f15,f16,f17,f18,f50,f124` +
      `&secids=${encodeURIComponent(chunk.join(','))}&_=${Date.now()}`;
    const text = await fetchText(url, 'utf-8', 7000);
    const json = JSON.parse(text);
    const diff = json && json.data && json.data.diff;
    if (!Array.isArray(diff)) continue;

    for (const item of diff) {
      const secid = `${item.f13}.${item.f12}`;
      const symbol = secidToSym.get(secid);
      if (!symbol) continue;
      const market = detectMarket(symbol);
      const price = toNum(item.f2);
      if (price <= 0) continue;
      const vr = toOptionalNum(item.f50);

      out[symbol] = {
        symbol,
        fullCode: toFullCode(symbol),
        market,
        code: String(item.f12 || symbol.slice(2)),
        name: String(item.f14 || symbol),
        price,
        prevClose: toNum(item.f18),
        open: toNum(item.f17),
        high: toNum(item.f15),
        low: toNum(item.f16),
        volume: toNum(item.f5),
        turnover: toNum(item.f6),
        volumeRatio: vr !== null && vr >= 0 && vr < 1000 ? vr : null,
        change: toNum(item.f4),
        changePct: toNum(item.f3),
        time: item.f124 ? new Date(item.f124 * 1000).toTimeString().slice(0, 8) : '',
        currency: market === 'us' ? 'USD' : market === 'hk' ? 'HKD' : 'CNY'
      };
    }
  }
  return out;
}

/**
 * Batch fetch real-time quotes (Tencent primary + Sina real-time HK overlay + Eastmoney fallback).
 * @param {string[]} symbols
 * @returns {Promise<Record<string, object>>}
 */
async function fetchQuotes(symbols) {
  const normalized = [...new Set((symbols || []).map(toQuoteSymbol).filter(Boolean))];
  if (normalized.length === 0) return {};

  const result = {};
  const chunkSize = 40;
  let tencentFailed = false;

  try {
    for (let i = 0; i < normalized.length; i += chunkSize) {
      const chunk = normalized.slice(i, i + chunkSize);
      const url = `https://qt.gtimg.cn/q=${chunk.join(',')}&_=${Date.now()}`;
      const text = await fetchText(url, 'gbk');

      const lines = text.split('\n');
      for (const line of lines) {
        const match = line.match(/v_([^=]+)="([^"]*)"/);
        if (!match) continue;
        const rawKey = match[1].trim();
        const payload = match[2];
        if (!payload) continue;

        const f = payload.split('~');
        if (f.length < 35) continue;

        const symbol = toQuoteSymbol(rawKey);
        const market = detectMarket(symbol);
        const codeField = (f[2] || '').trim();
        const fullCode =
          market === 'us' && codeField
            ? 'us' + codeField.toUpperCase()
            : symbol;

        if (market === 'us' && fullCode.includes('.')) {
          usFullCodeCache.set(symbol, fullCode);
        }

        const price = toNum(f[3]);
        const prevClose = toNum(f[4]);
        const open = toNum(f[5]);
        const volume = toNum(f[6]);
        const change = toNum(f[31]);
        const changePct = toNum(f[32]);
        const high = toNum(f[33]);
        const low = toNum(f[34]);
        const turnover = toNum(f[37]);

        // Volume ratio (量比): Tencent uses f[49] for A-shares, f[50] for HK, f[64] for US
        let volumeRatio = null;
        if (market === 'us') {
          volumeRatio = toOptionalNum(f[64]);
        } else if (market === 'hk') {
          volumeRatio = toOptionalNum(f[50]);
        } else {
          volumeRatio = toOptionalNum(f[49]);
        }
        if (volumeRatio !== null && volumeRatio < 0) {
          volumeRatio = null;
        }

        let displayCode = codeField || symbol.slice(2);
        if (market === 'us' && displayCode.includes('.') && !displayCode.startsWith('.')) {
          displayCode = displayCode.split('.')[0];
        }

        result[symbol] = {
          symbol,
          fullCode,
          market,
          code: displayCode,
          name: (f[1] || symbol).trim(),
          price,
          prevClose,
          open,
          high,
          low,
          volume,
          turnover,
          volumeRatio,
          change,
          changePct,
          time: (f[30] || '').trim(),
          currency: market === 'us' ? 'USD' : market === 'hk' ? 'HKD' : 'CNY'
        };
      }
    }
  } catch (err) {
    tencentFailed = true;
    console.warn('[StockApi] Tencent quote failed, trying Eastmoney fallback:', err.message);
  }

  if (tencentFailed || Object.keys(result).length === 0) {
    const fallback = await fetchEastmoneyFallbackQuotes(normalized);
    Object.assign(result, fallback);
  }

  // Upgrade HK quotes from Tencent 15-min delayed to Sina real-time HK prices
  const hkSymbols = normalized.filter((s) => s.startsWith('hk'));
  if (hkSymbols.length > 0) {
    await overlaySinaRealtimeHkQuotes(hkSymbols, result);
  }

  return result;
}

/**
 * Search stocks via Eastmoney Suggest (covers 北证/京A/北证50, A-shares, ETFs, HK, US).
 */
async function searchEastmoneyStocks(query) {
  const url =
    `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(query)}` +
    `&type=14&count=12&token=D43BF722C8E33BDC906FB84D85E326E8`;
  const text = await fetchText(url, 'utf-8', 5000);
  const json = JSON.parse(text);
  const rows = json && json.QuotationCodeTable && json.QuotationCodeTable.Data;
  if (!Array.isArray(rows)) return [];

  const results = [];
  for (const row of rows) {
    const code = String(row.Code || '').trim().toUpperCase();
    const name = String(row.Name || '').trim();
    const mkt = String(row.MktNum || '').trim();
    const sec = String(row.SecurityTypeName || '').trim();
    const cls = String(row.Classify || '').trim().toUpperCase();
    if (!code || !name) continue;
    // Skip OTC open-ended mutual funds / bonds / futures not supported by exchange quote feeds
    if (cls === 'OTCFUND' || sec === '基金' || cls === 'BOND' || cls === 'FUTURES') continue;

    let market = '';
    let symbol = '';
    let fullCode = '';
    let displayCode = code;
    let type = sec === '指数' ? 'ZS' : sec === 'ETF' ? 'ETF' : 'GP';

    if (sec === '京A' || cls === 'NEEQ' || (mkt === '0' && /^(43|83|87|88|899|92)\d+$/.test(code))) {
      market = 'bj';
      symbol = `bj${code}`;
      fullCode = symbol;
      if (sec !== '指数') type = 'GP-BJ';
    } else if (mkt === '1') {
      market = 'sh';
      symbol = `sh${code}`;
      fullCode = symbol;
    } else if (mkt === '0') {
      market = 'sz';
      symbol = `sz${code}`;
      fullCode = symbol;
    } else if (mkt === '116') {
      market = 'hk';
      symbol = `hk${code}`;
      fullCode = symbol;
    } else if (mkt === '105' || mkt === '106' || mkt === '107') {
      market = 'us';
      const suffix = mkt === '105' ? 'OQ' : mkt === '106' ? 'N' : 'AM';
      fullCode = `us${code}.${suffix}`;
      symbol = toQuoteSymbol(fullCode);
      usFullCodeCache.set(symbol, fullCode);
      usSecidCache.set(symbol, `${mkt}.${code}`);
    } else {
      continue;
    }

    results.push({
      symbol,
      fullCode,
      displayCode,
      name,
      pinyin: String(row.PinYin || '').toLowerCase(),
      market,
      type
    });
  }
  return results;
}

/**
 * Search stocks across A-shares (沪/深/北证), HK, and US.
 * Merges Eastmoney Suggest (full 北证/京A/北证50 support) + Tencent Smartbox.
 * @param {string} query
 */
async function searchStocks(query) {
  const q = String(query || '').trim();
  if (!q) return [];

  const fetchTencent = async () => {
    const url = `https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(q)}&t=all`;
    const text = await fetchText(url, 'utf-8', 5000);
    const match = text.match(/v_hint="([^"]*)"/);
    if (!match || !match[1] || match[1] === 'N') return [];

    const rawItems = match[1].split('^').filter(Boolean);
    const supportedMarkets = new Set(['sh', 'sz', 'bj', 'hk', 'us']);
    const list = [];

    for (const raw of rawItems) {
      const parts = raw.split('~');
      if (parts.length < 4) continue;
      const market = parts[0].toLowerCase();
      if (!supportedMarkets.has(market)) continue;

      const rawCode = parts[1].trim();
      const name = decodeUnicodeEscapes(parts[2] || '').trim();
      const pinyin = (parts[3] || '').trim();
      const type = (parts[4] || 'GP').trim();

      let symbol;
      let fullCode;
      let displayCode;

      if (market === 'us') {
        const upper = rawCode.toUpperCase();
        fullCode = 'us' + upper;
        symbol = toQuoteSymbol(fullCode);
        displayCode = upper.startsWith('.') ? upper : upper.split('.')[0];
        if (fullCode.includes('.')) {
          usFullCodeCache.set(symbol, fullCode);
        }
      } else {
        const cleanCode = rawCode.toUpperCase();
        symbol = market + cleanCode;
        fullCode = symbol;
        displayCode = cleanCode;
      }

      list.push({
        symbol,
        fullCode,
        displayCode,
        name: name || displayCode,
        pinyin,
        market,
        type
      });
    }
    return list;
  };

  const [emRes, txRes] = await Promise.allSettled([
    searchEastmoneyStocks(q),
    fetchTencent()
  ]);

  const emList = emRes.status === 'fulfilled' ? emRes.value : [];
  const txList = txRes.status === 'fulfilled' ? txRes.value : [];

  const merged = [];
  const seen = new Set();

  // Prioritize Eastmoney items first for 北证 (Tencent Smartbox omits BSE), then interleave/dedupe
  for (const item of [...emList, ...txList]) {
    if (seen.has(item.symbol)) continue;
    seen.add(item.symbol);
    merged.push(item);
    if (merged.length >= 16) break;
  }

  return merged;
}

/**
 * Resolve Eastmoney secid candidates for A/HK/US symbols.
 */
function buildEastmoneySecidCandidates(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol);
  const market = detectMarket(qSym);

  if (market === 'sh') return [`1.${qSym.slice(2)}`];
  if (market === 'sz' || market === 'bj') return [`0.${qSym.slice(2)}`];
  if (market === 'hk') return [`116.${qSym.slice(2)}`];

  if (usSecidCache.has(qSym)) {
    return [usSecidCache.get(qSym)];
  }

  const rawTicker = qSym.slice(2).toUpperCase();
  if (US_INDEX_SECID[rawTicker]) {
    return [US_INDEX_SECID[rawTicker]];
  }

  const fc = toFullCode(qSym, fullCode);
  const suffix = fc.includes('.') ? fc.slice(fc.lastIndexOf('.') + 1).toUpperCase() : '';
  const candidates = [];

  if (suffix === 'OQ') candidates.push(`105.${rawTicker}`);
  else if (suffix === 'N') candidates.push(`106.${rawTicker}`);
  else if (suffix === 'AM') candidates.push(`107.${rawTicker}`);

  for (const mkt of ['105', '106', '107']) {
    const id = `${mkt}.${rawTicker}`;
    if (!candidates.includes(id)) candidates.push(id);
  }
  return candidates;
}

async function fetchEastmoneyIntraday(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol);
  const candidates = buildEastmoneySecidCandidates(qSym, fullCode);

  for (const secid of candidates) {
    try {
      const url =
        `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${encodeURIComponent(secid)}` +
        `&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1`;
      const text = await fetchText(url, 'utf-8', 6000);
      const json = JSON.parse(text);
      const data = json && json.data;
      if (!data || !Array.isArray(data.trends) || data.trends.length === 0) continue;

      if (qSym.startsWith('us')) {
        usSecidCache.set(qSym, secid);
      }

      const prevClose = toNum(data.preClose || data.preSettlement);
      const points = [];
      for (const row of data.trends) {
        const parts = String(row).split(',');
        if (parts.length < 6) continue;
        const dt = parts[0] || '';
        const time = dt.includes(' ') ? dt.split(' ')[1] : dt;
        const price = toNum(parts[2]);
        const volume = toNum(parts[5]);
        const avg = parts[7] !== undefined ? toNum(parts[7]) : price;
        if (price > 0) {
          points.push({ time, price, avg: avg > 0 ? avg : price, volume });
        }
      }

      if (points.length >= 2) {
        return {
          symbol: qSym,
          prevClose: prevClose || points[0].price,
          date: (data.trends[0] || '').split(' ')[0] || '',
          points
        };
      }
    } catch {
      // Try next secid candidate
    }
  }

  return null;
}

async function fetchTencentIntradayFromHost(host, symbol) {
  const qSym = toQuoteSymbol(symbol);
  const url = `https://${host}/appstock/app/minute/query?code=${encodeURIComponent(qSym)}`;
  const text = await fetchText(url, 'utf-8', 6000);
  if (!text || text.trim().startsWith('<')) return null;

  const json = JSON.parse(text);
  const node = json && json.data && json.data[qSym];
  if (!node || !node.data || !Array.isArray(node.data.data)) return null;

  const rawLines = node.data.data;
  if (rawLines.length < 2) return null;

  let prevClose = 0;
  if (node.qt && Array.isArray(node.qt[qSym]) && node.qt[qSym].length > 4) {
    prevClose = toNum(node.qt[qSym][4]);
  }

  const points = [];
  let prevCumVol = 0;
  for (const item of rawLines) {
    const parts = String(item).trim().split(/\s+/);
    if (parts.length < 2) continue;
    const rawTime = parts[0];
    const time = rawTime.length === 4 ? `${rawTime.slice(0, 2)}:${rawTime.slice(2)}` : rawTime;
    const price = toNum(parts[1]);
    if (price <= 0) continue;

    const cumVol = parts[2] !== undefined ? toNum(parts[2]) : prevCumVol;
    const cumAmt = parts[3] !== undefined ? toNum(parts[3]) : 0;
    const vol = Math.max(0, cumVol - prevCumVol);
    prevCumVol = cumVol;

    let avg = price;
    if (cumVol > 0 && cumAmt > 0) {
      const ratio1 = cumAmt / cumVol;
      const ratio100 = cumAmt / (cumVol * 100);
      if (Math.abs(ratio1 - price) / price < 0.25) {
        avg = ratio1;
      } else if (Math.abs(ratio100 - price) / price < 0.25) {
        avg = ratio100;
      }
    }

    points.push({ time, price, avg, volume: vol });
  }

  if (points.length < 2) return null;
  return {
    symbol: qSym,
    prevClose: prevClose || points[0].price,
    date: node.data.date || '',
    points
  };
}

async function fetchSinaAShareIntraday(symbol) {
  const qSym = toQuoteSymbol(symbol);
  const url = `https://cn.finance.sina.com.cn/minline/getMinlineData?symbol=${encodeURIComponent(qSym)}&version=7.11.0&dpc=1`;
  const text = await fetchText(url, 'utf-8', 6000);
  const json = JSON.parse(text);
  const rows = json && json.result && json.result.data;
  if (!Array.isArray(rows) || rows.length < 2) return null;

  const points = [];
  for (const row of rows) {
    const price = toNum(row.p);
    if (price <= 0) continue;
    const avg = toNum(row.avg_p) || price;
    const volume = toNum(row.v);
    const time = String(row.m || '').slice(0, 5);
    points.push({ time, price, avg, volume });
  }
  if (points.length < 2) return null;

  return {
    symbol: qSym,
    prevClose: 0, // Renderer falls back cleanly to quote.prevClose
    date: '',
    points
  };
}

async function fetchYahooUsIntraday(symbol) {
  const qSym = toQuoteSymbol(symbol);
  const rawTicker = qSym.slice(2).toUpperCase();
  const yahooTicker = US_INDEX_YAHOO[rawTicker] || rawTicker.replace(/\./g, '-');
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?interval=5m&range=1d`;
  const text = await fetchText(url, 'utf-8', 6000);
  const json = JSON.parse(text);
  const res = json && json.chart && json.chart.result && json.chart.result[0];
  if (!res || !Array.isArray(res.timestamp)) return null;

  const quoteNode = res.indicators && res.indicators.quote && res.indicators.quote[0];
  if (!quoteNode || !Array.isArray(quoteNode.close)) return null;

  const prevClose = toNum(res.meta && (res.meta.chartPreviousClose || res.meta.previousClose));
  const points = [];
  let cumPv = 0;
  let cumV = 0;

  for (let i = 0; i < res.timestamp.length; i++) {
    const price = toNum(quoteNode.close[i]);
    if (price <= 0) continue;
    const vol = toNum(quoteNode.volume && quoteNode.volume[i]);
    if (vol > 0) {
      cumPv += price * vol;
      cumV += vol;
    }
    const avg = cumV > 0 ? cumPv / cumV : price;
    const dt = new Date(res.timestamp[i] * 1000);
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    points.push({ time: `${hh}:${mm}`, price, avg, volume: vol });
  }

  if (points.length < 2) return null;
  return {
    symbol: qSym,
    prevClose: prevClose || points[0].price,
    date: '',
    points
  };
}

/**
 * Fetch intraday minute series for sparkline & 分时 chart with multi-source fallback.
 */
async function fetchIntraday(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol);
  const market = detectMarket(qSym);

  let resolvedFullCode = toFullCode(qSym, fullCode);
  if (market === 'us' && !resolvedFullCode.includes('.') && !qSym.startsWith('us.')) {
    try {
      const quotes = await fetchQuotes([qSym]);
      if (quotes[qSym] && quotes[qSym].fullCode) {
        resolvedFullCode = quotes[qSym].fullCode;
      }
    } catch {
      // ignore
    }
  }

  if (market === 'us') {
    for (const fn of [
      () => fetchYahooUsIntraday(qSym),
      () => fetchEastmoneyIntraday(qSym, resolvedFullCode),
      () => fetchTencentIntradayFromHost('ifzq.gtimg.cn', qSym)
    ]) {
      try {
        const res = await fn();
        if (res && res.points && res.points.length >= 2) return res;
      } catch {
        // try next source
      }
    }
    return { symbol: qSym, prevClose: 0, date: '', points: [] };
  }

  const sources = [
    () => fetchTencentIntradayFromHost('ifzq.gtimg.cn', qSym),
    ...(market !== 'hk' ? [() => fetchSinaAShareIntraday(qSym)] : []),
    () => fetchTencentIntradayFromHost('web.ifzq.gtimg.cn', qSym),
    () => fetchEastmoneyIntraday(qSym, resolvedFullCode)
  ];

  for (const fn of sources) {
    try {
      const res = await fn();
      if (res && res.points && res.points.length >= 2) return res;
    } catch {
      // try next source
    }
  }

  return { symbol: qSym, prevClose: 0, date: '', points: [] };
}

/**
 * Fetch K-line OHLCV bars (day / week / month).
 * Uses `ifzq.gtimg.cn` primary, then `web.ifzq.gtimg.cn`, then Eastmoney `push2his`.
 */
async function fetchKline(symbol, fullCode, period = 'day', count = 90) {
  const qSym = toQuoteSymbol(symbol);
  const market = detectMarket(qSym);
  const validPeriod = ['day', 'week', 'month'].includes(period) ? period : 'day';

  let resolvedFullCode = toFullCode(qSym, fullCode);
  if (market === 'us' && !resolvedFullCode.includes('.') && !qSym.startsWith('us.')) {
    try {
      const quotes = await fetchQuotes([qSym]);
      if (quotes[qSym] && quotes[qSym].fullCode) {
        resolvedFullCode = quotes[qSym].fullCode;
      }
    } catch {
      // ignore
    }
  }

  const fetchEastmoneyKline = async () => {
    const kltMap = { day: 101, week: 102, month: 103 };
    const emCandidates = buildEastmoneySecidCandidates(qSym, resolvedFullCode);
    for (const secid of emCandidates) {
      try {
        const url =
          `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}` +
          `&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=${kltMap[validPeriod]}&fqt=1&end=20500101&lmt=${count}`;
        const text = await fetchText(url, 'utf-8', 7000);
        const json = JSON.parse(text);
        const klines = json && json.data && json.data.klines;
        if (!Array.isArray(klines) || klines.length === 0) continue;

        const bars = klines
          .map((row) => {
            const p = String(row).split(',');
            return {
              date: p[0],
              open: toNum(p[1]),
              close: toNum(p[2]),
              high: toNum(p[3]),
              low: toNum(p[4]),
              volume: toNum(p[5])
            };
          })
          .filter((b) => b.close > 0);

        if (bars.length > 0) {
          return {
            symbol: qSym,
            fullCode: resolvedFullCode,
            period: validPeriod,
            bars
          };
        }
      } catch {
        // ignore
      }
    }
    return null;
  };

  // Beijing Stock Exchange (北证/京A/北证50): Tencent only returns 1 bar, so use Eastmoney first
  if (market === 'bj') {
    const emBj = await fetchEastmoneyKline();
    if (emBj) return emBj;
  }

  const pathSeg = market === 'us' ? 'usfqkline/get' : 'fqkline/get';
  const hosts = ['ifzq.gtimg.cn', 'web.ifzq.gtimg.cn'];
  const candidates = market === 'us' && resolvedFullCode !== qSym
    ? [resolvedFullCode, qSym]
    : [resolvedFullCode];

  for (const host of hosts) {
    for (const codeParam of candidates) {
      try {
        const url = `https://${host}/appstock/app/${pathSeg}?param=${encodeURIComponent(codeParam)},${validPeriod},,,${count},qfq`;
        const text = await fetchText(url, 'utf-8', 7000);
        if (!text || text.trim().startsWith('<')) continue;
        const json = JSON.parse(text);
        const dataNode = json && json.data && (json.data[codeParam] || Object.values(json.data)[0]);
        if (!dataNode) continue;

        const rawBars = dataNode[`qfq${validPeriod}`] || dataNode[validPeriod] || [];
        if (!Array.isArray(rawBars) || rawBars.length === 0) continue;

        const bars = [];
        for (const row of rawBars) {
          if (!Array.isArray(row) || row.length < 6) continue;
          const date = String(row[0]);
          const open = toNum(row[1]);
          const close = toNum(row[2]);
          const high = toNum(row[3]);
          const low = toNum(row[4]);
          const volume = toNum(row[5]);
          if (open <= 0 && close <= 0) continue;
          bars.push({ date, open, close, high, low, volume });
        }

        if (bars.length >= 2 || (bars.length > 0 && count <= 2)) {
          return {
            symbol: qSym,
            fullCode: codeParam,
            period: validPeriod,
            bars
          };
        }
      } catch {
        // try next host/candidate
      }
    }
  }

  // Fallback to Eastmoney K-line
  const emFallback = await fetchEastmoneyKline();
  if (emFallback) return emFallback;

  return { symbol: qSym, fullCode: resolvedFullCode, period: validPeriod, bars: [] };
}

module.exports = {
  fetchQuotes,
  searchStocks,
  fetchIntraday,
  fetchKline,
  toQuoteSymbol,
  detectMarket
};
