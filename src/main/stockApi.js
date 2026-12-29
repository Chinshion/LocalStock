const gbkDecoder = new TextDecoder('gbk');
const utf8Decoder = new TextDecoder('utf-8');

const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Referer: 'https://gu.qq.com/'
};

// Caches resolved US fullCode (e.g. usAAPL -> usAAPL.OQ) and Eastmoney secid
const usFullCodeCache = new Map();
const usSecidCache = new Map();

const US_INDEX_SECID = {
  '.IXIC': '100.NDX',
  '.DJI': '100.DJIA',
  '.INX': '100.SPX'
};

function decodeUnicodeEscapes(str) {
  return str.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

async function fetchBuffer(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, encoding = 'utf-8', timeoutMs = 7000) {
  const buf = await fetchBuffer(url, timeoutMs);
  return encoding === 'gbk' ? gbkDecoder.decode(buf) : utf8Decoder.decode(buf);
}

/**
 * Normalize any user/search symbol to Tencent quote code.
 * Examples:
 *   sh600519 -> sh600519
 *   hk00700  -> hk00700
 *   usAAPL.OQ -> usAAPL
 *   us.IXIC  -> us.IXIC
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
 * Batch fetch real-time quotes from Tencent Finance (A-shares, HK, US).
 * @param {string[]} symbols
 * @returns {Promise<Record<string, object>>}
 */
async function fetchQuotes(symbols) {
  const normalized = [...new Set((symbols || []).map(toQuoteSymbol).filter(Boolean))];
  if (normalized.length === 0) return {};

  const result = {};
  const chunkSize = 40;

  for (let i = 0; i < normalized.length; i += chunkSize) {
    const chunk = normalized.slice(i, i + chunkSize);
    const url = `https://qt.gtimg.cn/q=${chunk.join(',')}`;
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

      // Extract display code cleanly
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

  return result;
}

/**
 * Search stocks across A-shares, HK, and US via Tencent Smartbox.
 * @param {string} query
 */
async function searchStocks(query) {
  const q = String(query || '').trim();
  if (!q) return [];

  const url = `https://smartbox.gtimg.cn/s3/?v=2&q=${encodeURIComponent(q)}&t=all`;
  const text = await fetchText(url, 'utf-8');
  const match = text.match(/v_hint="([^"]*)"/);
  if (!match || !match[1]) return [];

  const rawItems = match[1].split('^').filter(Boolean);
  const supportedMarkets = new Set(['sh', 'sz', 'bj', 'hk', 'us']);
  const results = [];
  const seen = new Set();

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

    // Skip duplicate US pink-sheet/secondary variants when canonical already present
    if (seen.has(symbol)) continue;
    seen.add(symbol);

    results.push({
      symbol,
      fullCode,
      displayCode,
      name: name || displayCode,
      pinyin,
      market,
      type
    });

    if (results.length >= 16) break;
  }

  return results;
}

/**
 * Resolve Eastmoney secid candidates for US intraday minute data.
 */
function buildEastmoneySecidCandidates(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol);
  const market = detectMarket(qSym);

  if (market === 'sh') return [`1.${qSym.slice(2)}`];
  if (market === 'sz' || market === 'bj') return [`0.${qSym.slice(2)}`];
  if (market === 'hk') return [`116.${qSym.slice(2)}`];

  // US stocks / indices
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
      const text = await fetchText(url, 'utf-8');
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

      if (points.length > 0) {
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

async function fetchTencentIntraday(symbol) {
  const qSym = toQuoteSymbol(symbol);
  const url = `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${encodeURIComponent(qSym)}`;
  const text = await fetchText(url, 'utf-8');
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

    // Auto-scale intraday average price (A-share vol is in 100-share lots; HK vol is in shares)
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

  if (points.length === 0) return null;
  return {
    symbol: qSym,
    prevClose: prevClose || points[0].price,
    date: node.data.date || '',
    points
  };
}

/**
 * Fetch intraday minute series for sparkline & 分时 chart.
 */
async function fetchIntraday(symbol, fullCode) {
  const qSym = toQuoteSymbol(symbol);
  const market = detectMarket(qSym);

  // Ensure US fullCode is known if not provided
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
    const em = await fetchEastmoneyIntraday(qSym, resolvedFullCode);
    if (em) return em;
    const tx = await fetchTencentIntraday(qSym);
    if (tx) return tx;
    return { symbol: qSym, prevClose: 0, date: '', points: [] };
  }

  try {
    const tx = await fetchTencentIntraday(qSym);
    if (tx) return tx;
  } catch {
    // fallback to Eastmoney
  }

  const em = await fetchEastmoneyIntraday(qSym, resolvedFullCode);
  return em || { symbol: qSym, prevClose: 0, date: '', points: [] };
}

/**
 * Fetch K-line OHLCV bars (day / week / month).
 * Tencent array format: [date, OPEN, CLOSE, HIGH, LOW, VOLUME]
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

  const endpoint = market === 'us'
    ? 'https://web.ifzq.gtimg.cn/appstock/app/usfqkline/get'
    : 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get';

  const candidates = market === 'us' && resolvedFullCode !== qSym
    ? [resolvedFullCode, qSym]
    : [resolvedFullCode];

  for (const codeParam of candidates) {
    try {
      const url = `${endpoint}?param=${encodeURIComponent(codeParam)},${validPeriod},,,${count},qfq`;
      const text = await fetchText(url, 'utf-8');
      const json = JSON.parse(text);
      const dataNode = json && json.data && (json.data[codeParam] || Object.values(json.data)[0]);
      if (!dataNode) continue;

      const rawBars =
        dataNode[`qfq${validPeriod}`] ||
        dataNode[validPeriod] ||
        [];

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

      if (bars.length > 0) {
        return {
          symbol: qSym,
          fullCode: codeParam,
          period: validPeriod,
          bars
        };
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback to Eastmoney K-line
  const kltMap = { day: 101, week: 102, month: 103 };
  const emCandidates = buildEastmoneySecidCandidates(qSym, resolvedFullCode);
  for (const secid of emCandidates) {
    try {
      const url =
        `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}` +
        `&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&klt=${kltMap[validPeriod]}&fqt=1&end=20500101&lmt=${count}`;
      const text = await fetchText(url, 'utf-8');
      const json = JSON.parse(text);
      const klines = json && json.data && json.data.klines;
      if (!Array.isArray(klines) || klines.length === 0) continue;

      const bars = klines.map((row) => {
        const p = String(row).split(',');
        return {
          date: p[0],
          open: toNum(p[1]),
          close: toNum(p[2]),
          high: toNum(p[3]),
          low: toNum(p[4]),
          volume: toNum(p[5])
        };
      }).filter((b) => b.close > 0);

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
