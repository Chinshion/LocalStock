(function () {
  const bridge = window.stockBridge;
  const { drawSparkline, MiniKlineChart, formatPrice, formatVolume } = window.StockCharts;

  const MARKET_LABELS = {
    sh: { text: '沪', cls: 'market-sh' },
    sz: { text: '深', cls: 'market-sz' },
    bj: { text: '北', cls: 'market-bj' },
    hk: { text: '港', cls: 'market-hk' },
    us: { text: '美', cls: 'market-us' }
  };

  // Application state
  const state = {
    categories: [],
    activeCategoryId: 'cat_watchlist',
    settings: {
      bgOpacity: 0.84,
      windowOpacity: 1.0,
      alwaysOnTop: true,
      hotkey: 'Alt+Q',
      refreshIntervalMs: 5000,
      colorScheme: 'cn',
      hoverPreview: true,
      hoverAutoOpen: false,
      chartPeriod: 'minute',
      compactMode: false,
      sidebarCollapsed: false,
      skipTaskbar: false,
      autoLaunch: false,
      theme: 'parchment',
      textContrast: 'dark',
      sortBy: 'custom',
      sortDir: 'desc'
    },
    quotes: new Map(), // symbol -> quote
    intradayCache: new Map(), // symbol -> { ts, data }
    klineCache: new Map(), // `${symbol}:${period}` -> { ts, data }
    selectedStock: null, // { symbol, fullCode, name, market }
    drawerOpen: false,
    chartPeriod: 'minute',
    searchResults: [],
    searchHighlightIdx: -1,
    dragSymbol: null,
    dragCategoryId: null,
    activePopover: null, // 'opacity' | 'settings' | null
    modalState: null,
    isWindowVisible: true,
    isFetchingQuotes: false
  };

  // DOM references
  const dom = {
    appShell: document.getElementById('appShell'),
    syncDot: document.getElementById('syncDot'),
    updateTime: document.getElementById('updateTime'),
    btnToggleSidebar: document.getElementById('btnToggleSidebar'),
    btnAddStock: document.getElementById('btnAddStock'),
    btnOpacity: document.getElementById('btnOpacity'),
    btnPin: document.getElementById('btnPin'),
    btnSettings: document.getElementById('btnSettings'),
    btnHide: document.getElementById('btnHide'),
    clickThroughNotice: document.getElementById('clickThroughNotice'),
    categorySidebar: document.getElementById('categorySidebar'),
    categoryTabs: document.getElementById('categoryTabs'),
    btnAddCategory: document.getElementById('btnAddCategory'),
    searchPanel: document.getElementById('searchPanel'),
    searchInput: document.getElementById('searchInput'),
    btnCloseSearch: document.getElementById('btnCloseSearch'),
    searchResults: document.getElementById('searchResults'),
    listHeader: document.getElementById('listHeader'),
    stockList: document.getElementById('stockList'),
    klineDrawer: document.getElementById('klineDrawer'),
    klineMarketBadge: document.getElementById('klineMarketBadge'),
    klineName: document.getElementById('klineName'),
    klineCode: document.getElementById('klineCode'),
    klinePrice: document.getElementById('klinePrice'),
    klineChange: document.getElementById('klineChange'),
    klinePeriodTabs: document.getElementById('klinePeriodTabs'),
    btnCloseKline: document.getElementById('btnCloseKline'),
    klineStats: document.getElementById('klineStats'),
    klineCanvas: document.getElementById('klineCanvas'),
    klineLoading: document.getElementById('klineLoading'),
    footerHint: document.getElementById('footerHint'),
    footerHotkey: document.getElementById('footerHotkey'),
    opacityPopover: document.getElementById('opacityPopover'),
    bgOpacityRange: document.getElementById('bgOpacityRange'),
    bgOpacityVal: document.getElementById('bgOpacityVal'),
    winOpacityRange: document.getElementById('winOpacityRange'),
    winOpacityVal: document.getElementById('winOpacityVal'),
    btnThemeParchment: document.getElementById('btnThemeParchment'),
    btnThemeDark: document.getElementById('btnThemeDark'),
    btnTextDark: document.getElementById('btnTextDark'),
    btnTextLight: document.getElementById('btnTextLight'),
    settingsPopover: document.getElementById('settingsPopover'),
    hotkeyInput: document.getElementById('hotkeyInput'),
    btnResetHotkey: document.getElementById('btnResetHotkey'),
    hotkeyError: document.getElementById('hotkeyError'),
    btnSchemeCn: document.getElementById('btnSchemeCn'),
    btnSchemeUs: document.getElementById('btnSchemeUs'),
    refreshSelect: document.getElementById('refreshSelect'),
    chkHoverPreview: document.getElementById('chkHoverPreview'),
    chkHoverAutoOpen: document.getElementById('chkHoverAutoOpen'),
    chkCompactMode: document.getElementById('chkCompactMode'),
    chkSkipTaskbar: document.getElementById('chkSkipTaskbar'),
    chkAutoLaunch: document.getElementById('chkAutoLaunch'),
    btnRefreshNow: document.getElementById('btnRefreshNow'),
    btnQuitApp: document.getElementById('btnQuitApp'),
    contextMenu: document.getElementById('contextMenu'),
    modalBackdrop: document.getElementById('modalBackdrop'),
    modalTitle: document.getElementById('modalTitle'),
    modalInput: document.getElementById('modalInput'),
    modalError: document.getElementById('modalError'),
    btnModalCancel: document.getElementById('btnModalCancel'),
    btnModalConfirm: document.getElementById('btnModalConfirm'),
    toast: document.getElementById('toast')
  };

  let quoteTimer = null;
  let intradayTimer = null;
  let searchDebounce = null;
  let hoverTimer = null;
  let toastTimer = null;
  let bgOpacitySaveTimer = null;
  let winOpacitySaveTimer = null;
  let chartRequestSeq = 0;

  const miniChart = new MiniKlineChart(dom.klineCanvas, (hoverInfo) => {
    renderKlineStats(hoverInfo);
  });

  // ResizeObserver keeps canvas crisp when user drags window edges
  const chartResizeObserver = new ResizeObserver(() => {
    if (state.drawerOpen) {
      miniChart.render();
    }
  });
  chartResizeObserver.observe(dom.klineCanvas.parentElement);

  function showToast(msg, duration = 2000) {
    dom.toast.textContent = msg;
    dom.toast.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.toast.classList.add('hidden');
    }, duration);
  }

  function getActiveCategory() {
    if (state.activeCategoryId === '__all__') return null;
    return state.categories.find((c) => c.id === state.activeCategoryId) || state.categories[0] || null;
  }

  function getVisibleStocks() {
    let baseList;
    if (state.activeCategoryId === '__all__') {
      const seen = new Set();
      baseList = [];
      for (const cat of state.categories) {
        for (const s of cat.stocks) {
          if (!seen.has(s.symbol)) {
            seen.add(s.symbol);
            baseList.push(s);
          }
        }
      }
    } else {
      const cat = getActiveCategory();
      baseList = cat ? [...cat.stocks] : [];
    }

    const sortBy = state.settings.sortBy || 'custom';
    if (sortBy === 'custom') return baseList;

    const dirMul = state.settings.sortDir === 'asc' ? 1 : -1;
    const getSortVal = (stock) => {
      const q = state.quotes.get(stock.symbol);
      if (!q) return null;
      if (sortBy === 'changePct') return Number.isFinite(q.changePct) ? q.changePct : null;
      if (sortBy === 'price') return q.price > 0 ? q.price : null;
      if (sortBy === 'volumeRatio') return q.volumeRatio !== null && Number.isFinite(q.volumeRatio) ? q.volumeRatio : null;
      return null;
    };

    return baseList
      .map((s, idx) => ({ s, idx, val: getSortVal(s) }))
      .sort((a, b) => {
        if (a.val === null && b.val === null) return a.idx - b.idx;
        if (a.val === null) return 1;
        if (b.val === null) return -1;
        if (a.val === b.val) return a.idx - b.idx;
        return (a.val - b.val) * dirMul;
      })
      .map((x) => x.s);
  }

  function formatVolumeRatio(q) {
    if (!q || q.volumeRatio === null || !Number.isFinite(q.volumeRatio)) {
      return { text: '--', cls: '' };
    }
    const v = q.volumeRatio;
    const cls = v >= 2.0 ? 'vr-high' : v >= 1.5 ? 'vr-mid' : '';
    return { text: v.toFixed(2), cls };
  }

  function getAllUniqueStocks() {
    const map = new Map();
    for (const cat of state.categories) {
      for (const s of cat.stocks) {
        if (!map.has(s.symbol)) map.set(s.symbol, s);
      }
    }
    return [...map.values()];
  }

  function formatDisplayCode(stock, quote) {
    if (quote && quote.code) return quote.code;
    const sym = stock.symbol || '';
    if (sym.startsWith('us')) return sym.slice(2).split('.')[0];
    return sym.slice(2);
  }

  function getMarketBadge(market) {
    return MARKET_LABELS[market] || { text: '股', cls: 'market-sh' };
  }

  function resolveEffectiveTextMode(s) {
    if (s.textContrast === 'light') return 'light';
    if (s.textContrast === 'dark') return 'dark';
    return s.theme === 'dark' ? 'light' : 'dark';
  }

  function getChartOptions() {
    return {
      colorScheme: state.settings.colorScheme,
      theme: state.settings.theme,
      textMode: resolveEffectiveTextMode(state.settings)
    };
  }

  function updateSortHeaderUI() {
    const sortBy = state.settings.sortBy || 'custom';
    const sortDir = state.settings.sortDir || 'desc';
    const labels = {
      changePct: '涨跌幅',
      price: '最新价',
      volumeRatio: '量比'
    };

    dom.listHeader.querySelectorAll('.col-sort').forEach((btn) => {
      const key = btn.dataset.sort;
      const isActive = key === sortBy;
      btn.classList.toggle('active', isActive);
      const arrow = btn.querySelector('.sort-arrow');
      if (arrow) {
        arrow.textContent = isActive ? (sortDir === 'desc' ? '↓' : '↑') : '';
      }
    });

    if (sortBy === 'custom') {
      dom.footerHint.textContent = '拖拽左侧分类排序 · 点击行看 K 线';
    } else {
      dom.footerHint.textContent = `按${labels[sortBy]}${sortDir === 'desc' ? '降序' : '升序'} · 再点表头恢复手动序`;
    }
  }

  function applySettingsToUI() {
    const s = state.settings;
    const textMode = resolveEffectiveTextMode(s);
    const isLowOpacity = s.bgOpacity < 0.58;
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.dataset.scheme = s.colorScheme;
    document.documentElement.dataset.textMode = textMode;
    document.documentElement.classList.toggle('low-opacity-root', isLowOpacity);
    document.documentElement.style.setProperty('--bg-alpha', String(s.bgOpacity));
    dom.appShell.classList.toggle('low-opacity', isLowOpacity);
    dom.appShell.classList.toggle('compact', Boolean(s.compactMode));
    dom.categorySidebar.classList.toggle('collapsed', Boolean(s.sidebarCollapsed));
    dom.btnToggleSidebar.classList.toggle('active', !s.sidebarCollapsed);

    dom.btnPin.classList.toggle('active', Boolean(s.alwaysOnTop));
    dom.btnHide.title = `隐藏到托盘 (${s.hotkey} 唤出)`;
    dom.footerHotkey.textContent = s.hotkey;
    dom.hotkeyInput.value = s.hotkey;

    const bgPct = Math.round(s.bgOpacity * 100);
    dom.bgOpacityRange.value = String(bgPct);
    dom.bgOpacityVal.textContent = `${bgPct}%`;

    const winPct = Math.round(s.windowOpacity * 100);
    dom.winOpacityRange.value = String(winPct);
    dom.winOpacityVal.textContent = `${winPct}%`;

    dom.btnThemeParchment.classList.toggle('active', s.theme !== 'dark');
    dom.btnThemeDark.classList.toggle('active', s.theme === 'dark');
    dom.btnTextDark.classList.toggle('active', textMode === 'dark');
    dom.btnTextLight.classList.toggle('active', textMode === 'light');
    dom.btnSchemeCn.classList.toggle('active', s.colorScheme === 'cn');
    dom.btnSchemeUs.classList.toggle('active', s.colorScheme === 'us');

    dom.refreshSelect.value = String(s.refreshIntervalMs);
    dom.chkHoverPreview.checked = Boolean(s.hoverPreview);
    dom.chkHoverAutoOpen.checked = Boolean(s.hoverAutoOpen);
    dom.chkCompactMode.checked = Boolean(s.compactMode);
    dom.chkSkipTaskbar.checked = Boolean(s.skipTaskbar);
    dom.chkAutoLaunch.checked = Boolean(s.autoLaunch);

    updateSortHeaderUI();
    miniChart.setOptions(getChartOptions());
    redrawAllSparklines();
  }

  async function persistCategories() {
    await bridge.saveConfig({
      categories: state.categories,
      activeCategoryId: state.activeCategoryId
    });
  }

  async function updateSettings(patch) {
    state.settings = { ...state.settings, ...patch };
    applySettingsToUI();
    const res = await bridge.updateSettings(patch);
    if (res && res.settings) {
      state.settings = { ...state.settings, ...res.settings };
      applySettingsToUI();
    }
    return res;
  }

  // ==================== Rendering ====================

  function clearCategoryDragClasses() {
    dom.categoryTabs
      .querySelectorAll('.cat-drag-over-top, .cat-drag-over-bottom, .cat-drop-stock, .cat-dragging')
      .forEach((el) => {
        el.classList.remove('cat-drag-over-top', 'cat-drag-over-bottom', 'cat-drop-stock', 'cat-dragging');
      });
  }

  async function reorderCategory(fromId, toId, insertAfter) {
    if (!fromId || !toId || fromId === toId) return;
    const fromIdx = state.categories.findIndex((c) => c.id === fromId);
    if (fromIdx < 0) return;

    const [moved] = state.categories.splice(fromIdx, 1);
    let targetIdx = state.categories.findIndex((c) => c.id === toId);
    if (targetIdx < 0) {
      state.categories.push(moved);
    } else {
      if (insertAfter) targetIdx += 1;
      state.categories.splice(targetIdx, 0, moved);
    }

    await persistCategories();
    renderCategories();
  }

  function renderCategories() {
    dom.categoryTabs.innerHTML = '';

    const totalUnique = getAllUniqueStocks().length;
    const allBtn = document.createElement('button');
    allBtn.className = `cat-tab${state.activeCategoryId === '__all__' ? ' active' : ''}`;
    allBtn.innerHTML = `<span class="cat-name">全部</span><span class="cat-count">${totalUnique}</span>`;
    allBtn.title = `全部 (${totalUnique})`;
    allBtn.addEventListener('click', () => switchCategory('__all__'));
    dom.categoryTabs.appendChild(allBtn);

    state.categories.forEach((cat, index) => {
      const btn = document.createElement('button');
      btn.className = `cat-tab${state.activeCategoryId === cat.id ? ' active' : ''}`;
      btn.dataset.catId = cat.id;
      btn.draggable = true;
      btn.title = `${cat.name} (${cat.stocks.length}) — 拖拽调整顺序，双击重命名，右键管理`;
      btn.innerHTML = `<span class="cat-name">${escapeHtml(cat.name)}</span><span class="cat-count">${cat.stocks.length}</span>`;

      btn.addEventListener('click', () => switchCategory(cat.id));
      btn.addEventListener('dblclick', () => openCategoryModal('rename', cat));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openCategoryContextMenu(e.clientX, e.clientY, cat, index);
      });

      // Drag-and-drop category reordering + dropping a stock onto a category to move it
      btn.addEventListener('dragstart', (e) => {
        state.dragCategoryId = cat.id;
        state.dragSymbol = null;
        btn.classList.add('cat-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `cat:${cat.id}`);
      });

      btn.addEventListener('dragend', () => {
        state.dragCategoryId = null;
        clearCategoryDragClasses();
      });

      btn.addEventListener('dragover', (e) => {
        if (state.dragCategoryId && state.dragCategoryId !== cat.id) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const rect = btn.getBoundingClientRect();
          const isBottom = e.clientY > rect.top + rect.height / 2;
          btn.classList.toggle('cat-drag-over-top', !isBottom);
          btn.classList.toggle('cat-drag-over-bottom', isBottom);
        } else if (state.dragSymbol && cat.id !== state.activeCategoryId) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          btn.classList.add('cat-drop-stock');
        }
      });

      btn.addEventListener('dragleave', () => {
        btn.classList.remove('cat-drag-over-top', 'cat-drag-over-bottom', 'cat-drop-stock');
      });

      btn.addEventListener('drop', (e) => {
        e.preventDefault();
        if (state.dragCategoryId && state.dragCategoryId !== cat.id) {
          const rect = btn.getBoundingClientRect();
          const insertAfter = e.clientY > rect.top + rect.height / 2;
          const fromId = state.dragCategoryId;
          state.dragCategoryId = null;
          clearCategoryDragClasses();
          reorderCategory(fromId, cat.id, insertAfter);
        } else if (state.dragSymbol) {
          const draggedSym = state.dragSymbol;
          state.dragSymbol = null;
          clearCategoryDragClasses();
          const stockObj = getVisibleStocks().find((s) => s.symbol === draggedSym);
          if (stockObj && cat.id !== state.activeCategoryId) {
            moveOrCopyStock(stockObj, cat.id, state.activeCategoryId !== '__all__');
          }
        }
      });

      dom.categoryTabs.appendChild(btn);
    });
  }

  function switchCategory(catId) {
    if (state.activeCategoryId === catId) return;
    state.activeCategoryId = catId;
    persistCategories();
    renderCategories();
    renderStockList();
    refreshQuotes();
    refreshVisibleSparklines(false);
  }

  function renderStockList() {
    const stocks = getVisibleStocks();
    dom.stockList.innerHTML = '';

    if (stocks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = `
        <div>当前分类暂无关注股票</div>
        <button class="mini-btn mini-btn-primary" id="btnEmptyAdd">+ 搜索添加股票</button>
      `;
      dom.stockList.appendChild(empty);
      empty.querySelector('#btnEmptyAdd').addEventListener('click', () => toggleSearchPanel(true));
      return;
    }

    const canReorderRows = state.activeCategoryId !== '__all__' && (state.settings.sortBy || 'custom') === 'custom';

    stocks.forEach((stock) => {
      const quote = state.quotes.get(stock.symbol);
      const badge = getMarketBadge(stock.market || (quote && quote.market));
      const row = document.createElement('div');
      const isSelected = state.drawerOpen && state.selectedStock && state.selectedStock.symbol === stock.symbol;
      row.className = `stock-row${isSelected ? ' selected' : ''}`;
      row.dataset.symbol = stock.symbol;
      row.draggable = true;

      const nameText = (quote && quote.name) || stock.name || stock.symbol;
      const codeText = formatDisplayCode(stock, quote);
      const vr = formatVolumeRatio(quote);
      const priceText = quote && quote.price > 0 ? formatPrice(quote.price) : '--';
      const pctVal = quote ? quote.changePct : null;
      const pctText =
        pctVal === null || !Number.isFinite(pctVal)
          ? '--'
          : `${pctVal > 0 ? '+' : ''}${pctVal.toFixed(2)}%`;

      const dir = !quote || quote.change === 0 ? 'flat' : quote.change > 0 ? 'up' : 'down';

      row.innerHTML = `
        <div class="stock-info">
          <div class="stock-name" title="${escapeHtml(nameText)} (${escapeHtml(codeText)})">${escapeHtml(nameText)}</div>
          <div class="stock-meta">
            <span class="market-badge ${badge.cls}">${badge.text}</span>
            <span class="stock-code-text">${escapeHtml(codeText)}</span>
          </div>
        </div>
        <div class="spark-cell">
          <canvas class="spark-canvas" data-spark-symbol="${escapeHtml(stock.symbol)}"></canvas>
        </div>
        <div class="stock-volratio ${vr.cls}" title="量比">${vr.text}</div>
        <div class="stock-price val-${dir}">${priceText}</div>
        <div class="stock-pct-wrap">
          <span class="stock-pct pill-${dir}">${pctText}</span>
        </div>
      `;

      row.addEventListener('click', () => {
        if (state.drawerOpen && state.selectedStock && state.selectedStock.symbol === stock.symbol) {
          closeKlineDrawer();
        } else {
          openKlineDrawer(stock);
        }
      });

      row.addEventListener('mouseenter', () => {
        if (!state.settings.hoverPreview && !state.settings.hoverAutoOpen) return;
        if (!state.drawerOpen && !state.settings.hoverAutoOpen) return;
        if (state.selectedStock && state.selectedStock.symbol === stock.symbol && state.drawerOpen) return;

        if (hoverTimer) clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          openKlineDrawer(stock, { fromHover: true });
        }, 260);
      });

      row.addEventListener('mouseleave', () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openStockContextMenu(e.clientX, e.clientY, stock);
      });

      row.addEventListener('dragstart', (e) => {
        state.dragSymbol = stock.symbol;
        state.dragCategoryId = null;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `stock:${stock.symbol}`);
      });
      row.addEventListener('dragend', () => {
        state.dragSymbol = null;
        row.classList.remove('dragging');
        dom.stockList.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
        clearCategoryDragClasses();
      });

      if (canReorderRows) {
        row.addEventListener('dragover', (e) => {
          if (state.dragSymbol && state.dragSymbol !== stock.symbol) {
            e.preventDefault();
            row.classList.add('drag-over');
          }
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drag-over');
        });
        row.addEventListener('drop', (e) => {
          if (state.dragSymbol && state.dragSymbol !== stock.symbol) {
            e.preventDefault();
            row.classList.remove('drag-over');
            reorderStockInActiveCategory(state.dragSymbol, stock.symbol);
          }
        });
      }

      dom.stockList.appendChild(row);

      const canvas = row.querySelector('.spark-canvas');
      const cached = state.intradayCache.get(stock.symbol);
      drawSparkline(canvas, cached ? cached.data : null, quote, getChartOptions());
    });
  }

  function updateStockRowsInPlace() {
    const stocks = getVisibleStocks();
    const rows = dom.stockList.querySelectorAll('.stock-row');
    if (rows.length !== stocks.length) {
      renderStockList();
      return;
    }

    for (let i = 0; i < stocks.length; i++) {
      const stock = stocks[i];
      const row = rows[i];
      if (row.dataset.symbol !== stock.symbol) {
        renderStockList();
        return;
      }

      const quote = state.quotes.get(stock.symbol);
      const nameText = (quote && quote.name) || stock.name || stock.symbol;
      const codeText = formatDisplayCode(stock, quote);
      const vr = formatVolumeRatio(quote);
      const priceText = quote && quote.price > 0 ? formatPrice(quote.price) : '--';
      const pctVal = quote ? quote.changePct : null;
      const pctText =
        pctVal === null || !Number.isFinite(pctVal)
          ? '--'
          : `${pctVal > 0 ? '+' : ''}${pctVal.toFixed(2)}%`;
      const dir = !quote || quote.change === 0 ? 'flat' : quote.change > 0 ? 'up' : 'down';

      const nameEl = row.querySelector('.stock-name');
      const codeEl = row.querySelector('.stock-code-text');
      const vrEl = row.querySelector('.stock-volratio');
      const priceEl = row.querySelector('.stock-price');
      const pctEl = row.querySelector('.stock-pct');

      if (nameEl) {
        nameEl.textContent = nameText;
        nameEl.title = `${nameText} (${codeText})`;
      }
      if (codeEl) codeEl.textContent = codeText;
      if (vrEl) {
        vrEl.textContent = vr.text;
        vrEl.className = `stock-volratio ${vr.cls}`;
      }
      if (priceEl) {
        priceEl.textContent = priceText;
        priceEl.className = `stock-price val-${dir}`;
      }
      if (pctEl) {
        pctEl.textContent = pctText;
        pctEl.className = `stock-pct pill-${dir}`;
      }

      const canvas = row.querySelector('.spark-canvas');
      if (canvas) {
        const cached = state.intradayCache.get(stock.symbol);
        drawSparkline(canvas, cached ? cached.data : null, quote, getChartOptions());
      }
    }
  }

  function redrawAllSparklines() {
    const canvases = dom.stockList.querySelectorAll('.spark-canvas');
    canvases.forEach((canvas) => {
      const symbol = canvas.dataset.sparkSymbol;
      const cached = state.intradayCache.get(symbol);
      const quote = state.quotes.get(symbol);
      drawSparkline(canvas, cached ? cached.data : null, quote, getChartOptions());
    });
  }

  // ==================== K-Line Drawer ====================

  async function openKlineDrawer(stock, opts = {}) {
    const wasOpen = state.drawerOpen;
    state.selectedStock = stock;
    state.drawerOpen = true;
    dom.klineDrawer.classList.remove('hidden');

    if (!wasOpen) {
      // Always expand the window height by the drawer height so clicked stocks stay uncovered
      const drawerH = dom.klineDrawer.offsetHeight || 212;
      await bridge.expandForDrawer(drawerH);
    }

    updateRowSelectedState();
    const activeRow = dom.stockList.querySelector(
      `.stock-row[data-symbol="${CSS.escape(stock.symbol)}"]`
    );
    if (activeRow) {
      activeRow.scrollIntoView({ block: 'nearest' });
    }
    updateKlineHeader();
    loadChartForSelected(false);
    if (!opts.fromHover) {
      closePopovers();
    }
  }

  function closeKlineDrawer() {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    dom.klineDrawer.classList.add('hidden');
    updateRowSelectedState();
    bridge.restoreFromDrawer();
  }

  function updateRowSelectedState() {
    dom.stockList.querySelectorAll('.stock-row').forEach((row) => {
      const active =
        state.drawerOpen &&
        state.selectedStock &&
        row.dataset.symbol === state.selectedStock.symbol;
      row.classList.toggle('selected', Boolean(active));
    });
  }

  function updateKlineHeader() {
    if (!state.selectedStock) return;
    const stock = state.selectedStock;
    const quote = state.quotes.get(stock.symbol);
    const badge = getMarketBadge(stock.market || (quote && quote.market));

    dom.klineMarketBadge.textContent = badge.text;
    dom.klineMarketBadge.className = `market-badge ${badge.cls}`;
    dom.klineName.textContent = (quote && quote.name) || stock.name || stock.symbol;
    dom.klineCode.textContent = formatDisplayCode(stock, quote);

    const dir = !quote || quote.change === 0 ? 'flat' : quote.change > 0 ? 'up' : 'down';
    dom.klinePrice.textContent = quote && quote.price > 0 ? formatPrice(quote.price) : '--';
    dom.klinePrice.className = `kline-price val-${dir}`;

    if (quote && Number.isFinite(quote.changePct)) {
      const sign = quote.changePct > 0 ? '+' : '';
      dom.klineChange.textContent = `${sign}${quote.changePct.toFixed(2)}%`;
      dom.klineChange.className = `kline-change val-${dir}`;
    } else {
      dom.klineChange.textContent = '--';
      dom.klineChange.className = 'kline-change val-flat';
    }

    dom.klinePeriodTabs.querySelectorAll('.period-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.period === state.chartPeriod);
    });

    renderKlineStats(null);
  }

  function renderKlineStats(hoverInfo) {
    if (!state.selectedStock) return;
    const quote = state.quotes.get(state.selectedStock.symbol);

    if (hoverInfo) {
      if (hoverInfo.mode === 'minute') {
        const sign = hoverInfo.pct > 0 ? '+' : '';
        dom.klineStats.innerHTML =
          `<span>时间 ${hoverInfo.time}</span>` +
          `<span>价 ${formatPrice(hoverInfo.price)}</span>` +
          `<span>均 ${formatPrice(hoverInfo.avg)}</span>` +
          `<span>幅 ${sign}${hoverInfo.pct.toFixed(2)}%</span>` +
          `<span>量 ${formatVolume(hoverInfo.volume)}</span>`;
      } else {
        const sign = hoverInfo.pct > 0 ? '+' : '';
        dom.klineStats.innerHTML =
          `<span>${hoverInfo.date.slice(2)}</span>` +
          `<span>开 ${formatPrice(hoverInfo.open)}</span>` +
          `<span>高 ${formatPrice(hoverInfo.high)}</span>` +
          `<span>低 ${formatPrice(hoverInfo.low)}</span>` +
          `<span>收 ${formatPrice(hoverInfo.close)} (${sign}${hoverInfo.pct.toFixed(2)}%)</span>`;
      }
      return;
    }

    if (!quote) {
      dom.klineStats.innerHTML = '<span>开 --</span><span>高 --</span><span>低 --</span><span>量 --</span>';
      return;
    }

    const vr = formatVolumeRatio(quote);
    dom.klineStats.innerHTML =
      `<span>开 ${formatPrice(quote.open)}</span>` +
      `<span>高 ${formatPrice(quote.high)}</span>` +
      `<span>低 ${formatPrice(quote.low)}</span>` +
      `<span>量比 ${vr.text}</span>` +
      `<span>量 ${formatVolume(quote.volume)}</span>`;
  }

  async function loadChartForSelected(force = false) {
    if (!state.drawerOpen || !state.selectedStock) return;
    const stock = state.selectedStock;
    const period = state.chartPeriod;
    const quote = state.quotes.get(stock.symbol);
    const fullCode = (quote && quote.fullCode) || stock.fullCode || stock.symbol;
    const seq = ++chartRequestSeq;

    if (period === 'minute') {
      const cached = state.intradayCache.get(stock.symbol);
      const isFresh = cached && (Date.now() - cached.ts < 45000);
      if (cached && cached.data) {
        miniChart.setData('minute', cached.data, quote, getChartOptions());
      }
      if (!force && isFresh) return;

      if (!cached) dom.klineLoading.classList.remove('hidden');
      try {
        const data = await bridge.getIntraday(stock.symbol, fullCode);
        if (data && Array.isArray(data.points) && data.points.length >= 2) {
          state.intradayCache.set(stock.symbol, { ts: Date.now(), data });
          if (seq === chartRequestSeq && state.drawerOpen && state.selectedStock.symbol === stock.symbol) {
            miniChart.setData('minute', data, state.quotes.get(stock.symbol), getChartOptions());
          }
          redrawAllSparklines();
        } else if (!cached && seq === chartRequestSeq && state.drawerOpen && state.selectedStock.symbol === stock.symbol) {
          miniChart.setData('minute', data, state.quotes.get(stock.symbol), getChartOptions());
        }
      } catch (err) {
        console.error('[Intraday]', err);
      } finally {
        if (seq === chartRequestSeq) dom.klineLoading.classList.add('hidden');
      }
    } else {
      const key = `${stock.symbol}:${period}`;
      const cached = state.klineCache.get(key);
      const isFresh = cached && (Date.now() - cached.ts < 120000);
      if (cached && cached.data) {
        miniChart.setData(period, cached.data, quote, getChartOptions());
      }
      if (!force && isFresh) return;

      if (!cached) dom.klineLoading.classList.remove('hidden');
      try {
        const data = await bridge.getKline(stock.symbol, fullCode, period, 120);
        state.klineCache.set(key, { ts: Date.now(), data });
        if (seq === chartRequestSeq && state.drawerOpen && state.selectedStock.symbol === stock.symbol) {
          miniChart.setData(period, data, state.quotes.get(stock.symbol), getChartOptions());
        }
      } catch (err) {
        console.error('[Kline]', err);
      } finally {
        if (seq === chartRequestSeq) dom.klineLoading.classList.add('hidden');
      }
    }
  }

  // ==================== Data Fetching ====================

  async function refreshQuotes(force = false) {
    const stocks = getAllUniqueStocks();
    if (stocks.length === 0) return;
    if (!force && !state.isWindowVisible) return;
    if (state.isFetchingQuotes) return;

    state.isFetchingQuotes = true;
    dom.syncDot.classList.remove('error');
    dom.syncDot.classList.add('syncing');

    try {
      const symbols = stocks.map((s) => s.symbol);
      const quotesObj = await bridge.getQuotes(symbols);
      let updatedAny = false;

      for (const [sym, q] of Object.entries(quotesObj || {})) {
        state.quotes.set(sym, q);
        updatedAny = true;
      }

      if (!updatedAny) {
        dom.syncDot.classList.add('error');
        return;
      }

      // Sync latest fullCode / names back into category definitions silently
      for (const cat of state.categories) {
        for (const s of cat.stocks) {
          const q = state.quotes.get(s.symbol);
          if (q) {
            if (q.fullCode && q.fullCode !== s.fullCode) s.fullCode = q.fullCode;
            if (q.name && !s.name) s.name = q.name;
          }
        }
      }

      const now = new Date();
      dom.updateTime.textContent = now.toTimeString().slice(0, 8);
      dom.updateTime.title = '点击立即刷新行情';
      updateStockRowsInPlace();
      if (state.drawerOpen) {
        updateKlineHeader();
      }
    } catch (err) {
      console.error('[Quotes]', err);
      dom.syncDot.classList.add('error');
    } finally {
      state.isFetchingQuotes = false;
      dom.syncDot.classList.remove('syncing');
    }
  }

  async function refreshVisibleSparklines(force = false) {
    if (!force && !state.isWindowVisible) return;
    const stocks = getVisibleStocks();
    const now = Date.now();
    const queue = stocks.filter((s) => {
      if (force) return true;
      const c = state.intradayCache.get(s.symbol);
      return !c || now - c.ts > 85000;
    });

    if (queue.length === 0) return;

    // Gentle concurrency (2) avoids tripping upstream WAF rate limits
    const concurrency = 2;
    let cursor = 0;

    async function worker() {
      while (cursor < queue.length) {
        const stock = queue[cursor++];
        const quote = state.quotes.get(stock.symbol);
        const fullCode = (quote && quote.fullCode) || stock.fullCode || stock.symbol;
        try {
          const data = await bridge.getIntraday(stock.symbol, fullCode);
          // Never overwrite an already-valid sparkline with empty data on transient error
          if (!data || !Array.isArray(data.points) || data.points.length < 2) {
            continue;
          }
          state.intradayCache.set(stock.symbol, { ts: Date.now(), data });
          const canvas = dom.stockList.querySelector(
            `.spark-canvas[data-spark-symbol="${CSS.escape(stock.symbol)}"]`
          );
          if (canvas) {
            drawSparkline(canvas, data, state.quotes.get(stock.symbol), getChartOptions());
          }
          if (
            state.drawerOpen &&
            state.chartPeriod === 'minute' &&
            state.selectedStock &&
            state.selectedStock.symbol === stock.symbol
          ) {
            miniChart.setData('minute', data, state.quotes.get(stock.symbol), getChartOptions());
          }
        } catch {
          // ignore individual sparkline fetch failure
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  }

  function startPolling() {
    if (quoteTimer) clearInterval(quoteTimer);
    if (intradayTimer) clearInterval(intradayTimer);

    quoteTimer = setInterval(() => {
      if (state.isWindowVisible) {
        refreshQuotes(false);
      }
    }, state.settings.refreshIntervalMs);

    intradayTimer = setInterval(() => {
      if (state.isWindowVisible) {
        refreshVisibleSparklines(true);
      }
    }, 90000);
  }

  // ==================== Stock & Category Operations ====================

  function ensureTargetCategory() {
    if (state.activeCategoryId !== '__all__') {
      const cat = getActiveCategory();
      if (cat) return cat;
    }
    return state.categories[0];
  }

  async function addStockToCurrentCategory(item) {
    const targetCat = ensureTargetCategory();
    if (!targetCat) return;

    if (targetCat.stocks.some((s) => s.symbol === item.symbol)) {
      showToast(`${item.name} 已在「${targetCat.name}」中`);
      return;
    }

    targetCat.stocks.unshift({
      symbol: item.symbol,
      fullCode: item.fullCode || item.symbol,
      name: item.name,
      market: item.market,
      type: item.type || 'GP'
    });

    await persistCategories();
    renderCategories();
    renderStockList();
    renderSearchResults();
    showToast(`已添加 ${item.name} 到「${targetCat.name}」`);

    await refreshQuotes();
    refreshVisibleSparklines(false);
  }

  async function removeStockFromActive(symbol) {
    if (state.activeCategoryId === '__all__') {
      for (const cat of state.categories) {
        cat.stocks = cat.stocks.filter((s) => s.symbol !== symbol);
      }
      showToast('已从全部分类移除');
    } else {
      const cat = getActiveCategory();
      if (!cat) return;
      cat.stocks = cat.stocks.filter((s) => s.symbol !== symbol);
      showToast(`已从「${cat.name}」移除`);
    }

    if (state.selectedStock && state.selectedStock.symbol === symbol) {
      closeKlineDrawer();
      state.selectedStock = null;
    }

    await persistCategories();
    renderCategories();
    renderStockList();
  }

  async function moveOrCopyStock(stock, targetCatId, isMove) {
    const targetCat = state.categories.find((c) => c.id === targetCatId);
    if (!targetCat) return;

    if (!targetCat.stocks.some((s) => s.symbol === stock.symbol)) {
      targetCat.stocks.push({ ...stock });
    }

    if (isMove && state.activeCategoryId !== '__all__' && state.activeCategoryId !== targetCatId) {
      const sourceCat = getActiveCategory();
      if (sourceCat) {
        sourceCat.stocks = sourceCat.stocks.filter((s) => s.symbol !== stock.symbol);
      }
    }

    await persistCategories();
    renderCategories();
    renderStockList();
    showToast(`${isMove ? '已移动' : '已复制'}到「${targetCat.name}」`);
  }

  async function pinStockToTop(symbol) {
    const cat = getActiveCategory();
    if (!cat) return;
    const idx = cat.stocks.findIndex((s) => s.symbol === symbol);
    if (idx <= 0) return;
    const [item] = cat.stocks.splice(idx, 1);
    cat.stocks.unshift(item);
    await persistCategories();
    renderStockList();
  }

  async function reorderStockInActiveCategory(fromSymbol, toSymbol) {
    const cat = getActiveCategory();
    if (!cat) return;
    const fromIdx = cat.stocks.findIndex((s) => s.symbol === fromSymbol);
    const toIdx = cat.stocks.findIndex((s) => s.symbol === toSymbol);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

    const [moved] = cat.stocks.splice(fromIdx, 1);
    cat.stocks.splice(toIdx, 0, moved);
    await persistCategories();
    renderStockList();
  }

  // ==================== Search ====================

  function toggleSearchPanel(forceOpen) {
    const shouldOpen = typeof forceOpen === 'boolean'
      ? forceOpen
      : dom.searchPanel.classList.contains('hidden');

    if (shouldOpen) {
      closePopovers();
      dom.searchPanel.classList.remove('hidden');
      dom.btnAddStock.classList.add('active');
      dom.searchInput.focus();
      dom.searchInput.select();
    } else {
      dom.searchPanel.classList.add('hidden');
      dom.searchResults.classList.add('hidden');
      dom.btnAddStock.classList.remove('active');
      dom.searchInput.value = '';
      state.searchResults = [];
      state.searchHighlightIdx = -1;
    }
  }

  function renderSearchResults() {
    const q = dom.searchInput.value.trim();
    if (!q) {
      dom.searchResults.classList.add('hidden');
      return;
    }

    dom.searchResults.classList.remove('hidden');
    if (state.searchResults.length === 0) {
      dom.searchResults.innerHTML = '<div class="search-empty">未找到匹配股票，可尝试输入代码或拼音</div>';
      return;
    }

    const targetCat = ensureTargetCategory();
    const existing = new Set((targetCat ? targetCat.stocks : []).map((s) => s.symbol));

    dom.searchResults.innerHTML = '';
    state.searchResults.forEach((item, idx) => {
      const badge = getMarketBadge(item.market);
      const isAdded = existing.has(item.symbol);
      const el = document.createElement('div');
      el.className = `search-item${idx === state.searchHighlightIdx ? ' highlighted' : ''}`;
      el.innerHTML = `
        <div class="search-item-main">
          <span class="market-badge ${badge.cls}">${badge.text}</span>
          <span class="search-item-name">${escapeHtml(item.name)}</span>
          <span class="search-item-code">${escapeHtml(item.displayCode)}</span>
        </div>
        <span class="search-add-tag${isAdded ? ' added' : ''}">${isAdded ? '已添加' : '+ 添加'}</span>
      `;
      el.addEventListener('click', () => {
        if (!isAdded) {
          addStockToCurrentCategory(item);
        }
      });
      dom.searchResults.appendChild(el);
    });
  }

  // ==================== Context Menus & Modal ====================

  function hideContextMenu() {
    dom.contextMenu.classList.add('hidden');
    dom.contextMenu.innerHTML = '';
  }

  function positionContextMenu(anchorX, anchorY) {
    const menuW = dom.contextMenu.offsetWidth || 160;
    const menuH = dom.contextMenu.offsetHeight || 160;
    const left = Math.min(anchorX, window.innerWidth - menuW - 6);
    const top = Math.min(anchorY, window.innerHeight - menuH - 6);
    dom.contextMenu.style.left = `${Math.max(6, left)}px`;
    dom.contextMenu.style.top = `${Math.max(6, top)}px`;
  }

  function showContextMenu(x, y, items) {
    closePopovers();
    dom.contextMenu.innerHTML = '';

    items.forEach((item) => {
      if (item.type === 'divider') {
        const div = document.createElement('div');
        div.className = 'ctx-divider';
        dom.contextMenu.appendChild(div);
        return;
      }
      if (item.type === 'label') {
        const lbl = document.createElement('div');
        lbl.className = 'ctx-label';
        lbl.textContent = item.label;
        dom.contextMenu.appendChild(lbl);
        return;
      }
      if (item.type === 'group') {
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'ctx-item';
        const labelSpan = document.createElement('span');
        labelSpan.textContent = item.label;
        const caret = document.createElement('span');
        caret.className = 'ctx-caret';
        caret.textContent = '▸';
        toggleBtn.appendChild(labelSpan);
        toggleBtn.appendChild(caret);

        const subList = document.createElement('div');
        subList.className = 'ctx-sublist hidden';
        (item.children || []).forEach((child) => {
          const cBtn = document.createElement('button');
          cBtn.className = 'ctx-item';
          cBtn.textContent = child.label;
          cBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            hideContextMenu();
            child.action();
          });
          subList.appendChild(cBtn);
        });

        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const willOpen = subList.classList.contains('hidden');
          dom.contextMenu.querySelectorAll('.ctx-sublist').forEach((el) => el.classList.add('hidden'));
          dom.contextMenu.querySelectorAll('.ctx-caret').forEach((el) => { el.textContent = '▸'; });
          if (willOpen) {
            subList.classList.remove('hidden');
            caret.textContent = '▾';
          }
          positionContextMenu(x, y);
        });

        dom.contextMenu.appendChild(toggleBtn);
        dom.contextMenu.appendChild(subList);
        return;
      }

      const btn = document.createElement('button');
      btn.className = `ctx-item${item.danger ? ' danger' : ''}`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        hideContextMenu();
        item.action();
      });
      dom.contextMenu.appendChild(btn);
    });

    dom.contextMenu.classList.remove('hidden');
    positionContextMenu(x, y);
  }

  function openStockContextMenu(x, y, stock) {
    const activeCat = getActiveCategory();
    const isAllView = state.activeCategoryId === '__all__';
    const items = [
      { label: '查看分时 / K线', action: () => openKlineDrawer(stock) }
    ];

    if (!isAllView) {
      items.push({ label: '置顶到列表首位', action: () => pinStockToTop(stock.symbol) });
    }

    // Keep remove action directly visible near the top regardless of how many categories exist
    items.push({
      label: isAllView
        ? '从全部分类彻底移除'
        : `从「${activeCat ? activeCat.name : '当前分类'}」移除`,
      danger: true,
      action: () => removeStockFromActive(stock.symbol)
    });

    const otherCats = state.categories.filter((c) => c.id !== state.activeCategoryId);
    if (otherCats.length > 0) {
      items.push({ type: 'divider' });
      items.push({
        type: 'group',
        label: isAllView ? `添加到分类 (${otherCats.length})` : `移动到分类 (${otherCats.length})`,
        children: otherCats.map((cat) => ({
          label: `→ ${cat.name}`,
          action: () => moveOrCopyStock(stock, cat.id, !isAllView)
        }))
      });

      if (!isAllView) {
        items.push({
          type: 'group',
          label: `复制到分类 (${otherCats.length})`,
          children: otherCats.map((cat) => ({
            label: `+ ${cat.name}`,
            action: () => moveOrCopyStock(stock, cat.id, false)
          }))
        });
      }
    }

    showContextMenu(x, y, items);
  }

  function openCategoryContextMenu(x, y, cat, index) {
    const items = [
      { label: '重命名分类', action: () => openCategoryModal('rename', cat) }
    ];

    if (index > 0) {
      items.push({
        label: '上移分类',
        action: async () => {
          const [c] = state.categories.splice(index, 1);
          state.categories.splice(index - 1, 0, c);
          await persistCategories();
          renderCategories();
        }
      });
    }
    if (index < state.categories.length - 1) {
      items.push({
        label: '下移分类',
        action: async () => {
          const [c] = state.categories.splice(index, 1);
          state.categories.splice(index + 1, 0, c);
          await persistCategories();
          renderCategories();
        }
      });
    }

    if (state.categories.length > 1) {
      items.push({ type: 'divider' });
      items.push({
        label: `删除「${cat.name}」`,
        danger: true,
        action: async () => {
          state.categories = state.categories.filter((c) => c.id !== cat.id);
          if (state.activeCategoryId === cat.id) {
            state.activeCategoryId = state.categories[0].id;
          }
          await persistCategories();
          renderCategories();
          renderStockList();
          showToast(`已删除分类「${cat.name}」`);
        }
      });
    }

    showContextMenu(x, y, items);
  }

  function openCategoryModal(mode, category = null) {
    closePopovers();
    hideContextMenu();
    state.modalState = { mode, category };
    dom.modalTitle.textContent = mode === 'rename' ? '重命名分类' : '新建股票分类';
    dom.modalInput.value = mode === 'rename' && category ? category.name : '';
    dom.modalError.classList.add('hidden');
    dom.modalBackdrop.classList.remove('hidden');
    dom.modalInput.focus();
    dom.modalInput.select();
  }

  function closeCategoryModal() {
    state.modalState = null;
    dom.modalBackdrop.classList.add('hidden');
  }

  async function confirmCategoryModal() {
    if (!state.modalState) return;
    const name = dom.modalInput.value.trim();
    if (!name) {
      dom.modalError.textContent = '分类名称不能为空';
      dom.modalError.classList.remove('hidden');
      return;
    }

    const { mode, category } = state.modalState;
    if (mode === 'rename' && category) {
      category.name = name;
      await persistCategories();
      renderCategories();
      showToast(`分类已更名为「${name}」`);
    } else {
      const id = `cat_${Date.now()}`;
      state.categories.push({ id, name, stocks: [] });
      state.activeCategoryId = id;
      await persistCategories();
      renderCategories();
      renderStockList();
      showToast(`已创建分类「${name}」`);
    }
    closeCategoryModal();
  }

  // ==================== Popovers & Hotkey Recorder ====================

  function closePopovers() {
    state.activePopover = null;
    dom.opacityPopover.classList.add('hidden');
    dom.settingsPopover.classList.add('hidden');
    dom.btnOpacity.classList.remove('active');
    dom.btnSettings.classList.remove('active');
  }

  function togglePopover(name) {
    hideContextMenu();
    const isSame = state.activePopover === name;
    closePopovers();
    if (isSame) return;

    state.activePopover = name;
    if (name === 'opacity') {
      dom.opacityPopover.classList.remove('hidden');
      dom.btnOpacity.classList.add('active');
    } else if (name === 'settings') {
      dom.hotkeyError.classList.add('hidden');
      dom.settingsPopover.classList.remove('hidden');
      dom.btnSettings.classList.add('active');
    }
  }

  function keyEventToAccelerator(e) {
    const modifiers = [];
    if (e.ctrlKey) modifiers.push('CommandOrControl');
    if (e.altKey) modifiers.push('Alt');
    if (e.shiftKey) modifiers.push('Shift');

    const ignoreKeys = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS', 'Tab', 'Escape']);
    if (ignoreKeys.has(e.key)) return null;

    let mainKey = '';
    if (/^F([1-9]|1[0-2])$/.test(e.key)) {
      mainKey = e.key;
    } else if (/^Key([A-Z])$/.test(e.code)) {
      mainKey = e.code.slice(3);
    } else if (/^Digit([0-9])$/.test(e.code)) {
      mainKey = e.code.slice(5);
    } else if (e.code === 'Space') {
      mainKey = 'Space';
    } else if (e.code === 'Backquote') {
      mainKey = '`';
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      mainKey = e.key.replace('Arrow', '');
    } else {
      return null;
    }

    // Require at least one modifier unless function key F1-F12
    if (modifiers.length === 0 && !mainKey.startsWith('F')) {
      return null;
    }

    const displayMods = modifiers.map((m) => (m === 'CommandOrControl' ? 'Ctrl' : m));
    return [...displayMods, mainKey].join('+');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== Event Bindings ====================

  function bindUIEvents() {
    dom.btnToggleSidebar.addEventListener('click', () => {
      updateSettings({ sidebarCollapsed: !state.settings.sidebarCollapsed });
    });
    dom.btnAddStock.addEventListener('click', () => toggleSearchPanel());
    dom.btnCloseSearch.addEventListener('click', () => toggleSearchPanel(false));
    dom.btnOpacity.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('opacity');
    });
    dom.btnSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopover('settings');
    });
    dom.btnPin.addEventListener('click', () => {
      const next = !state.settings.alwaysOnTop;
      updateSettings({ alwaysOnTop: next });
      showToast(next ? '已开启窗口置顶' : '已取消窗口置顶');
    });
    dom.btnHide.addEventListener('click', () => {
      bridge.hideWindow();
    });
    dom.btnAddCategory.addEventListener('click', () => openCategoryModal('add'));

    // Column header sorting: click cycles desc -> asc -> custom
    dom.listHeader.addEventListener('click', (e) => {
      const btn = e.target.closest('.col-sort');
      if (!btn) return;
      const col = btn.dataset.sort;
      const curBy = state.settings.sortBy || 'custom';
      const curDir = state.settings.sortDir || 'desc';

      let nextBy = col;
      let nextDir = 'desc';
      if (curBy === col && curDir === 'desc') {
        nextDir = 'asc';
      } else if (curBy === col && curDir === 'asc') {
        nextBy = 'custom';
        nextDir = 'desc';
      }

      updateSettings({ sortBy: nextBy, sortDir: nextDir });
      renderStockList();
    });

    // Search input
    dom.searchInput.addEventListener('input', () => {
      const kw = dom.searchInput.value.trim();
      if (searchDebounce) clearTimeout(searchDebounce);
      if (!kw) {
        state.searchResults = [];
        dom.searchResults.classList.add('hidden');
        return;
      }
      searchDebounce = setTimeout(async () => {
        try {
          const items = await bridge.searchStocks(kw);
          state.searchResults = items || [];
          state.searchHighlightIdx = state.searchResults.length > 0 ? 0 : -1;
          renderSearchResults();
        } catch (err) {
          console.error('[Search]', err);
        }
      }, 220);
    });

    dom.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        toggleSearchPanel(false);
        return;
      }
      if (state.searchResults.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.searchHighlightIdx = (state.searchHighlightIdx + 1) % state.searchResults.length;
        renderSearchResults();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.searchHighlightIdx =
          (state.searchHighlightIdx - 1 + state.searchResults.length) % state.searchResults.length;
        renderSearchResults();
      } else if (e.key === 'Enter' && state.searchHighlightIdx >= 0) {
        e.preventDefault();
        addStockToCurrentCategory(state.searchResults[state.searchHighlightIdx]);
      }
    });

    // K-Line drawer controls
    dom.btnCloseKline.addEventListener('click', () => closeKlineDrawer());
    dom.klinePeriodTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.period-btn');
      if (!btn) return;
      const period = btn.dataset.period;
      if (period === state.chartPeriod) return;
      state.chartPeriod = period;
      updateSettings({ chartPeriod: period });
      updateKlineHeader();
      loadChartForSelected(false);
    });

    // Opacity popover
    dom.bgOpacityRange.addEventListener('input', () => {
      const alpha = Number(dom.bgOpacityRange.value) / 100;
      const prevMode = document.documentElement.dataset.textMode;
      state.settings.bgOpacity = alpha;
      const nextMode = resolveEffectiveTextMode(state.settings);
      const isLow = alpha < 0.58;
      document.documentElement.style.setProperty('--bg-alpha', String(alpha));
      document.documentElement.dataset.textMode = nextMode;
      document.documentElement.classList.toggle('low-opacity-root', isLow);
      dom.appShell.classList.toggle('low-opacity', isLow);
      dom.bgOpacityVal.textContent = `${Math.round(alpha * 100)}%`;

      if (prevMode !== nextMode) {
        miniChart.setOptions(getChartOptions());
        redrawAllSparklines();
      }

      if (bgOpacitySaveTimer) clearTimeout(bgOpacitySaveTimer);
      bgOpacitySaveTimer = setTimeout(() => {
        bridge.updateSettings({ bgOpacity: alpha });
      }, 150);
    });

    dom.opacityPopover.querySelectorAll('[data-bg-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pct = Number(btn.dataset.bgPreset);
        updateSettings({ bgOpacity: pct / 100 });
      });
    });

    dom.winOpacityRange.addEventListener('input', () => {
      const val = Number(dom.winOpacityRange.value) / 100;
      state.settings.windowOpacity = val;
      dom.winOpacityVal.textContent = `${Math.round(val * 100)}%`;
      if (winOpacitySaveTimer) clearTimeout(winOpacitySaveTimer);
      winOpacitySaveTimer = setTimeout(() => {
        bridge.updateSettings({ windowOpacity: val });
      }, 80);
    });

    dom.btnThemeParchment.addEventListener('click', () =>
      updateSettings({ theme: 'parchment', textContrast: 'dark' })
    );
    dom.btnThemeDark.addEventListener('click', () =>
      updateSettings({ theme: 'dark', textContrast: 'light' })
    );
    dom.btnTextDark.addEventListener('click', () => updateSettings({ textContrast: 'dark' }));
    dom.btnTextLight.addEventListener('click', () => updateSettings({ textContrast: 'light' }));

    // Settings popover
    dom.hotkeyInput.addEventListener('focus', () => {
      dom.hotkeyInput.value = '请按下组合键...';
      dom.hotkeyError.classList.add('hidden');
    });

    dom.hotkeyInput.addEventListener('blur', () => {
      dom.hotkeyInput.value = state.settings.hotkey;
    });

    dom.hotkeyInput.addEventListener('keydown', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        dom.hotkeyInput.blur();
        return;
      }
      const acc = keyEventToAccelerator(e);
      if (!acc) return;

      const res = await updateSettings({ hotkey: acc });
      if (res && res.hotkeyResult && !res.hotkeyResult.ok) {
        dom.hotkeyError.textContent = res.hotkeyResult.error;
        dom.hotkeyError.classList.remove('hidden');
        dom.hotkeyInput.value = state.settings.hotkey;
      } else {
        dom.hotkeyError.classList.add('hidden');
        dom.hotkeyInput.blur();
        showToast(`全局快捷键已更新为 ${acc}`);
      }
    });

    dom.btnResetHotkey.addEventListener('click', async () => {
      const res = await updateSettings({ hotkey: 'Alt+Q' });
      if (res && res.hotkeyResult && !res.hotkeyResult.ok) {
        dom.hotkeyError.textContent = res.hotkeyResult.error;
        dom.hotkeyError.classList.remove('hidden');
      } else {
        dom.hotkeyError.classList.add('hidden');
        showToast('快捷键已恢复默认 Alt+Q');
      }
    });

    dom.btnSchemeCn.addEventListener('click', () => {
      updateSettings({ colorScheme: 'cn' });
      renderStockList();
      if (state.drawerOpen) miniChart.render();
    });

    dom.btnSchemeUs.addEventListener('click', () => {
      updateSettings({ colorScheme: 'us' });
      renderStockList();
      if (state.drawerOpen) miniChart.render();
    });

    dom.refreshSelect.addEventListener('change', () => {
      const ms = Number(dom.refreshSelect.value);
      updateSettings({ refreshIntervalMs: ms });
      startPolling();
      showToast(`刷新频率已设为 ${ms / 1000} 秒`);
    });

    dom.chkHoverPreview.addEventListener('change', () => {
      updateSettings({ hoverPreview: dom.chkHoverPreview.checked });
    });

    dom.chkHoverAutoOpen.addEventListener('change', () => {
      updateSettings({ hoverAutoOpen: dom.chkHoverAutoOpen.checked });
    });

    dom.chkCompactMode.addEventListener('change', () => {
      updateSettings({ compactMode: dom.chkCompactMode.checked });
      renderStockList();
    });

    dom.chkSkipTaskbar.addEventListener('change', () => {
      updateSettings({ skipTaskbar: dom.chkSkipTaskbar.checked });
    });

    dom.chkAutoLaunch.addEventListener('change', () => {
      updateSettings({ autoLaunch: dom.chkAutoLaunch.checked });
    });

    dom.btnRefreshNow.addEventListener('click', async () => {
      closePopovers();
      await refreshQuotes(true);
      await refreshVisibleSparklines(true);
      if (state.drawerOpen) await loadChartForSelected(true);
      showToast('行情已刷新');
    });

    // Click timestamp/dot in titlebar for quick manual refresh
    const manualRefresh = async (e) => {
      e.stopPropagation();
      await refreshQuotes(true);
      refreshVisibleSparklines(true);
      if (state.drawerOpen) loadChartForSelected(true);
      showToast('已刷新行情');
    };
    dom.updateTime.style.cursor = 'pointer';
    dom.updateTime.style.webkitAppRegion = 'no-drag';
    dom.updateTime.title = '点击立即刷新行情';
    dom.updateTime.addEventListener('click', manualRefresh);
    dom.syncDot.style.cursor = 'pointer';
    dom.syncDot.style.webkitAppRegion = 'no-drag';
    dom.syncDot.addEventListener('click', manualRefresh);

    dom.btnQuitApp.addEventListener('click', () => {
      bridge.quitApp();
    });

    // Modal
    dom.btnModalCancel.addEventListener('click', closeCategoryModal);
    dom.btnModalConfirm.addEventListener('click', confirmCategoryModal);
    dom.modalInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirmCategoryModal();
      if (e.key === 'Escape') closeCategoryModal();
    });

    // Global click & keyboard shortcuts inside window
    document.addEventListener('click', (e) => {
      if (!dom.opacityPopover.contains(e.target) && !dom.settingsPopover.contains(e.target)) {
        closePopovers();
      }
      if (!dom.contextMenu.contains(e.target)) {
        hideContextMenu();
      }
      if (!dom.searchPanel.contains(e.target)) {
        dom.searchResults.classList.add('hidden');
      }
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleSearchPanel(true);
      } else if (e.key === 'Escape') {
        if (!dom.modalBackdrop.classList.contains('hidden')) {
          closeCategoryModal();
        } else if (!dom.searchPanel.classList.contains('hidden')) {
          toggleSearchPanel(false);
        } else if (state.activePopover) {
          closePopovers();
        } else if (!dom.contextMenu.classList.contains('hidden')) {
          hideContextMenu();
        }
      }
    });

    // Push events from main process
    bridge.onSettingsUpdated((newSettings) => {
      state.settings = { ...state.settings, ...newSettings };
      applySettingsToUI();
    });

    bridge.onClickThroughChanged((enabled) => {
      dom.clickThroughNotice.classList.toggle('hidden', !enabled);
    });

    bridge.onVisibilityChanged((visible) => {
      state.isWindowVisible = Boolean(visible);
      if (state.isWindowVisible) {
        refreshQuotes(true);
        refreshVisibleSparklines(false);
        if (state.drawerOpen) loadChartForSelected(false);
      }
    });

    bridge.onSystemResume(() => {
      if (state.isWindowVisible) {
        refreshQuotes(true);
        refreshVisibleSparklines(true);
        if (state.drawerOpen) loadChartForSelected(true);
      }
    });

    window.addEventListener('online', () => {
      if (state.isWindowVisible) {
        refreshQuotes(true);
        refreshVisibleSparklines(true);
      }
    });

    // Custom frameless resize handles
    let activeResizeDir = null;
    let resizeRaf = 0;

    document.querySelectorAll('.resize-handle').forEach((handle) => {
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        activeResizeDir = handle.dataset.resize;
        handle.setPointerCapture(e.pointerId);
        bridge.startResize(activeResizeDir);
      });

      handle.addEventListener('pointermove', () => {
        if (!activeResizeDir || resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = 0;
          if (activeResizeDir) bridge.moveResize();
        });
      });

      const stopResize = (e) => {
        if (!activeResizeDir) return;
        activeResizeDir = null;
        if (resizeRaf) {
          cancelAnimationFrame(resizeRaf);
          resizeRaf = 0;
        }
        try {
          handle.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        bridge.endResize();
      };

      handle.addEventListener('pointerup', stopResize);
      handle.addEventListener('pointercancel', stopResize);
    });
  }

  // ==================== Bootstrap ====================

  async function init() {
    bindUIEvents();

    const cfg = await bridge.getConfig();
    state.categories = cfg.categories || [];
    state.activeCategoryId = cfg.activeCategoryId || (state.categories[0] && state.categories[0].id) || '__all__';
    state.settings = { ...state.settings, ...(cfg.settings || {}) };
    state.chartPeriod = state.settings.chartPeriod || 'minute';

    if (cfg.runtime && cfg.runtime.isClickThrough) {
      dom.clickThroughNotice.classList.remove('hidden');
    }

    applySettingsToUI();
    renderCategories();
    renderStockList();

    await refreshQuotes();
    refreshVisibleSparklines(false);
    startPolling();
  }

  init();
})();
