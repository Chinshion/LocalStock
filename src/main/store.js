const fs = require('fs');
const path = require('path');

const DEFAULT_CONFIG = {
  version: 4,
  categories: [
    {
      id: 'cat_watchlist',
      name: '自选',
      stocks: [
        { symbol: 'sh000001', fullCode: 'sh000001', name: '上证指数', market: 'sh', type: 'ZS' },
        { symbol: 'sh600519', fullCode: 'sh600519', name: '贵州茅台', market: 'sh', type: 'GP-A' },
        { symbol: 'hk00700', fullCode: 'hk00700', name: '腾讯控股', market: 'hk', type: 'GP' },
        { symbol: 'usAAPL', fullCode: 'usAAPL.OQ', name: '苹果', market: 'us', type: 'GP' },
        { symbol: 'usNVDA', fullCode: 'usNVDA.OQ', name: '英伟达', market: 'us', type: 'GP' }
      ]
    },
    {
      id: 'cat_ashare',
      name: 'A股',
      stocks: [
        { symbol: 'sz300750', fullCode: 'sz300750', name: '宁德时代', market: 'sz', type: 'GP-A' },
        { symbol: 'sz002594', fullCode: 'sz002594', name: '比亚迪', market: 'sz', type: 'GP-A' },
        { symbol: 'sh601318', fullCode: 'sh601318', name: '中国平安', market: 'sh', type: 'GP-A' }
      ]
    },
    {
      id: 'cat_global',
      name: '港美',
      stocks: [
        { symbol: 'hk01810', fullCode: 'hk01810', name: '小米集团-W', market: 'hk', type: 'GP' },
        { symbol: 'usTSLA', fullCode: 'usTSLA.OQ', name: '特斯拉', market: 'us', type: 'GP' },
        { symbol: 'usBABA', fullCode: 'usBABA.N', name: '阿里巴巴', market: 'us', type: 'GP' }
      ]
    }
  ],
  activeCategoryId: 'cat_watchlist',
  settings: {
    bgOpacity: 0.84,
    windowOpacity: 1.0,
    alwaysOnTop: true,
    hotkey: 'Alt+Q',
    refreshIntervalMs: 5000,
    colorScheme: 'cn', // 'cn' = 红涨绿跌, 'us' = 绿涨红跌
    hoverPreview: true,
    hoverAutoOpen: false,
    chartPeriod: 'minute', // 'minute' | 'day' | 'week' | 'month'
    compactMode: false,
    sidebarCollapsed: false,
    skipTaskbar: false,
    autoLaunch: false,
    theme: 'parchment', // 'parchment' | 'dark'
    textContrast: 'dark', // 'dark' | 'light'
    sortBy: 'custom', // 'custom' | 'changePct' | 'price' | 'volumeRatio'
    sortDir: 'desc' // 'desc' | 'asc'
  },
  windowBounds: {
    width: 456,
    height: 490,
    x: null,
    y: null
  }
};

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

class ConfigStore {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, 'localstock-config.json');
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        return this._normalize(parsed);
      }
    } catch (err) {
      console.error('[Store] Failed to read config, using defaults:', err.message);
    }
    const defaults = clone(DEFAULT_CONFIG);
    this._write(defaults);
    return defaults;
  }

  _normalize(raw) {
    const base = clone(DEFAULT_CONFIG);
    if (!raw || typeof raw !== 'object') return base;

    if (Array.isArray(raw.categories) && raw.categories.length > 0) {
      base.categories = raw.categories
        .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
        .map((c) => ({
          id: c.id,
          name: c.name.trim() || '未命名',
          stocks: Array.isArray(c.stocks)
            ? c.stocks
                .filter((s) => s && typeof s.symbol === 'string' && s.symbol.trim())
                .map((s) => ({
                  symbol: s.symbol.trim(),
                  fullCode: (s.fullCode || s.symbol).trim(),
                  name: (s.name || s.symbol).trim(),
                  market: (s.market || '').toLowerCase(),
                  type: s.type || 'GP'
                }))
            : []
        }));
      if (base.categories.length === 0) {
        base.categories = clone(DEFAULT_CONFIG.categories);
      }
    }

    if (
      raw.activeCategoryId === '__all__' ||
      base.categories.some((c) => c.id === raw.activeCategoryId)
    ) {
      base.activeCategoryId = raw.activeCategoryId;
    } else {
      base.activeCategoryId = base.categories[0].id;
    }

    if (raw.settings && typeof raw.settings === 'object') {
      const s = raw.settings;
      base.settings.bgOpacity = clamp(s.bgOpacity, 0.0, 1.0, base.settings.bgOpacity);
      base.settings.windowOpacity = clamp(s.windowOpacity, 0.25, 1.0, base.settings.windowOpacity);
      base.settings.alwaysOnTop = typeof s.alwaysOnTop === 'boolean' ? s.alwaysOnTop : base.settings.alwaysOnTop;
      base.settings.hotkey = typeof s.hotkey === 'string' && s.hotkey.trim() ? s.hotkey.trim() : base.settings.hotkey;
      base.settings.refreshIntervalMs = clamp(s.refreshIntervalMs, 2000, 60000, base.settings.refreshIntervalMs);
      base.settings.colorScheme = s.colorScheme === 'us' ? 'us' : 'cn';
      base.settings.hoverPreview = typeof s.hoverPreview === 'boolean' ? s.hoverPreview : base.settings.hoverPreview;
      base.settings.hoverAutoOpen = typeof s.hoverAutoOpen === 'boolean' ? s.hoverAutoOpen : base.settings.hoverAutoOpen;
      base.settings.chartPeriod = ['minute', 'day', 'week', 'month'].includes(s.chartPeriod)
        ? s.chartPeriod
        : base.settings.chartPeriod;
      base.settings.compactMode = typeof s.compactMode === 'boolean' ? s.compactMode : base.settings.compactMode;
      base.settings.sidebarCollapsed = typeof s.sidebarCollapsed === 'boolean' ? s.sidebarCollapsed : base.settings.sidebarCollapsed;
      base.settings.skipTaskbar = typeof s.skipTaskbar === 'boolean' ? s.skipTaskbar : base.settings.skipTaskbar;
      base.settings.autoLaunch = typeof s.autoLaunch === 'boolean' ? s.autoLaunch : base.settings.autoLaunch;
      if (!raw.version || raw.version < 2) {
        base.settings.theme = 'parchment';
      } else {
        base.settings.theme = s.theme === 'dark' ? 'dark' : 'parchment';
      }
      if (!raw.version || raw.version < 3 || s.textContrast === 'auto') {
        base.settings.textContrast = base.settings.theme === 'dark' ? 'light' : 'dark';
      } else {
        base.settings.textContrast = s.textContrast === 'light' ? 'light' : 'dark';
      }
      base.settings.sortBy = ['custom', 'changePct', 'price', 'volumeRatio'].includes(s.sortBy)
        ? s.sortBy
        : 'custom';
      base.settings.sortDir = s.sortDir === 'asc' ? 'asc' : 'desc';
    }

    if (raw.windowBounds && typeof raw.windowBounds === 'object') {
      let width = Math.round(clamp(raw.windowBounds.width, 280, 920, base.windowBounds.width));
      let x = typeof raw.windowBounds.x === 'number' && Number.isFinite(raw.windowBounds.x)
        ? Math.round(raw.windowBounds.x)
        : null;
      // One-time gentle widen when migrating from top-tab layout (< v4) to left-sidebar layout
      if ((!raw.version || raw.version < 4) && !base.settings.sidebarCollapsed && width < 436) {
        const delta = 446 - width;
        width = 446;
        if (x !== null) x = Math.max(0, x - delta);
      }
      base.windowBounds = {
        width,
        height: Math.round(clamp(raw.windowBounds.height, 180, 960, base.windowBounds.height)),
        x,
        y: typeof raw.windowBounds.y === 'number' && Number.isFinite(raw.windowBounds.y)
          ? Math.round(raw.windowBounds.y)
          : null
      };
    }

    return base;
  }

  _write(payload) {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[Store] Failed to save config:', err.message);
    }
  }

  getAll() {
    return clone(this.data);
  }

  saveState(partial) {
    const merged = this._normalize({
      ...this.data,
      ...partial,
      settings: partial.settings
        ? { ...this.data.settings, ...partial.settings }
        : this.data.settings,
      windowBounds: partial.windowBounds
        ? { ...this.data.windowBounds, ...partial.windowBounds }
        : this.data.windowBounds
    });
    this.data = merged;
    this._write(this.data);
    return clone(this.data);
  }

  updateSettings(partialSettings) {
    return this.saveState({
      settings: { ...this.data.settings, ...partialSettings }
    });
  }

  updateBounds(bounds) {
    return this.saveState({
      windowBounds: { ...this.data.windowBounds, ...bounds }
    });
  }
}

module.exports = { ConfigStore, DEFAULT_CONFIG };
