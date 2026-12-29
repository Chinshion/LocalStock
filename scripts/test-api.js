const stockApi = require('../src/main/stockApi');

async function main() {
  console.log('1) Testing batch quotes (A / HK / US)...');
  const quotes = await stockApi.fetchQuotes(['sh000001', 'sh600519', 'hk00700', 'usAAPL', 'usNVDA', 'usBABA']);
  const keys = Object.keys(quotes);
  if (keys.length < 6) {
    throw new Error(`Expected 6 quotes, got ${keys.length}`);
  }
  for (const k of keys) {
    const q = quotes[k];
    if (q.volumeRatio === null || !Number.isFinite(q.volumeRatio)) {
      throw new Error(`Missing volumeRatio for ${k}`);
    }
    console.log(`   [${q.market.toUpperCase()}] ${q.name} (${q.code}) = ${q.price} (${q.changePct >= 0 ? '+' : ''}${q.changePct}%) 量比:${q.volumeRatio}`);
  }

  console.log('2) Testing stock search...');
  const searchRes = await stockApi.searchStocks('茅台');
  if (!searchRes.some((x) => x.symbol === 'sh600519')) {
    throw new Error('Search for 茅台 did not include sh600519');
  }
  console.log(`   Search "茅台" returned ${searchRes.length} item(s), top: ${searchRes[0].name} (${searchRes[0].symbol})`);

  console.log('3) Testing intraday series (A / HK / US)...');
  for (const [sym, fc] of [
    ['sh600519', 'sh600519'],
    ['hk00700', 'hk00700'],
    ['usAAPL', 'usAAPL.OQ']
  ]) {
    const intra = await stockApi.fetchIntraday(sym, fc);
    if (!intra.points || intra.points.length < 5) {
      throw new Error(`Intraday points too few for ${sym}: ${intra.points ? intra.points.length : 0}`);
    }
    console.log(`   Intraday ${sym}: ${intra.points.length} pts, prevClose=${intra.prevClose}, last=${intra.points[intra.points.length - 1].price}`);
  }

  console.log('4) Testing K-line OHLCV (A / HK / US)...');
  for (const [sym, fc, period] of [
    ['sh600519', 'sh600519', 'day'],
    ['hk00700', 'hk00700', 'week'],
    ['usAAPL', 'usAAPL.OQ', 'day'],
    ['usBABA', 'usBABA.N', 'month']
  ]) {
    const kl = await stockApi.fetchKline(sym, fc, period, 30);
    if (!kl.bars || kl.bars.length < 5) {
      throw new Error(`Kline bars too few for ${sym} (${period})`);
    }
    const last = kl.bars[kl.bars.length - 1];
    if (!(last.high >= last.low && last.high >= Math.max(last.open, last.close) && last.low <= Math.min(last.open, last.close))) {
      throw new Error(`Invalid OHLC ordering for ${sym}: ${JSON.stringify(last)}`);
    }
    console.log(`   Kline ${sym} [${period}]: ${kl.bars.length} bars, latest ${last.date} O:${last.open} H:${last.high} L:${last.low} C:${last.close}`);
  }

  console.log('ALL STOCK API TESTS PASSED!');
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
