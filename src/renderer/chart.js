/* HiDPI Canvas renderers for inline sparklines and interactive compact K-Line / Intraday charts */
(function () {
  function getPalette(colorScheme, theme, textMode) {
    const isCn = colorScheme !== 'us';
    const isLightInk = textMode === 'light';
    const red = isLightInk ? '#ff6b6b' : '#c42424';
    const green = isLightInk ? '#4ade80' : '#0f7348';
    return {
      up: isCn ? red : green,
      down: isCn ? green : red,
      flat: isLightInk ? '#d6cdc0' : '#6a6156',
      lineIntraday: isLightInk ? '#ff9c75' : '#2f6b96',
      avgLine: isLightInk ? '#f0c46c' : '#d97757',
      ma5: isLightInk ? '#ff9c75' : '#c85f3a',
      ma10: isLightInk ? '#7cc0ff' : '#2f6b96',
      ma20: isLightInk ? '#d5a6ff' : '#7c5295',
      grid: isLightInk ? 'rgba(235, 226, 212, 0.13)' : 'rgba(116, 100, 82, 0.13)',
      baseline: isLightInk ? 'rgba(235, 226, 212, 0.46)' : 'rgba(116, 100, 82, 0.45)',
      axisText: isLightInk ? '#e2d9cb' : '#574e44',
      axisBackdrop: isLightInk ? 'rgba(24, 21, 18, 0.78)' : 'rgba(245, 242, 235, 0.84)',
      crosshair: isLightInk ? 'rgba(250, 244, 234, 0.5)' : 'rgba(43, 38, 32, 0.45)',
      tagBg: isLightInk ? 'rgba(44, 38, 32, 0.95)' : 'rgba(33, 28, 23, 0.92)',
      tagText: '#faf8f4'
    };
  }

  function hexToRgba(hex, alpha) {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function formatPrice(n) {
    if (!Number.isFinite(n)) return '--';
    if (Math.abs(n) >= 10) return n.toFixed(2);
    return n.toFixed(3);
  }

  function formatVolume(v) {
    if (!Number.isFinite(v) || v <= 0) return '0';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(Math.round(v));
  }

  /**
   * Draw compact 64x24 inline sparkline for a stock row.
   */
  function drawSparkline(canvas, intradayData, quote, options = {}) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 64;
    const height = canvas.clientHeight || 24;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const palette = getPalette(options.colorScheme, options.theme, options.textMode);
    const points = intradayData && Array.isArray(intradayData.points) ? intradayData.points : [];
    const prevClose = (intradayData && intradayData.prevClose) || (quote && quote.prevClose) || 0;

    if (points.length < 2) {
      // Subtle placeholder flat line
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(2, height / 2);
      ctx.lineTo(width - 2, height / 2);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }

    const lastPrice = (quote && quote.price > 0) ? quote.price : points[points.length - 1].price;
    const diff = prevClose > 0 ? lastPrice - prevClose : lastPrice - points[0].price;
    const strokeColor = diff > 0 ? palette.up : diff < 0 ? palette.down : palette.flat;

    let minP = Infinity;
    let maxP = -Infinity;
    for (const p of points) {
      if (p.price < minP) minP = p.price;
      if (p.price > maxP) maxP = p.price;
    }
    if (prevClose > 0) {
      if (prevClose < minP) minP = prevClose;
      if (prevClose > maxP) maxP = prevClose;
    }

    const padX = 1.5;
    const padY = 2.5;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;
    const span = maxP - minP || Math.max(maxP * 0.01, 0.01);

    const xOf = (i) => padX + (i / (points.length - 1)) * plotW;
    const yOf = (p) => padY + ((maxP - p) / span) * plotH;

    // Dashed prevClose baseline
    if (prevClose > 0) {
      const baseY = yOf(prevClose);
      ctx.strokeStyle = palette.baseline;
      ctx.lineWidth = 0.8;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(padX, baseY);
      ctx.lineTo(width - padX, baseY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Area fill under curve
    const grad = ctx.createLinearGradient(0, padY, 0, height - padY);
    grad.addColorStop(0, hexToRgba(strokeColor, 0.28));
    grad.addColorStop(1, hexToRgba(strokeColor, 0.0));

    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(points[0].price));
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(xOf(i), yOf(points[i].price));
    }
    ctx.lineTo(xOf(points.length - 1), height - padY);
    ctx.lineTo(xOf(0), height - padY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Main stroke
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(points[0].price));
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(xOf(i), yOf(points[i].price));
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.3;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  /**
   * Compute moving average array over bars.
   */
  function computeMA(bars, period) {
    const out = new Array(bars.length).fill(null);
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      sum += bars[i].close;
      if (i >= period) sum -= bars[i - period].close;
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  /**
   * Interactive compact chart controller for the bottom drawer (分时 / 日K / 周K / 月K).
   */
  class MiniKlineChart {
    constructor(canvas, onHoverChange) {
      this.canvas = canvas;
      this.onHoverChange = onHoverChange;
      this.mode = 'minute'; // 'minute' | 'day' | 'week' | 'month'
      this.data = null;
      this.quote = null;
      this.options = { colorScheme: 'cn', theme: 'parchment', textMode: 'dark' };
      this.visibleCount = 48; // zoom level for candlestick charts
      this.hoverIndex = -1;

      this._bindEvents();
    }

    _bindEvents() {
      this.canvas.addEventListener('mousemove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        this._handlePointerMove(mx, my);
      });

      this.canvas.addEventListener('mouseleave', () => {
        if (this.hoverIndex !== -1) {
          this.hoverIndex = -1;
          this.render();
          if (this.onHoverChange) this.onHoverChange(null);
        }
      });

      this.canvas.addEventListener('wheel', (e) => {
        if (this.mode === 'minute') return;
        e.preventDefault();
        const step = e.deltaY > 0 ? 8 : -8;
        this.visibleCount = Math.min(120, Math.max(18, this.visibleCount + step));
        this.hoverIndex = -1;
        this.render();
      }, { passive: false });
    }

    setData(mode, data, quote, options) {
      this.mode = mode;
      this.data = data;
      this.quote = quote;
      this.options = options || this.options;
      this.hoverIndex = -1;
      this.render();
    }

    setOptions(options) {
      this.options = { ...this.options, ...options };
      this.render();
    }

    _getLayout() {
      const width = this.canvas.clientWidth || 340;
      const height = this.canvas.clientHeight || 154;
      const padLeft = 4;
      const padRight = 4;
      const padTop = 14;
      const padBottom = 14;
      const plotW = Math.max(40, width - padLeft - padRight);
      const totalH = Math.max(60, height - padTop - padBottom);
      const mainH = Math.round(totalH * 0.72);
      const gapH = 6;
      const volTop = padTop + mainH + gapH;
      const volH = Math.max(16, totalH - mainH - gapH);
      return { width, height, padLeft, padRight, padTop, padBottom, plotW, mainH, volTop, volH };
    }

    _handlePointerMove(mx, my) {
      const layout = this._getLayout();
      if (mx < layout.padLeft || mx > layout.padLeft + layout.plotW) {
        if (this.hoverIndex !== -1) {
          this.hoverIndex = -1;
          this.render();
          if (this.onHoverChange) this.onHoverChange(null);
        }
        return;
      }

      if (this.mode === 'minute') {
        const points = this.data && this.data.points ? this.data.points : [];
        if (points.length === 0) return;
        const ratio = (mx - layout.padLeft) / layout.plotW;
        const idx = Math.min(points.length - 1, Math.max(0, Math.round(ratio * (points.length - 1))));
        this.hoverIndex = idx;
        this.render();
        if (this.onHoverChange) {
          const p = points[idx];
          const prevClose = this.data.prevClose || points[0].price;
          const pct = prevClose > 0 ? ((p.price - prevClose) / prevClose) * 100 : 0;
          this.onHoverChange({
            mode: 'minute',
            time: p.time,
            price: p.price,
            avg: p.avg,
            volume: p.volume,
            pct
          });
        }
      } else {
        const allBars = this.data && this.data.bars ? this.data.bars : [];
        if (allBars.length === 0) return;
        const startIdx = Math.max(0, allBars.length - this.visibleCount);
        const bars = allBars.slice(startIdx);
        const step = layout.plotW / bars.length;
        const idx = Math.min(bars.length - 1, Math.max(0, Math.floor((mx - layout.padLeft) / step)));
        this.hoverIndex = idx;
        this.render();
        if (this.onHoverChange) {
          const bar = bars[idx];
          const prevBar = idx > 0 ? bars[idx - 1] : (startIdx > 0 ? allBars[startIdx - 1] : null);
          const ref = prevBar ? prevBar.close : bar.open;
          const pct = ref > 0 ? ((bar.close - ref) / ref) * 100 : 0;
          this.onHoverChange({
            mode: this.mode,
            ...bar,
            pct
          });
        }
      }
    }

    render() {
      const layout = this._getLayout();
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.round(layout.width * dpr);
      const targetH = Math.round(layout.height * dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      const ctx = this.canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, layout.width, layout.height);

      const palette = getPalette(this.options.colorScheme, this.options.theme, this.options.textMode);

      if (this.mode === 'minute') {
        this._renderIntraday(ctx, layout, palette);
      } else {
        this._renderCandles(ctx, layout, palette);
      }
    }

    _renderEmpty(ctx, layout, palette, message) {
      ctx.fillStyle = palette.axisText;
      ctx.font = '11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(message, layout.width / 2, layout.height / 2);
    }

    _renderIntraday(ctx, layout, palette) {
      const points = this.data && Array.isArray(this.data.points) ? this.data.points : [];
      if (points.length < 2) {
        this._renderEmpty(ctx, layout, palette, '暂无分时数据（可切换日K查看）');
        return;
      }

      const prevClose = (this.data && this.data.prevClose) || (this.quote && this.quote.prevClose) || points[0].price;
      let maxDelta = 0;
      let maxVol = 1;
      for (const p of points) {
        maxDelta = Math.max(maxDelta, Math.abs(p.price - prevClose));
        if (p.avg > 0) maxDelta = Math.max(maxDelta, Math.abs(p.avg - prevClose));
        if (p.volume > maxVol) maxVol = p.volume;
      }
      if (maxDelta < prevClose * 0.002) {
        maxDelta = Math.max(prevClose * 0.005, 0.01);
      }
      maxDelta *= 1.08;

      const minP = prevClose - maxDelta;
      const maxP = prevClose + maxDelta;
      const xOf = (i) => layout.padLeft + (i / (points.length - 1)) * layout.plotW;
      const yOf = (p) => layout.padTop + ((maxP - p) / (maxP - minP)) * layout.mainH;

      // Horizontal grid lines (top, mid/prevClose, bottom)
      ctx.lineWidth = 1;
      ctx.strokeStyle = palette.grid;
      for (const y of [layout.padTop, layout.padTop + layout.mainH]) {
        ctx.beginPath();
        ctx.moveTo(layout.padLeft, y);
        ctx.lineTo(layout.padLeft + layout.plotW, y);
        ctx.stroke();
      }

      const midY = yOf(prevClose);
      ctx.strokeStyle = palette.baseline;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(layout.padLeft, midY);
      ctx.lineTo(layout.padLeft + layout.plotW, midY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Intraday area gradient
      const lastPrice = points[points.length - 1].price;
      const trendColor = lastPrice > prevClose ? palette.up : lastPrice < prevClose ? palette.down : palette.lineIntraday;
      const grad = ctx.createLinearGradient(0, layout.padTop, 0, layout.padTop + layout.mainH);
      grad.addColorStop(0, hexToRgba(palette.lineIntraday, 0.24));
      grad.addColorStop(1, hexToRgba(palette.lineIntraday, 0.01));

      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(points[0].price));
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(xOf(i), yOf(points[i].price));
      }
      ctx.lineTo(xOf(points.length - 1), layout.padTop + layout.mainH);
      ctx.lineTo(xOf(0), layout.padTop + layout.mainH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Average price line (均价)
      ctx.beginPath();
      let startedAvg = false;
      for (let i = 0; i < points.length; i++) {
        if (!points[i].avg || points[i].avg <= 0) continue;
        const x = xOf(i);
        const y = yOf(points[i].avg);
        if (!startedAvg) {
          ctx.moveTo(x, y);
          startedAvg = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = hexToRgba(palette.avgLine, 0.85);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Main price curve
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(points[0].price));
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(xOf(i), yOf(points[i].price));
      }
      ctx.strokeStyle = palette.lineIntraday;
      ctx.lineWidth = 1.4;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Volume bars
      const barW = Math.max(1, layout.plotW / points.length - 0.4);
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p.volume <= 0) continue;
        const prevP = i > 0 ? points[i - 1].price : prevClose;
        const h = Math.max(1, (p.volume / maxVol) * layout.volH);
        const x = xOf(i) - barW / 2;
        const y = layout.volTop + layout.volH - h;
        ctx.fillStyle = hexToRgba(p.price >= prevP ? palette.up : palette.down, 0.65);
        ctx.fillRect(x, y, barW, h);
      }

      // Price & percentage axis overlays
      const pctSpan = prevClose > 0 ? (maxDelta / prevClose) * 100 : 0;
      ctx.font = '9.5px Consolas, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = palette.up;
      ctx.fillText(formatPrice(maxP), layout.padLeft + 2, layout.padTop + 1);
      ctx.textAlign = 'right';
      ctx.fillText(`+${pctSpan.toFixed(2)}%`, layout.padLeft + layout.plotW - 2, layout.padTop + 1);

      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      ctx.fillStyle = palette.down;
      ctx.fillText(formatPrice(minP), layout.padLeft + 2, layout.padTop + layout.mainH - 1);
      ctx.textAlign = 'right';
      ctx.fillText(`-${pctSpan.toFixed(2)}%`, layout.padLeft + layout.plotW - 2, layout.padTop + layout.mainH - 1);

      // Time labels along bottom
      ctx.fillStyle = palette.axisText;
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      ctx.fillText(points[0].time, layout.padLeft + 2, layout.height - 1);
      ctx.textAlign = 'center';
      ctx.fillText(points[Math.floor(points.length / 2)].time, layout.padLeft + layout.plotW / 2, layout.height - 1);
      ctx.textAlign = 'right';
      ctx.fillText(points[points.length - 1].time, layout.padLeft + layout.plotW - 2, layout.height - 1);

      // Legend top-center
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = trendColor;
      ctx.fillText('分时', layout.padLeft + 2, 2);
      ctx.fillStyle = palette.avgLine;
      ctx.fillText('均价', layout.padLeft + 30, 2);

      // Hover crosshair
      if (this.hoverIndex >= 0 && this.hoverIndex < points.length) {
        const hp = points[this.hoverIndex];
        const hx = xOf(this.hoverIndex);
        const hy = yOf(hp.price);

        ctx.strokeStyle = palette.crosshair;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, layout.padTop);
        ctx.lineTo(hx, layout.volTop + layout.volH);
        ctx.moveTo(layout.padLeft, hy);
        ctx.lineTo(layout.padLeft + layout.plotW, hy);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = palette.lineIntraday;
        ctx.beginPath();
        ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
        ctx.fill();

        this._drawTag(ctx, hp.time, hx, layout.height - 12, layout.width, palette);
      }
    }

    _renderCandles(ctx, layout, palette) {
      const allBars = this.data && Array.isArray(this.data.bars) ? this.data.bars : [];
      if (allBars.length === 0) {
        this._renderEmpty(ctx, layout, palette, '暂无 K 线数据');
        return;
      }

      const ma5All = computeMA(allBars, 5);
      const ma10All = computeMA(allBars, 10);
      const ma20All = computeMA(allBars, 20);

      const startIdx = Math.max(0, allBars.length - this.visibleCount);
      const bars = allBars.slice(startIdx);
      const ma5 = ma5All.slice(startIdx);
      const ma10 = ma10All.slice(startIdx);
      const ma20 = ma20All.slice(startIdx);

      let minP = Infinity;
      let maxP = -Infinity;
      let maxVol = 1;
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (b.low < minP) minP = b.low;
        if (b.high > maxP) maxP = b.high;
        for (const ma of [ma5[i], ma10[i], ma20[i]]) {
          if (ma !== null) {
            if (ma < minP) minP = ma;
            if (ma > maxP) maxP = ma;
          }
        }
        if (b.volume > maxVol) maxVol = b.volume;
      }

      const padSpan = (maxP - minP || maxP * 0.02 || 0.1) * 0.08;
      minP -= padSpan;
      maxP += padSpan;

      const step = layout.plotW / bars.length;
      const bodyW = Math.max(2, Math.min(9, step * 0.68));
      const xOf = (i) => layout.padLeft + (i + 0.5) * step;
      const yOf = (p) => layout.padTop + ((maxP - p) / (maxP - minP)) * layout.mainH;

      // Grid lines
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      for (const frac of [0, 0.5, 1]) {
        const y = layout.padTop + frac * layout.mainH;
        ctx.beginPath();
        ctx.moveTo(layout.padLeft, y);
        ctx.lineTo(layout.padLeft + layout.plotW, y);
        ctx.stroke();
      }

      // Candlesticks & volume bars
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        const x = xOf(i);
        const isUp = b.close >= b.open;
        const color = isUp ? palette.up : palette.down;

        const yHigh = yOf(b.high);
        const yLow = yOf(b.low);
        const yOpen = yOf(b.open);
        const yClose = yOf(b.close);
        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(1.2, Math.abs(yClose - yOpen));

        // Wick
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, yHigh);
        ctx.lineTo(Math.round(x) + 0.5, yLow);
        ctx.stroke();

        // Body
        ctx.fillStyle = color;
        ctx.fillRect(x - bodyW / 2, bodyTop, bodyW, bodyH);

        // Volume
        if (b.volume > 0) {
          const vh = Math.max(1, (b.volume / maxVol) * layout.volH);
          ctx.fillStyle = hexToRgba(color, 0.68);
          ctx.fillRect(x - bodyW / 2, layout.volTop + layout.volH - vh, bodyW, vh);
        }
      }

      // MA lines
      const drawMa = (arr, color) => {
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < arr.length; i++) {
          if (arr[i] === null) continue;
          const x = xOf(i);
          const y = yOf(arr[i]);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
      };
      drawMa(ma5, palette.ma5);
      drawMa(ma10, palette.ma10);
      drawMa(ma20, palette.ma20);

      // MA legend at top
      const focusIdx = this.hoverIndex >= 0 && this.hoverIndex < bars.length ? this.hoverIndex : bars.length - 1;
      ctx.font = '9.5px Consolas, "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      let lx = layout.padLeft + 2;
      const drawLegend = (label, val, color) => {
        const txt = val !== null ? `${label}:${formatPrice(val)}` : `${label}:--`;
        ctx.fillStyle = color;
        ctx.fillText(txt, lx, 2);
        lx += ctx.measureText(txt).width + 8;
      };
      drawLegend('MA5', ma5[focusIdx], palette.ma5);
      drawLegend('MA10', ma10[focusIdx], palette.ma10);
      drawLegend('MA20', ma20[focusIdx], palette.ma20);

      // High / Low price labels with subtle pill backdrop for clarity over candles
      const drawAxisLabel = (txt, y, baseline) => {
        const tw = ctx.measureText(txt).width + 4;
        const lxRight = layout.padLeft + layout.plotW - 2;
        const boxY = baseline === 'top' ? y : y - 11;
        ctx.fillStyle = palette.axisBackdrop;
        ctx.fillRect(lxRight - tw + 2, boxY, tw, 11);
        ctx.fillStyle = palette.axisText;
        ctx.textAlign = 'right';
        ctx.textBaseline = baseline;
        ctx.fillText(txt, lxRight, y);
      };
      drawAxisLabel(formatPrice(maxP), layout.padTop + 1, 'top');
      drawAxisLabel(formatPrice(minP), layout.padTop + layout.mainH - 1, 'bottom');

      // Date labels at bottom
      ctx.fillStyle = palette.axisText;
      ctx.textAlign = 'left';
      ctx.fillText(bars[0].date.slice(2), layout.padLeft + 2, layout.height - 1);
      ctx.textAlign = 'right';
      ctx.fillText(bars[bars.length - 1].date.slice(2), layout.padLeft + layout.plotW - 2, layout.height - 1);

      // Hover crosshair
      if (this.hoverIndex >= 0 && this.hoverIndex < bars.length) {
        const b = bars[this.hoverIndex];
        const hx = xOf(this.hoverIndex);
        const hy = yOf(b.close);

        ctx.strokeStyle = palette.crosshair;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(hx, layout.padTop);
        ctx.lineTo(hx, layout.volTop + layout.volH);
        ctx.moveTo(layout.padLeft, hy);
        ctx.lineTo(layout.padLeft + layout.plotW, hy);
        ctx.stroke();
        ctx.setLineDash([]);

        this._drawTag(ctx, b.date, hx, layout.height - 12, layout.width, palette);
      }
    }

    _drawTag(ctx, text, cx, y, maxWidth, palette) {
      ctx.font = '9.5px Consolas, "Segoe UI", sans-serif';
      const tw = ctx.measureText(text).width + 8;
      const x = Math.min(maxWidth - tw - 2, Math.max(2, cx - tw / 2));
      ctx.fillStyle = palette.tagBg;
      ctx.fillRect(x, y - 1, tw, 12);
      ctx.fillStyle = palette.tagText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(text, x + 4, y + 1);
    }
  }

  window.StockCharts = {
    drawSparkline,
    MiniKlineChart,
    formatPrice,
    formatVolume
  };
})();
