(function () {
  'use strict';

  const ACCENT_KEY = 'vocab-online.accent.v1';
  const NAME_KEY = 'vocab-online.name.v1';
  const SESSION_KEY = 'vocab-online.session.v1';
  const CLIENT_KEY = 'vocab-online.client.v1';
  const ACCENT_DEFAULT = '#111111';
  const ACCENT_PRESETS = [
    { name: '墨黑', value: '#111111' },
    { name: '靛蓝', value: '#4f46e5' },
    { name: '松绿', value: '#0f766e' },
    { name: '珊瑚', value: '#be123c' },
    { name: '琥珀', value: '#b45309' }
  ];
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MIN_SIZE = 5;
  const FALLBACK_COOLDOWNS = { match: 0, miss: 1500 };
  const FALLBACK_STICKER_LABELS = [
    '微笑', '大笑', '流泪', '大哭', '脸红', '眼泪汪汪', '飞吻', '呆呆',
    '墨镜', '惊讶', '问号', '挥手', '点赞', '思考', '鼓掌', '握手',
    '抱抱', '双手合十', '花', '舞动', '日', '月', '礼花', '爱心'
  ];

  const app = {
    version: '1.2.0',
    meta: null,
    bootHandled: false,
    homeDraft: null,
    homeMaxPlayers: 4,
    homeConnecting: false,
    view: 'home',
    room: null,
    you: null,
    session: null,
    connected: false,
    recovering: false,
    serverOffset: 0,
    myGame: null,
    spectatorGame: null,
    forceRebuild: false,
    pendingCreate: null,
    pendingJoin: null,
    reconnectAttempts: 0
  };

  let socket = null;
  let reconnectTimer = null;
  let busyButton = null;
  let toastTimer = null;
  let clockTimer = null;
  let leaving = false;
  let metaPromise = null;
  let pendingKick = null;

  const $ = function (id) { return document.getElementById(id); };

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }
  function formatNumber(n) {
    return Number(n || 0).toLocaleString('zh-CN');
  }
  function formatSeconds(ms) {
    return (Math.max(0, Number(ms) || 0) / 1000).toFixed(1);
  }
  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }
  function shuffleCopy(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }
  function cooldownMs(action) {
    const table = app.meta && app.meta.cooldowns;
    const value = Number(table && table[action]);
    if (Number.isFinite(value) && value >= 0) return value;
    return FALLBACK_COOLDOWNS[action] || 0;
  }
  function stickerList() {
    const source = app.meta && Array.isArray(app.meta.reactions) ? app.meta.reactions : [];
    if (source.length) {
      return source
        .filter(function (item) { return item && item.id; })
        .map(function (item) {
          const id = String(item.id);
          return {
            id: id,
            label: String(item.label || ('表情 ' + id)),
            src: item.src || ('/online/stickers/' + id + '.png')
          };
        });
    }
    return FALLBACK_STICKER_LABELS.map(function (label, index) {
      const id = String(index + 1).padStart(2, '0');
      return { id: id, label: label, src: '/online/stickers/' + id + '.png' };
    });
  }
  function stickerById(id) {
    return stickerList().find(function (item) { return item.id === String(id); }) || null;
  }
  function safeStoreGet(key) {
    try { return window.localStorage.getItem(key); } catch (err) { return null; }
  }
  function safeStoreSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (err) { /* ignore */ }
  }
  function safeStoreRemove(key) {
    try { window.localStorage.removeItem(key); } catch (err) { /* ignore */ }
  }
  function getClientId() {
    let id = safeStoreGet(CLIENT_KEY);
    if (id && /^[A-Za-z0-9_-]{8,64}$/.test(id)) return id;
    const bytes = new Uint8Array(12);
    let filled = false;
    try {
      window.crypto.getRandomValues(bytes);
      filled = true;
    } catch (err) { /* fallback below */ }
    if (!filled) {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    id = 'c_' + Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    safeStoreSet(CLIENT_KEY, id);
    return id;
  }
  function showToast(text, kind, ms) {
    const el = $('toast');
    if (!el) return;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    el.textContent = String(text || '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.className = 'toast';
    }, ms || (kind === 'err' ? 4500 : 3000));
  }
  function kickButtonFor(member) {
    if (!app.room || !app.you || app.you.id !== app.room.hostId) return null;
    if (!member || member.id === app.you.id) return null;
    const btn = createEl('button', 'kick-btn', '踢出');
    btn.type = 'button';
    btn.title = '踢出 ' + (member.name || '玩家');
    btn.setAttribute('aria-label', '踢出 ' + (member.name || '玩家'));
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      openKickConfirm(member.id);
    });
    return btn;
  }
  function openKickConfirm(memberId) {
    if (!app.room || !app.you || app.you.id !== app.room.hostId) return;
    const member = roomMembers(app.room).find(function (item) { return item.id === memberId; });
    if (!member || member.id === app.you.id) return;
    pendingKick = { id: member.id, name: member.name };
    const title = $('kickConfirmTitle');
    const text = $('kickConfirmText');
    if (title) title.textContent = '踢出「' + (member.name || '玩家') + '」？';
    if (text) {
      let body = '对方会被立即移出房间，且无法再重新加入这个房间。';
      if (app.room.phase === 'playing') {
        body = '如果剩余玩家不足 2 人，本局会立即结束并回到房间。' + body;
      } else if (app.room.phase === 'finished') {
        body = '当前这一局的结果会保留。' + body;
      }
      text.textContent = body;
    }
    closeStickerPicker();
    const btn = $('kickConfirmBtn');
    if (btn) btn.disabled = !app.connected;
    const overlay = $('kickConfirm');
    if (overlay) overlay.classList.add('show');
  }
  function closeKickConfirm() {
    pendingKick = null;
    const overlay = $('kickConfirm');
    if (overlay) overlay.classList.remove('show');
  }
  function confirmKick() {
    if (!pendingKick) {
      closeKickConfirm();
      return;
    }
    const targetId = pendingKick.id;
    if (!sendMessage({ type: 'kick', playerId: targetId })) {
      showToast('连接已断开，正在重连…', 'warn');
      return;
    }
    closeKickConfirm();
  }
  function setThemeMenu(open) {
    const menu = $('themeMenu');
    const button = $('btnTheme');
    if (!menu || !button) return;
    menu.hidden = !open;
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) renderThemeOptions();
  }
  function normalizeHexColor(value) {
    if (typeof value !== 'string') return null;
    let s = value.trim().toLowerCase();
    if (!s) return null;
    if (s.charAt(0) !== '#') s = '#' + s;
    if (/^#[0-9a-f]{3}$/.test(s)) {
      s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) + s.charAt(3) + s.charAt(3);
    }
    return /^#[0-9a-f]{6}$/.test(s) ? s : null;
  }
  function hexToRgb(hex) {
    const color = normalizeHexColor(hex) || ACCENT_DEFAULT;
    return {
      r: parseInt(color.slice(1, 3), 16),
      g: parseInt(color.slice(3, 5), 16),
      b: parseInt(color.slice(5, 7), 16)
    };
  }
  function luminanceOf(hex) {
    const rgb = hexToRgb(hex);
    const channel = function (value) {
      const v = value / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  }
  function currentAccentColor() {
    return normalizeHexColor(document.documentElement.dataset.accent) ||
      normalizeHexColor(safeStoreGet(ACCENT_KEY)) || ACCENT_DEFAULT;
  }
  function applyAccentColor(value, persist) {
    const color = normalizeHexColor(value) || ACCENT_DEFAULT;
    const rgb = hexToRgb(color);
    const ink = luminanceOf(color) > 0.58 ? '#111111' : '#ffffff';
    const root = document.documentElement;
    root.style.setProperty('--accent', color);
    root.style.setProperty('--on-accent', ink);
    root.style.setProperty('--accent-soft', 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', 0.10)');
    root.style.setProperty('--accent-ring', 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', 0.24)');
    root.dataset.accent = color;
    if (persist) safeStoreSet(ACCENT_KEY, color);
    return color;
  }
  function syncThemeOptions() {
    const current = currentAccentColor();
    const options = $('themeOptions');
    if (options) {
      Array.from(options.querySelectorAll('.theme-option')).forEach(function (btn) {
        const on = btn.dataset.color === current;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    const custom = $('accentCustom');
    if (custom) custom.value = current;
  }
  function renderThemeOptions() {
    const box = $('themeOptions');
    if (!box) return;
    clearNode(box);
    ACCENT_PRESETS.forEach(function (preset) {
      const btn = createEl('button', 'theme-option');
      btn.type = 'button';
      btn.dataset.color = preset.value;
      btn.setAttribute('role', 'menuitemradio');
      const swatch = createEl('span', 'theme-swatch');
      swatch.style.setProperty('--swatch', preset.value);
      btn.appendChild(swatch);
      btn.appendChild(createEl('span', 'theme-option-label', preset.name));
      btn.addEventListener('click', function () {
        applyAccentColor(preset.value, true);
        syncThemeOptions();
        setThemeMenu(false);
      });
      box.appendChild(btn);
    });
    syncThemeOptions();
  }
  function initTheme() {
    applyAccentColor(safeStoreGet(ACCENT_KEY) || ACCENT_DEFAULT, false);
    $('btnTheme').addEventListener('click', function () {
      setThemeMenu($('themeMenu').hidden);
    });
    $('accentCustom').addEventListener('input', function () {
      applyAccentColor(this.value, true);
      syncThemeOptions();
    });
    document.addEventListener('click', function (event) {
      const menu = $('themeMenu');
      if (menu.hidden) return;
      const target = event.target;
      if (target && target.closest && (target.closest('#themeMenu') || target.closest('#btnTheme'))) return;
      setThemeMenu(false);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (!$('themeMenu').hidden) setThemeMenu(false);
      closeStickerPicker();
      closeKickConfirm();
    });
  }

  function clearUrlRoom() {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState(null, '', url.pathname + (url.search ? url.search : ''));
    } catch (err) { /* ignore */ }
  }
  function setUrlRoom(code) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState(null, '', url.pathname + '?' + url.searchParams.toString());
    } catch (err) { /* ignore */ }
  }
  function roomParam() {
    try {
      return String(new URL(window.location.href).searchParams.get('room') || '').trim().toUpperCase();
    } catch (err) { return ''; }
  }
  function loadSession() {
    const raw = safeStoreGet(SESSION_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object') return null;
      if (!value.code || !value.playerId || !value.token) return null;
      return {
        code: String(value.code).toUpperCase(),
        playerId: String(value.playerId),
        token: String(value.token)
      };
    } catch (err) {
      return null;
    }
  }
  function saveSession(session) {
    safeStoreSet(SESSION_KEY, JSON.stringify(session));
  }
  function clearSession() {
    app.session = null;
    safeStoreRemove(SESSION_KEY);
  }
  function normalizeCode(value) {
    return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function generateRoomCode() {
    const bytes = new Uint8Array(5);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    return out;
  }
  function sanitizeName(value) {
    return String(value == null ? '' : value)
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 16);
  }
  function setHomeName(value) {
    const name = String(value == null ? '' : value);
    app.homeName = name;
    safeStoreSet(NAME_KEY, name);
  }
  function loadHomeName() {
    const stored = safeStoreGet(NAME_KEY);
    app.homeName = stored ? String(stored).slice(0, 16) : '';
    const input = $('homeName');
    if (input) input.value = app.homeName;
  }
  function showConnectionBanner(text) {
    const el = $('connectionBanner');
    if (!el) return;
    $('connectionBannerText').textContent = text || '连接断开，正在重连…';
    el.hidden = false;
  }
  function hideConnectionBanner() {
    const el = $('connectionBanner');
    if (el) el.hidden = true;
  }

  /* ---------------- Metadata and settings ---------------- */
  function findBank(id) {
    if (!app.meta || !Array.isArray(app.meta.banks)) return null;
    return app.meta.banks.find(function (b) { return b.id === id; }) || app.meta.banks[0];
  }
  function findScope(bank, id) {
    if (!bank || bank.kind !== 'textbook') return null;
    if (!id || id === 'all') return bank.scopes.all;
    const book = bank.scopes.books.find(function (b) { return b.id === id; });
    if (book) return book;
    for (const b of bank.scopes.books) {
      const unit = b.units.find(function (u) { return u.id === id; });
      if (unit) return unit;
    }
    return bank.scopes.all;
  }
  function getLevelRow(bank, level) {
    if (!bank) return null;
    return bank.levels.find(function (item) { return item.id === level; }) || bank.levels[bank.levels.length - 1];
  }
  function pairCountFor(bank, scopeId, level) {
    if (!bank) return 0;
    if (bank.kind === 'textbook') {
      const scope = findScope(bank, scopeId);
      return scope ? scope.pairCount : 0;
    }
    const row = getLevelRow(bank, level);
    return row ? row.pairCount : 0;
  }
  function adjustSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const bank = findBank(source.bankId) || (app.meta && app.meta.banks[0]);
    if (!bank) return { bankId: 'builtin', scopeId: 'all', level: '全部', size: 8 };
    const level = bank.kind === 'textbook'
      ? '全部'
      : (bank.levels.some(function (l) { return l.id === source.level; }) ? source.level : '全部');
    let scopeId = 'all';
    if (bank.kind === 'textbook') {
      const scope = findScope(bank, source.scopeId);
      scopeId = scope ? scope.id : 'all';
    }
    const count = pairCountFor(bank, scopeId, level);
    const validSizes = app.meta.sizes.filter(function (n) { return n <= count; });
    let size = Number(source.size);
    if (!validSizes.includes(size)) size = validSizes.length ? validSizes[validSizes.length - 1] : (app.meta.sizes[0] || 5);
    return { bankId: bank.id, scopeId: scopeId, level: level, size: size };
  }
  function defaultSettings() {
    const bank = app.meta && app.meta.banks ? app.meta.banks[0] : null;
    return adjustSettings({
      bankId: bank ? bank.id : 'builtin',
      scopeId: 'all',
      level: '全部',
      size: 8
    });
  }
  function createSelectOption(value, label) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    return option;
  }
  function createSettingsSelect(label, options, current, onChange, disabled) {
    const field = createEl('label', 'online-field');
    field.appendChild(createEl('span', 'field-label', label));
    const select = document.createElement('select');
    options.forEach(function (item) {
      select.appendChild(createSelectOption(item.value, item.label));
    });
    select.value = current;
    select.disabled = !!disabled;
    select.addEventListener('change', function () {
      onChange(select.value);
    });
    field.appendChild(select);
    return field;
  }
  function createChipRow(label, items, current, onChange, disabled) {
    const field = createEl('div', 'online-field');
    field.appendChild(createEl('span', 'field-label', label));
    const row = createEl('div', 'opts-row');
    items.forEach(function (item) {
      const btn = createEl('button', 'opt-chip' + (item.value === current ? ' on' : ''));
      btn.type = 'button';
      btn.disabled = !!disabled || !!item.disabled;
      btn.setAttribute('aria-pressed', item.value === current ? 'true' : 'false');
      btn.appendChild(document.createTextNode(item.label));
      if (item.count !== undefined) {
        btn.appendChild(createEl('span', 'chip-count', item.count));
      }
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        onChange(item.value);
      });
      row.appendChild(btn);
    });
    field.appendChild(row);
    return field;
  }
  function settingsInfoText(bank, settings) {
    const count = pairCountFor(bank, settings.scopeId, settings.level);
    if (bank.kind === 'textbook') {
      const scope = findScope(bank, settings.scopeId);
      return bank.name + ' · ' + (scope ? (scope.displayName || scope.name) : '全部') +
        '：' + formatNumber(scope ? scope.wordCount : 0) + ' 词，可配 ' + formatNumber(count) +
        ' 对。高中词库未标注难度。';
    }
    const row = getLevelRow(bank, settings.level) || { wordCount: 0, pairCount: 0 };
    return bank.name + ' · ' + settings.level + '：' + formatNumber(row.wordCount) +
      ' 词，可配 ' + formatNumber(row.pairCount) + ' 对。';
  }
  function buildScopeOptions(bank) {
    const select = document.createElement('select');
    select.appendChild(createSelectOption('all', '全部（' + formatNumber(bank.scopes.all.wordCount) + ' 词）'));
    bank.scopes.books.forEach(function (book) {
      const group = document.createElement('optgroup');
      group.label = book.name;
      group.appendChild(createSelectOption(book.id, '整册（' + formatNumber(book.wordCount) + ' 词）'));
      book.units.forEach(function (unit) {
        group.appendChild(createSelectOption(unit.id, unit.name + '（' + formatNumber(unit.wordCount) + ' 词）'));
      });
      select.appendChild(group);
    });
    return select;
  }
  function renderSettingsEditor(container, rawSettings, options) {
    clearNode(container);
    const opts = options || {};
    if (!app.meta) {
      container.appendChild(createEl('p', 'hint-line', '词库加载中…'));
      return;
    }
    const settings = adjustSettings(rawSettings);
    const bank = findBank(settings.bankId);
    const pairCount = pairCountFor(bank, settings.scopeId, settings.level);
    const wrap = createEl('div', 'online-settings');
    const grid = createEl('div', 'settings-grid');
    const bankSelect = createSettingsSelect(
      '词库',
      app.meta.banks.map(function (item) {
        return { value: item.id, label: item.name + '（' + formatNumber(item.totalWords) + ' 词）' };
      }),
      bank.id,
      function (value) {
        const nextBank = findBank(value);
        opts.onChange(adjustSettings({
          bankId: value,
          scopeId: 'all',
          level: nextBank.kind === 'textbook' ? '全部' : settings.level,
          size: settings.size
        }));
      },
      opts.disabled
    );
    bankSelect.querySelector('select').setAttribute('data-setting', 'bank');
    grid.appendChild(bankSelect);

    if (bank.kind === 'textbook') {
      const scopeField = createEl('label', 'online-field');
      scopeField.appendChild(createEl('span', 'field-label', '范围'));
      const scopeSelect = buildScopeOptions(bank);
      scopeSelect.value = settings.scopeId;
      scopeSelect.disabled = !!opts.disabled;
      scopeSelect.setAttribute('data-setting', 'scope');
      scopeSelect.addEventListener('change', function () {
        opts.onChange(adjustSettings(Object.assign({}, settings, { scopeId: scopeSelect.value })));
      });
      scopeField.appendChild(scopeSelect);
      grid.appendChild(scopeField);
    }
    wrap.appendChild(grid);

    const levelItems = bank.levels.map(function (row) {
      return {
        value: row.id,
        label: row.label,
        count: formatNumber(row.wordCount),
        disabled: row.pairCount < MIN_SIZE
      };
    });
    wrap.appendChild(createChipRow('难度', levelItems, settings.level, function (value) {
      opts.onChange(adjustSettings(Object.assign({}, settings, { level: value })));
    }, opts.disabled));

    const pairItems = app.meta.sizes.map(function (size) {
      return { value: String(size), label: size + ' 对', disabled: size > pairCount };
    });
    wrap.appendChild(createChipRow('每块题板对数', pairItems, String(settings.size), function (value) {
      opts.onChange(adjustSettings(Object.assign({}, settings, { size: Number(value) })));
    }, opts.disabled));

    wrap.appendChild(createEl('p', 'bank-info', settingsInfoText(bank, settings)));
    container.appendChild(wrap);
  }
  function settingsSummaryRows(rawSettings) {
    const settings = adjustSettings(rawSettings);
    const bank = findBank(settings.bankId);
    const scope = findScope(bank, settings.scopeId);
    const bankName = bank.kind === 'textbook'
      ? bank.name + ' · ' + (scope ? (scope.displayName || scope.name) : '全部')
      : bank.name;
    return [
      ['词库', bankName],
      ['难度', settings.level],
      ['每块题板对数', settings.size + ' 对']
    ];
  }
  function renderSettingsSummary(container, rawSettings) {
    clearNode(container);
    const box = createEl('div', 'settings-summary');
    settingsSummaryRows(rawSettings).forEach(function (row) {
      const line = createEl('div', 'settings-summary-row');
      line.appendChild(createEl('span', '', row[0]));
      line.appendChild(createEl('b', '', row[1]));
      box.appendChild(line);
    });
    container.appendChild(box);
  }
  function updateHomeControls() {
    const ready = !!app.meta;
    const busy = !!app.homeConnecting;
    const create = $('btnCreate');
    const join = $('btnJoin');
    if (create) create.disabled = !ready || busy;
    if (join) join.disabled = !ready || busy;
  }
  function beginConnecting(button, label) {
    app.homeConnecting = true;
    if (button) {
      busyButton = button;
      if (!button.dataset.idleText) button.dataset.idleText = button.textContent;
      button.textContent = label;
    }
    updateHomeControls();
  }
  function endConnecting() {
    if (busyButton) {
      if (busyButton.dataset.idleText) {
        busyButton.textContent = busyButton.dataset.idleText;
        delete busyButton.dataset.idleText;
      }
      busyButton = null;
    }
    app.homeConnecting = false;
    updateHomeControls();
  }
  function renderHomeSettings() {
    const box = $('homeSettings');
    if (!box) return;
    if (!app.meta) {
      clearNode(box);
      box.appendChild(createEl('p', 'hint-line', '词库加载中…'));
      return;
    }
    renderSettingsEditor(box, app.homeDraft || defaultSettings(), {
      disabled: false,
      onChange: function (next) {
        app.homeDraft = adjustSettings(next);
        renderHomeSettings();
      }
    });
  }
  function renderHomeMaxPlayers() {
    if (!app.meta) return;
    const select = $('homeMaxPlayers');
    if (!select) return;
    const current = Number(app.homeMaxPlayers) || 4;
    clearNode(select);
    for (let n = app.meta.minPlayers; n <= app.meta.maxPlayers; n++) {
      select.appendChild(createSelectOption(String(n), n + ' 人'));
    }
    select.value = String(clamp(current, app.meta.minPlayers, app.meta.maxPlayers));
    app.homeMaxPlayers = Number(select.value);
  }
  function showMetaError() {
    const box = $('homeSettings');
    if (!box) return;
    clearNode(box);
    box.appendChild(createEl('p', 'hint-line', '暂时连不上联机服务，请检查网络后重试。'));
    const retry = createEl('button', 'btn-small', '重试连接');
    retry.type = 'button';
    retry.id = 'btnRetryMeta';
    retry.addEventListener('click', function () {
      retry.disabled = true;
      retry.textContent = '连接中…';
      loadMeta().then(function (ok) {
        if (!ok) {
          retry.disabled = false;
          retry.textContent = '重试连接';
        }
      });
    });
    box.appendChild(retry);
  }
  async function loadMeta() {
    if (app.meta) return true;
    if (metaPromise) return metaPromise;
    metaPromise = (async function () {
      try {
        const res = await fetch('/online/api/meta', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (!data || !Array.isArray(data.banks) || !Array.isArray(data.sizes)) {
          throw new Error('词库数据格式错误');
        }
        app.meta = data;
        renderStickerPicker();
        app.homeDraft = adjustSettings(app.homeDraft || defaultSettings());
        const nameInput = $('homeName');
        if (nameInput) nameInput.value = app.homeName || '';
        renderHomeMaxPlayers();
        renderHomeSettings();
        updateHomeControls();
        if (!app.bootHandled) bootstrapAfterMeta();
        return true;
      } catch (err) {
        showMetaError();
        showToast('连接不上联机服务，请稍后重试。', 'err', 4000);
        return false;
      } finally {
        metaPromise = null;
      }
    })();
    return metaPromise;
  }
  function bootstrapAfterMeta() {
    if (app.bootHandled || !app.meta) return;
    app.bootHandled = true;
    const code = roomParam();
    const session = loadSession();
    if (code && session && session.code === code) {
      app.session = session;
      app.recovering = true;
      showConnectionBanner('正在恢复房间…');
      app.homeConnecting = true;
      updateHomeControls();
      openSocket('resume', {
        code: session.code,
        playerId: session.playerId,
        token: session.token
      });
    } else if (code) {
      const roomInput = $('homeRoom');
      if (roomInput) roomInput.value = code;
      switchHomeTab('join');
    }
  }
  function switchHomeTab(tab) {
    const create = tab !== 'join';
    const tabCreate = $('tabCreate');
    const tabJoin = $('tabJoin');
    if (tabCreate) {
      tabCreate.classList.toggle('on', create);
      tabCreate.setAttribute('aria-selected', create ? 'true' : 'false');
    }
    if (tabJoin) {
      tabJoin.classList.toggle('on', !create);
      tabJoin.setAttribute('aria-selected', create ? 'false' : 'true');
    }
    const createPane = $('homeCreate');
    const joinPane = $('homeJoin');
    if (createPane) createPane.hidden = !create;
    if (joinPane) joinPane.hidden = create;
  }

  /* ---------------- View and shared lobby rendering ---------------- */
  function hideResult() {
    const el = $('resultView');
    if (el) el.classList.remove('show');
    const body = $('resBody');
    if (body) clearNode(body);
    const actions = $('resActions');
    if (actions) clearNode(actions);
  }
  function setView(view) {
    const home = $('homeView');
    const lobby = $('lobbyView');
    const game = $('gameView');
    const changed = app.view !== view;
    if (home) home.hidden = view !== 'home';
    if (lobby) lobby.hidden = view !== 'lobby';
    if (game) game.hidden = view !== 'game';
    document.body.classList.toggle('in-game', view === 'game');
    const fab = $('btnEmojiFab');
    if (fab) fab.hidden = !app.room || view === 'home';
    app.view = view;
    if (view !== 'game') setThemeMenu(false);
    if (view !== 'game') hideResult();
    if (changed) {
      closeStickerPicker();
      closeKickConfirm();
    }
  }
  function setDocumentTitle(room) {
    document.title = room ? '房间 ' + room.code + ' · 词汇消消乐联机' : '词汇消消乐 · 联机';
  }
  function roomMembers(room) {
    const list = (room.players || [])
      .filter(function (p) { return !p.leftRoom; })
      .slice()
      .sort(function (a, b) { return a.number - b.number; })
      .map(function (p) {
        return {
          id: p.id,
          name: p.name,
          role: 'player',
          number: p.number,
          connected: !!p.connected,
          rematch: !!p.rematch,
          isHost: !!p.isHost
        };
      });
    if (room.spectator) {
      list.push({
        id: room.spectator.id,
        name: room.spectator.name,
        role: 'spectator',
        number: null,
        connected: !!room.spectator.connected,
        rematch: !!room.spectator.rematch,
        isHost: !!room.spectator.isHost
      });
    }
    return list;
  }
  function renderLobby() {
    const room = app.room;
    if (!room || !app.meta) return;
    const me = app.you;
    const active = room.players.filter(function (p) { return !p.leftRoom; });
    const isHost = me.id === room.hostId;
    const spectator = room.spectator || null;
    const hostIsSpectator = !!(spectator && spectator.id === room.hostId);
    $('lobbyCode').textContent = room.code;
    $('lobbyCount').textContent = active.length + ' / ' + room.maxPlayers;
    $('lobbyLead').textContent = hostIsSpectator
      ? '房主正在观战席，玩家准备好后由房主开始。'
      : (active.length >= room.maxPlayers
        ? '玩家名额已满，准备后由房主开始。'
        : '把房间码发给朋友，等大家准备好后由房主开始。');
    $('lobbyHint').textContent = active.length < 2
      ? '至少需要 2 名玩家才能开始。把房间码发给朋友吧。'
      : (active.length >= room.maxPlayers
        ? '玩家名额已满，等待房主开始。'
        : '还能再加入 ' + (room.maxPlayers - active.length) + ' 名玩家。');

    const list = $('lobbyPlayers');
    clearNode(list);
    active.slice().sort(function (a, b) { return a.number - b.number; }).forEach(function (player) {
      const row = createEl('div', 'lobby-player');
      row.dataset.memberId = player.id;
      row.appendChild(createEl('span', 'pavatar', String(player.number)));
      const main = createEl('div', 'lobby-player-main');
      const nameLine = createEl('div', 'lobby-player-name');
      nameLine.appendChild(createEl('span', 'lobby-name', player.name));
      if (player.id === me.id) nameLine.appendChild(createEl('span', 'badge', '你'));
      main.appendChild(nameLine);
      main.appendChild(createEl('div', 'lobby-player-meta',
        player.id === room.hostId ? '可以修改设置并开始游戏' : '已加入房间'));
      row.appendChild(main);
      const badge = createEl('span', 'lobby-ready');
      if (!player.connected) {
        badge.classList.add('is-offline');
        badge.textContent = '离线';
      } else if (player.id === room.hostId) {
        badge.classList.add('is-ready');
        badge.textContent = '房主';
      } else if (player.ready) {
        badge.classList.add('is-ready');
        badge.textContent = '已准备';
      } else {
        badge.textContent = '未准备';
      }
      row.appendChild(badge);
      const kick = kickButtonFor(player);
      if (kick) row.appendChild(kick);
      list.appendChild(row);
    });

    const hostRoleBox = $('hostRoleBox');
    if (hostRoleBox) hostRoleBox.hidden = !isHost;
    if (isHost) {
      const btnPlayer = $('hostRolePlayer');
      const btnSpectator = $('hostRoleSpectator');
      if (btnPlayer) {
        btnPlayer.classList.toggle('on', !hostIsSpectator);
        btnPlayer.setAttribute('aria-pressed', hostIsSpectator ? 'false' : 'true');
        btnPlayer.disabled = !app.connected || (hostIsSpectator && active.length >= room.maxPlayers);
      }
      if (btnSpectator) {
        btnSpectator.classList.toggle('on', hostIsSpectator);
        btnSpectator.setAttribute('aria-pressed', hostIsSpectator ? 'true' : 'false');
        btnSpectator.disabled = !app.connected;
      }
    }

    const capBox = $('roomCapacityBox');
    if (capBox) {
      capBox.hidden = !isHost;
      if (isHost) {
        const capSelect = $('lobbyMaxPlayers');
        if (capSelect) {
          clearNode(capSelect);
          const minPlayers = (app.meta && app.meta.minPlayers) || 2;
          const maxPlayers = (app.meta && app.meta.maxPlayers) || 10;
          for (let n = minPlayers; n <= maxPlayers; n++) {
            const option = createSelectOption(String(n), n + ' 人');
            option.disabled = n < active.length;
            capSelect.appendChild(option);
          }
          capSelect.value = String(room.maxPlayers);
          capSelect.disabled = !app.connected;
        }
      }
    }

    const watchSeat = $('watchSeat');
    if (watchSeat) {
      clearNode(watchSeat);
      const watchHead = createEl('div', 'watch-seat-head');
      watchHead.appendChild(createEl('span', 'watch-seat-label', '观战席'));
      watchHead.appendChild(createEl('span', 'watch-seat-note', hostIsSpectator ? '房主观战中' : '仅房主可坐'));
      watchSeat.appendChild(watchHead);
      if (spectator) {
        const row = createEl('div', 'watch-seat-row');
        row.dataset.memberId = spectator.id;
        row.appendChild(createEl('span', 'pavatar', '观'));
        const main = createEl('div', 'watch-seat-main');
        const nameLine = createEl('div', 'watch-seat-name');
        nameLine.appendChild(createEl('span', 'lobby-name', spectator.name));
        nameLine.appendChild(createEl('span', 'badge', '房主'));
        if (me.id === spectator.id) nameLine.appendChild(createEl('span', 'badge', '你'));
        main.appendChild(nameLine);
        main.appendChild(createEl('div', 'watch-seat-meta',
          '仅观战' + (spectator.connected ? '' : ' · 离线') + ' · 不占用玩家名额'));
        row.appendChild(main);
        watchSeat.appendChild(row);
      } else {
        watchSeat.appendChild(createEl('div', 'watch-seat-empty',
          isHost ? '空着。房主可以在上方切换为「仅观战」。' : '空着。只有房主可以坐观战席。'));
      }
    }

    const connected = active.filter(function (p) { return p.connected; });
    const missingReady = connected.filter(function (p) { return !p.ready; });
    const canStart = active.length >= 2 && connected.length >= 2 && missingReady.length === 0 && app.connected;
    const settingsBox = $('lobbySettings');
    if (isHost) {
      renderSettingsEditor(settingsBox, room.settings, {
        disabled: !app.connected,
        onChange: function (next) {
          sendMessage({ type: 'settings', settings: stripSettings(next) });
        }
      });
    } else {
      renderSettingsSummary(settingsBox, room.settings);
    }
    const btnReady = $('btnReady');
    const btnStart = $('btnStart');
    const status = $('lobbyStatus');
    if (isHost) {
      if (btnReady) btnReady.hidden = true;
      if (btnStart) {
        btnStart.hidden = false;
        btnStart.disabled = !canStart;
      }
      if (status) {
        if (!app.connected) status.textContent = '连接已断开，正在重连…';
        else if (active.length < 2) status.textContent = '至少需要 2 名玩家。';
        else if (connected.length < 2) status.textContent = '需要至少 2 名玩家在线。';
        else if (missingReady.length) status.textContent = '等待' + missingReady.map(function (p) { return p.name; }).join('、') + '准备。';
        else status.textContent = '全员已准备好，可以开始游戏。';
      }
    } else {
      if (btnStart) btnStart.hidden = true;
      if (btnReady) {
        btnReady.hidden = false;
        btnReady.disabled = !app.connected;
        btnReady.textContent = me.ready ? '取消准备' : '准备';
        btnReady.classList.toggle('is-secondary', !!me.ready);
      }
      if (status) {
        if (!app.connected) status.textContent = '连接已断开，正在重连…';
        else if (me.ready) status.textContent = '已准备，等待房主开始。';
        else status.textContent = '点「准备」告诉房主你已就绪。';
      }
    }
  }
  function stripSettings(settings) {
    return {
      bankId: settings.bankId,
      scopeId: settings.scopeId,
      level: settings.level,
      size: settings.size
    };
  }

  /* ---------------- Game rendering ---------------- */
  function currentRound() {
    return app.room && app.room.round ? app.room.round : null;
  }
  function currentPlayerProgress() {
    const round = currentRound();
    if (!round || !app.you) return null;
    const player = (app.room.players || []).find(function (p) { return p.id === app.you.id; });
    return player ? player.progress : null;
  }
  function updateOwnStats() {
    const game = app.myGame;
    if (!game || !game.refs) return;
    game.refs.cleared.textContent = String(game.cleared);
    game.refs.errors.textContent = String(game.errors);
    game.refs.combo.textContent = String(game.combo);
    const percent = game.total ? (game.cleared / game.total) * 100 : 0;
    game.refs.progress.style.width = percent + '%';
    const leftEl = $('gameLeft');
    if (leftEl) leftEl.textContent = String(Math.max(0, game.total - game.cleared));
  }
  function updateCooldownState(game) {
    if (!game || !game.refs || !game.refs.cool || !game.refs.board) return;
    const remaining = game.lockedUntil ? Math.max(0, game.lockedUntil - Date.now()) : 0;
    if (game.done || remaining <= 0) {
      game.refs.cool.hidden = true;
      game.refs.board.classList.remove('is-cooling');
      if (game.lockedUntil && remaining <= 0) game.lockedUntil = 0;
      return;
    }
    game.refs.cool.textContent = '冷却 ' + (remaining / 1000).toFixed(1) + ' 秒';
    game.refs.cool.hidden = false;
    game.refs.board.classList.add('is-cooling');
  }
  function addCardLengthClass(labelEl, item) {
    const length = item.txt ? String(item.txt).length : 0;
    if (item.t === 'en') {
      if (length >= 14) labelEl.classList.add('len-xxl');
      else if (length >= 9) labelEl.classList.add('len-xl');
      else if (length >= 7) labelEl.classList.add('len-lg');
    } else if (length >= 16) {
      labelEl.classList.add('len-lg');
    }
  }
  function buildOwnBoard() {
    const round = currentRound();
    const you = app.you;
    if (!round || !you || you.role !== 'player' || !Array.isArray(you.board) || !you.board.length) return false;
    const wrap = $('ownBoardWrap');
    clearNode(wrap);
    const total = you.board.length;
    const progress = you.progress || {};
    const hasClearedKeys = Array.isArray(progress.clearedKeys);
    const clearedKeys = hasClearedKeys
      ? progress.clearedKeys.map(Number).filter(function (k) { return Number.isInteger(k) && k >= 0 && k < total; })
      : [];
    const cleared = hasClearedKeys ? clearedKeys.length : clamp(Number(progress.cleared) || 0, 0, total);
    const clearedKeySet = new Set(clearedKeys);
    const errorsCount = clamp(Number(progress.errors) || 0, 0, 1000000);
    const combo = clamp(Number(progress.combo) || 0, 0, 1000000);
    const maxCombo = Math.max(combo, clamp(Number(progress.maxCombo) || 0, 0, 1000000));
    const serverNow = Date.now() + app.serverOffset;
    const remainingCooldown = Number(progress.nextActionAt || 0) - serverNow;
    const boardEl = createEl('div', 'pboard online-board');
    boardEl.id = 'ownBoard';
    boardEl.dataset.memberId = you.id;
    const head = createEl('div', 'phead');
    const avatar = createEl('span', 'pavatar', String(you.number || 1));
    avatar.setAttribute('aria-hidden', 'true');
    const info = createEl('div', 'pinfo');
    const nameEl = createEl('div', 'nm', you.name || '玩家');
    nameEl.title = you.name || '玩家';
    const progressEl = createEl('div', 'progress');
    const fill = document.createElement('i');
    progressEl.appendChild(fill);
    info.appendChild(nameEl);
    info.appendChild(progressEl);
    const statEl = createEl('div', 'pstat');
    const clearedEl = createEl('b', '', '0');
    const errorEl = createEl('b', '', '0');
    const comboEl = createEl('b', '', '0');
    function addStat(label, value, suffix) {
      const row = createEl('span', 'stat-row');
      row.appendChild(createEl('span', 'stat-label', label));
      row.appendChild(value);
      if (suffix !== undefined) row.appendChild(createEl('span', 'stat-total', String(suffix)));
      statEl.appendChild(row);
    }
    addStat('配对', clearedEl, '/' + total);
    addStat('失误', errorEl);
    addStat('连对', comboEl);
    head.appendChild(avatar);
    head.appendChild(info);
    head.appendChild(statEl);
    boardEl.appendChild(head);

    const cardsEl = createEl('div', 'cards');
    const cardEls = new Map();
    const gone = new Set();
    const game = {
      roundId: round.id,
      total: total,
      cleared: cleared,
      errors: errorsCount,
      combo: combo,
      maxCombo: maxCombo,
      done: cleared >= total,
      sel: null,
      lockedUntil: remainingCooldown > 0 ? Date.now() + remainingCooldown : 0,
      gone: gone,
      cardEls: cardEls,
      refs: { board: boardEl, progress: fill, cleared: clearedEl, errors: errorEl, combo: comboEl, cool: null }
    };
    const zh = shuffleCopy(you.board.map(function (word, k) {
      return { t: 'zh', k: k, txt: word.answer, tag: '中', label: '中文释义：' + word.answer };
    }));
    const en = shuffleCopy(you.board.map(function (word, k) {
      const tag = [word.pos, word.ipa].filter(Boolean).join(' ');
      return { t: 'en', k: k, txt: word.word, tag: tag || '英文', label: '英文单词：' + word.word };
    }));
    zh.concat(en).forEach(function (item) {
      const card = createEl('button', 'card' + (item.t === 'en' ? ' en' : ''));
      card.type = 'button';
      card.dataset.t = item.t;
      card.dataset.k = String(item.k);
      card.setAttribute('aria-label', item.label);
      card.appendChild(createEl('span', 'tag', item.tag));
      const textEl = createEl('span', 'ctext', item.txt);
      addCardLengthClass(textEl, item);
      card.appendChild(textEl);
      card.addEventListener('click', function () {
        handleCardChoice(item.t, item.k);
      });
      const cardKey = item.t + ':' + item.k;
      if ((hasClearedKeys && clearedKeySet.has(item.k)) || (!hasClearedKeys && item.k < cleared)) {
        card.classList.add('gone');
        gone.add(cardKey);
      }
      cardEls.set(cardKey, card);
      cardsEl.appendChild(card);
    });
    boardEl.appendChild(cardsEl);
    const coolBadge = createEl('div', 'cooldown-badge', '');
    coolBadge.hidden = true;
    boardEl.appendChild(coolBadge);
    game.refs.cool = coolBadge;
    wrap.appendChild(boardEl);
    app.myGame = game;
    updateOwnStats();
    updateCooldownState(game);
    return true;
  }
  function sendAction(event, matchedKey) {
    if (!app.myGame) return false;
    const message = { type: 'progress', event: event };
    if (event === 'match') message.matchedKey = matchedKey;
    return sendMessage(message);
  }
  function handleCardChoice(type, key) {
    const game = app.myGame;
    const you = app.you;
    if (!game || game.done || !you || you.role !== 'player' ||
        !app.room || app.room.phase !== 'playing' || !app.connected) return;
    if (Date.now() < (game.lockedUntil || 0)) {
      updateCooldownState(game);
      return;
    }
    if (type !== 'zh' && type !== 'en') return;
    const cardKey = type + ':' + key;
    if (game.gone.has(cardKey)) return;
    const cardEl = game.cardEls.get(cardKey);
    if (!cardEl) return;
    if (game.sel && (game.gone.has(game.sel.t + ':' + game.sel.k) || !game.sel.el || !game.sel.el.classList.contains('sel'))) {
      game.sel = null;
    }
    if (!game.sel) {
      game.sel = { t: type, k: key, el: cardEl };
      cardEl.classList.add('sel');
      return;
    }
    if (game.sel.t === type) {
      if (game.sel.k !== key) {
        game.sel.el.classList.remove('sel');
        game.sel = { t: type, k: key, el: cardEl };
        cardEl.classList.add('sel');
      }
      return;
    }
    const selected = game.sel;
    game.sel = null;
    selected.el.classList.remove('sel');
    if (selected.k === key) {
      const zhCard = game.cardEls.get('zh:' + key);
      const enCard = game.cardEls.get('en:' + key);
      game.gone.add('zh:' + key);
      game.gone.add('en:' + key);
      if (zhCard) {
        zhCard.classList.add('gone');
        zhCard.classList.remove('sel', 'wrong');
      }
      if (enCard) {
        enCard.classList.add('gone');
        enCard.classList.remove('sel', 'wrong');
      }
      game.cleared = Math.min(game.total, game.cleared + 1);
      game.combo++;
      game.maxCombo = Math.max(game.maxCombo, game.combo);
      if (game.cleared >= game.total) game.done = true;
      updateOwnStats();
      sendAction('match', key);
      return;
    }
    game.combo = 0;
    game.errors++;
    selected.el.classList.add('wrong');
    cardEl.classList.add('wrong');
    const wrongLockMs = cooldownMs('miss');
    game.lockedUntil = Date.now() + wrongLockMs;
    updateOwnStats();
    updateCooldownState(game);
    setTimeout(function () {
      selected.el.classList.remove('wrong');
      cardEl.classList.remove('wrong');
    }, Math.max(320, wrongLockMs));
    sendAction('miss');
  }
  function updateClock() {
    const clock = $('gameClock');
    if (!clock) return;
    const round = currentRound();
    let ms = 0;
    if (round && app.room) {
      if (app.room.phase === 'playing') ms = Math.max(0, Date.now() + app.serverOffset - round.startedAt);
      else if (app.room.phase === 'finished') ms = Number(round.elapsedMs) || 0;
    }
    clock.textContent = String(Math.floor(ms / 1000));
    if (app.myGame) updateCooldownState(app.myGame);
  }
  function renderGameState() {
    const room = app.room;
    const round = currentRound();
    if (!room) return;
    const spectating = !!(app.you && app.you.role === 'spectator');
    $('gameRoom').textContent = room.code;
    $('gameRoomMobile').textContent = room.code;
    $('gameBank').textContent = round ? round.bankName : (room.settings && room.settings.bankName) || '--';
    const playerLayout = $('playerLayout');
    const spectatorLayout = $('spectatorLayout');
    if (playerLayout) playerLayout.hidden = spectating;
    if (spectatorLayout) spectatorLayout.hidden = !spectating;
    const leftWrap = $('gameLeftWrap');
    if (leftWrap) leftWrap.hidden = spectating;
    const watch = $('gameWatchBadge');
    if (watch) {
      if (spectating) {
        watch.textContent = '观战中';
        watch.hidden = false;
      } else if (room.spectator) {
        watch.textContent = '房主观战';
        watch.hidden = false;
      } else {
        watch.hidden = true;
      }
    }
    if (spectating) {
      if (app.spectatorGame) updateSpectatorBoards();
      updateClock();
      renderActivityBar();
      return;
    }
    const myProgress = currentPlayerProgress();
    if (!app.myGame && myProgress) {
      const leftEl = $('gameLeft');
      if (leftEl) leftEl.textContent = String(myProgress.left);
    }
    if (app.myGame) {
      updateOwnStats();
    } else if (myProgress) {
      const leftEl = $('gameLeft');
      if (leftEl) leftEl.textContent = String(myProgress.left);
    }
    updateClock();
    renderOpponents();
    renderActivityBar();
  }
  function renderOpponents() {
    const list = $('opponentList');
    if (!list || !app.room) return;
    clearNode(list);
    const players = (app.room.players || []).slice().sort(function (a, b) { return a.number - b.number; });
    players.forEach(function (player) {
      const progress = player.progress || { cleared: 0, total: 0, left: 0, errors: 0, maxCombo: 0 };
      const row = createEl('div', 'opponent-row');
      row.dataset.memberId = player.id;
      if (player.id === app.you.id) row.classList.add('is-own');
      if (!player.connected) row.classList.add('is-offline');
      const head = createEl('div', 'opponent-head');
      head.appendChild(createEl('span', 'pavatar', String(player.number)));
      const name = createEl('span', 'opponent-name', player.name);
      name.title = player.name;
      head.appendChild(name);
      head.appendChild(createEl('span', 'opponent-score', progress.cleared + '/' + progress.total));
      row.appendChild(head);
      const bar = createEl('div', 'progress');
      const fill = document.createElement('i');
      const percent = progress.total ? (progress.cleared / progress.total) * 100 : 0;
      fill.style.width = percent + '%';
      bar.appendChild(fill);
      row.appendChild(bar);
      const metaText = '失误 ' + progress.errors + ' · 连对 ' + progress.maxCombo +
        (player.connected ? '' : ' · 离线') +
        (player.id === app.you.id ? ' · 你' : '');
      row.appendChild(createEl('div', 'opponent-meta', metaText));
      const kick = kickButtonFor(player);
      if (kick) row.appendChild(kick);
      list.appendChild(row);
    });
  }

  function activityText(event) {
    if (event.type === 'match') {
      return '配对成功' +
        (event.left != null ? ' · 剩 ' + event.left + ' 对' : '') +
        (event.combo > 1 ? ' · 连对 ' + event.combo : '');
    }
    if (event.type === 'miss') {
      return '配对失误' + (event.errors != null ? ' · 累计 ' + event.errors + ' 次' : '');
    }
    if (event.type === 'finish') {
      return '完成' + (event.elapsedMs != null ? ' · ' + formatSeconds(event.elapsedMs) + ' 秒' : '');
    }
    return '';
  }
  function renderActivityBar() {
    const list = $('activityList');
    if (!list) return;
    const feed = app.room && Array.isArray(app.room.feed) ? app.room.feed : [];
    clearNode(list);
    if (!feed.length) {
      list.appendChild(createEl('span', 'activity-empty', '等待玩家操作…'));
      return;
    }
    feed.slice().reverse().forEach(function (event) {
      if (!event || !event.type) return;
      const item = createEl('span', 'activity-item ' + event.type);
      item.appendChild(createEl('span', 'act-avatar', event.number != null ? String(event.number) : '观'));
      item.appendChild(createEl('span', 'act-name',
        app.you && event.playerId === app.you.id ? '你' : (event.name || '玩家')));
      if (event.type === 'reaction') {
        const sticker = stickerById(event.sticker);
        if (sticker) {
          const img = document.createElement('img');
          img.className = 'act-sticker';
          img.src = sticker.src;
          img.alt = sticker.label;
          img.title = sticker.label;
          img.loading = 'lazy';
          img.decoding = 'async';
          item.appendChild(img);
        }
      } else {
        item.appendChild(createEl('span', '', activityText(event)));
      }
      list.appendChild(item);
    });
    if (!list.childNodes.length) {
      list.appendChild(createEl('span', 'activity-empty', '等待玩家操作…'));
    }
  }

  function clearSpectatorGame() {
    app.spectatorGame = null;
    const container = $('spectatorBoards');
    if (!container) return;
    clearNode(container);
    container.style.removeProperty('--n');
    container.removeAttribute('data-count');
  }
  function buildSpectatorBoards() {
    const round = currentRound();
    const you = app.you;
    if (!round || !you || you.role !== 'spectator' ||
        !Array.isArray(you.spectatorBoards) || !you.spectatorBoards.length) {
      clearSpectatorGame();
      return false;
    }
    const container = $('spectatorBoards');
    if (!container) return false;
    const parts = you.spectatorBoards.slice().sort(function (a, b) {
      return (Number(a.number) || 0) - (Number(b.number) || 0);
    });
    clearNode(container);
    container.style.setProperty('--n', String(parts.length));
    container.dataset.count = String(parts.length);
    const boards = [];
    parts.forEach(function (part) {
      const total = Number(part.total) || (Array.isArray(part.words) ? part.words.length : 0);
      const boardEl = createEl('div', 'pboard spectator-board');
      boardEl.dataset.memberId = part.id;
      boardEl.setAttribute('aria-label', (part.name || '玩家') + '的题板');

      const head = createEl('div', 'phead');
      const avatar = createEl('span', 'pavatar', String(part.number == null ? '?' : part.number));
      avatar.setAttribute('aria-hidden', 'true');
      const info = createEl('div', 'pinfo');
      const nameEl = createEl('div', 'nm', part.name || '玩家');
      nameEl.title = part.name || '玩家';
      const progressEl = createEl('div', 'progress');
      const fill = document.createElement('i');
      progressEl.appendChild(fill);
      info.appendChild(nameEl);
      info.appendChild(progressEl);
      const statEl = createEl('div', 'pstat');
      const clearedEl = createEl('b', '', '0');
      const errorEl = createEl('b', '', '0');
      const comboEl = createEl('b', '', '0');
      function addStat(label, value, suffix) {
        const row = createEl('span', 'stat-row');
        row.appendChild(createEl('span', 'stat-label', label));
        row.appendChild(value);
        if (suffix !== undefined) row.appendChild(createEl('span', 'stat-total', String(suffix)));
        statEl.appendChild(row);
      }
      addStat('配对', clearedEl, '/' + total);
      addStat('失误', errorEl);
      addStat('连对', comboEl);
      head.appendChild(avatar);
      head.appendChild(info);
      head.appendChild(statEl);
      const kick = kickButtonFor(part);
      if (kick) head.appendChild(kick);
      boardEl.appendChild(head);

      const cardsEl = createEl('div', 'cards');
      const pairEls = new Map();
      const gone = new Set();
      const hasKeys = Array.isArray(part.clearedKeys);
      const keySet = new Set(hasKeys ? part.clearedKeys.map(Number) : []);
      const cleared = hasKeys ? keySet.size : clamp(Number(part.cleared) || 0, 0, total);
      const words = Array.isArray(part.words) ? part.words : [];
      const zh = shuffleCopy(words.map(function (word, k) {
        return { t: 'zh', k: k, txt: word.answer, tag: '中', label: '中文释义：' + word.answer };
      }));
      const en = shuffleCopy(words.map(function (word, k) {
        const tag = [word.pos, word.ipa].filter(Boolean).join(' ');
        return { t: 'en', k: k, txt: word.word, tag: tag || '英文', label: '英文单词：' + word.word };
      }));
      zh.concat(en).forEach(function (item) {
        const card = createEl('div', 'card' + (item.t === 'en' ? ' en' : ''));
        card.dataset.t = item.t;
        card.dataset.k = String(item.k);
        card.setAttribute('aria-label', item.label);
        card.appendChild(createEl('span', 'tag', item.tag));
        const textEl = createEl('span', 'ctext', item.txt);
        addCardLengthClass(textEl, item);
        card.appendChild(textEl);
        if ((hasKeys && keySet.has(item.k)) || (!hasKeys && item.k < cleared)) {
          card.classList.add('gone');
          gone.add(item.t + ':' + item.k);
        }
        if (!pairEls.has(item.k)) pairEls.set(item.k, []);
        pairEls.get(item.k).push(card);
        cardsEl.appendChild(card);
      });
      boardEl.appendChild(cardsEl);
      container.appendChild(boardEl);
      boards.push({
        id: part.id,
        total: total,
        boardEl: boardEl,
        pairEls: pairEls,
        gone: gone,
        refs: { progress: fill, cleared: clearedEl, errors: errorEl, combo: comboEl }
      });
    });
    app.spectatorGame = { roundId: round.id, boards: boards };
    updateSpectatorBoards();
    return true;
  }
  function updateSpectatorBoards() {
    const game = app.spectatorGame;
    if (!game || !app.you || !Array.isArray(app.you.spectatorBoards)) return;
    const byId = new Map(app.you.spectatorBoards.map(function (part) { return [part.id, part]; }));
    game.boards.forEach(function (entry) {
      const part = byId.get(entry.id);
      if (!part) return;
      const total = Number(part.total) || entry.total;
      const hasKeys = Array.isArray(part.clearedKeys);
      const keySet = new Set(hasKeys ? part.clearedKeys.map(Number) : []);
      const cleared = hasKeys ? keySet.size : clamp(Number(part.cleared) || 0, 0, total);
      entry.refs.cleared.textContent = String(cleared);
      entry.refs.errors.textContent = String(Number(part.errors) || 0);
      entry.refs.combo.textContent = String(Number(part.combo) || 0);
      entry.refs.progress.style.width = (total ? (cleared / total) * 100 : 0) + '%';
      entry.pairEls.forEach(function (els, k) {
        if ((hasKeys && keySet.has(k)) || (!hasKeys && k < cleared)) {
          els.forEach(function (card) { card.classList.add('gone'); });
        }
      });
    });
  }

  /* ---------------- Result ---------------- */
  function showResult() {
    const el = $('resultView');
    if (el) el.classList.add('show');
  }
  function resultInfo(rank) {
    if (rank.cleared >= rank.total) {
      return '完成 ' + formatSeconds(rank.finishedAt) + ' 秒';
    }
    return '剩余 ' + rank.left + ' 对';
  }
  function renderResult() {
    const room = app.room;
    const round = currentRound();
    if (!room || !round || room.phase !== 'finished') return;
    const you = app.you;
    const members = roomMembers(room);
    const confirmedCount = members.filter(function (m) { return m.rematch; }).length;
    const allConfirmed = members.length > 0 && confirmedCount === members.length;
    const youWon = round.winnerId === you.id;
    $('resTitle').textContent = youWon ? '你赢了' : (round.winnerName || '本局结束') + ' 获胜';
    const eyebrow = $('resEyebrow');
    if (eyebrow) {
      eyebrow.textContent = confirmedCount > 0 && !allConfirmed ? 'WAITING FOR REMATCH' : 'ROUND COMPLETE';
    }
    const body = $('resBody');
    clearNode(body);
    const summary = createEl('div', 'res-summary');
    summary.appendChild(createEl('div', 'res-time-label', '本局用时'));
    const time = createEl('div', 'res-time');
    time.appendChild(createEl('span', 'res-time-value', formatSeconds(round.elapsedMs)));
    time.appendChild(createEl('span', 'res-time-unit', '秒'));
    summary.appendChild(time);
    const selfRank = (round.ranking || []).findIndex(function (r) { return r.id === you.id; }) + 1;
    summary.appendChild(createEl('div', 'res-meta',
      '词库：' + (round.bankName || '') + ' · 每题 ' + round.settings.size + ' 对' +
      (selfRank > 0 ? ' · 你第 ' + selfRank + ' 名' : '')));
    body.appendChild(summary);

    const rankList = createEl('div', 'rank-list');
    (round.ranking || []).forEach(function (rank, index) {
      const row = createEl('div', 'rank-row' + (index === 0 ? ' first' : ''));
      row.dataset.memberId = rank.id;
      row.appendChild(createEl('span', 'rank-pos', '#' + (index + 1)));
      const name = createEl('span', 'rank-name');
      name.appendChild(createEl('span', '', rank.name));
      if (rank.id === you.id) name.appendChild(createEl('span', 'badge', '你'));
      if (!members.some(function (m) { return m.id === rank.id; })) {
        name.appendChild(createEl('span', 'badge', '已离开'));
      }
      row.appendChild(name);
      row.appendChild(createEl('span', 'rank-info', resultInfo(rank)));
      rankList.appendChild(row);
    });
    body.appendChild(rankList);

    const rematchBox = createEl('div', 'rematch-box');
    const rematchHead = createEl('div', 'rematch-head');
    rematchHead.appendChild(createEl('span', 'rematch-title', '再来一局确认'));
    rematchHead.appendChild(createEl('span', 'rematch-count', confirmedCount + ' / ' + members.length));
    rematchBox.appendChild(rematchHead);
    const rematchList = createEl('div', 'rematch-list');
    members.forEach(function (member) {
      const chip = createEl('div', 'rematch-member' + (member.rematch ? ' is-ready' : '') +
        (member.connected ? '' : ' is-offline'));
      chip.dataset.memberId = member.id;
      chip.appendChild(createEl('span', 'rematch-avatar',
        member.role === 'spectator' ? '观' : String(member.number == null ? '?' : member.number)));
      const name = createEl('span', 'rematch-name', member.name);
      name.title = member.name;
      chip.appendChild(name);
      if (member.id === room.hostId) chip.appendChild(createEl('span', 'badge', '房主'));
      if (member.role === 'spectator') chip.appendChild(createEl('span', 'badge', '观战'));
      if (member.id === you.id) chip.appendChild(createEl('span', 'badge', '你'));
      let stateText = member.rematch ? '已确认' : (member.connected ? '等待' : '离线');
      if (member.rematch && !member.connected) stateText = '已确认 · 离线';
      chip.appendChild(createEl('span', 'rematch-state', stateText));
      const kick = kickButtonFor(member);
      if (kick) chip.appendChild(kick);
      rematchList.appendChild(chip);
    });
    rematchBox.appendChild(rematchList);
    let waitText;
    if (allConfirmed) {
      waitText = '全员已确认，正在开始下一局…';
    } else if (you.rematch) {
      waitText = '已确认，等待其他成员；全员确认后自动开始下一局。';
    } else if (confirmedCount > 0) {
      waitText = '已有 ' + confirmedCount + ' 人确认，还需要 ' +
        (members.length - confirmedCount) + ' 人确认。房主可返回房间重新准备。';
    } else {
      waitText = '全员（含房主）确认后自动开始下一局；房主可返回房间重新准备。';
    }
    rematchBox.appendChild(createEl('p', 'rematch-note', waitText));
    body.appendChild(rematchBox);

    const actions = $('resActions');
    clearNode(actions);
    const isHost = app.you.id === room.hostId;
    const rematch = createEl('button', 'btn-big compact' + (you.rematch ? ' is-secondary' : ''),
      you.rematch ? '取消确认' : '再来一局');
    rematch.id = 'btnResRematch';
    rematch.type = 'button';
    rematch.disabled = !app.connected || allConfirmed;
    rematch.addEventListener('click', function () {
      if (!app.you) return;
      sendMessage({ type: 'rematch', confirm: !app.you.rematch });
    });
    actions.appendChild(rematch);
    if (isHost) {
      const back = createEl('button', 'btn-small ghost', '返回房间');
      back.id = 'btnResLobby';
      back.type = 'button';
      back.disabled = !app.connected;
      back.addEventListener('click', function () {
        sendMessage({ type: 'toLobby' });
      });
      actions.appendChild(back);
    }
    const leave = createEl('button', 'btn-small danger', '退出房间');
    leave.type = 'button';
    leave.addEventListener('click', function () {
      leaveRoom();
    });
    actions.appendChild(leave);
    showResult();
  }
  function renderLobbyOrHomeView() {
    if (app.room && app.room.phase === 'lobby') {
      setView('lobby');
      renderLobby();
    } else {
      setView('home');
    }
  }

  /* ---------------- Stickers & reactions ---------------- */
  function renderStickerPicker() {
    const grid = $('stickerGrid');
    if (!grid) return;
    clearNode(grid);
    stickerList().forEach(function (sticker) {
      const btn = createEl('button', 'sticker-choice');
      btn.type = 'button';
      btn.dataset.sticker = sticker.id;
      btn.title = sticker.label;
      btn.setAttribute('aria-label', '发表情：' + sticker.label);
      const img = document.createElement('img');
      img.src = sticker.src;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      btn.appendChild(img);
      btn.addEventListener('click', function (event) {
        event.stopPropagation();
        sendSticker(sticker.id);
      });
      grid.appendChild(btn);
    });
  }
  function setStickerPicker(open) {
    const picker = $('stickerPicker');
    if (!picker) return;
    if (open && !picker.querySelector('.sticker-choice')) renderStickerPicker();
    picker.hidden = !open;
    document.querySelectorAll('.emoji-trigger').forEach(function (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  function closeStickerPicker() {
    setStickerPicker(false);
  }
  function toggleStickerPicker() {
    const picker = $('stickerPicker');
    if (!picker) return;
    setStickerPicker(picker.hidden);
  }
  function sendSticker(id) {
    if (!app.connected || !app.room) {
      showToast('连接已断开，正在重连…', 'warn');
      return;
    }
    if (sendMessage({ type: 'reaction', sticker: String(id) })) {
      closeStickerPicker();
    }
  }
  function reactionAnchorFor(playerId) {
    const result = $('resultView');
    const showResult = !!(result && result.classList.contains('show'));
    const root = showResult ? result : (app.view === 'lobby' ? $('lobbyView') : (app.view === 'game' ? $('gameView') : null));
    if (!root) return null;
    const candidates = root.querySelectorAll('[data-member-id]');
    for (let i = 0; i < candidates.length; i++) {
      const el = candidates[i];
      if (el.dataset.memberId !== playerId) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
      return { el: el, rect: rect };
    }
    if (showResult) {
      const panel = result.querySelector('.panel');
      if (panel) return { el: panel, rect: panel.getBoundingClientRect() };
    } else if (app.view === 'game') {
      const hud = $('gameView').querySelector('.hud');
      if (hud) return { el: hud, rect: hud.getBoundingClientRect() };
    } else if (app.view === 'lobby') {
      const head = $('lobbyView').querySelector('.online-head');
      if (head) return { el: head, rect: head.getBoundingClientRect() };
    }
    return null;
  }
  function showReactionBubble(message) {
    if (!app.room || app.view === 'home') return;
    const layer = $('reactionLayer');
    if (!layer) return;
    const sticker = stickerById(message.sticker);
    if (!sticker) return;
    const anchor = reactionAnchorFor(message.playerId);
    let x = window.innerWidth / 2;
    let y = 160;
    if (anchor && anchor.rect) {
      const rect = anchor.rect;
      x = rect.left + Math.min(rect.width / 2, 150);
      y = rect.top + Math.min(rect.height * 0.45, 150);
    }
    x = clamp(x + (Math.random() * 22 - 11), 58, Math.max(58, window.innerWidth - 58));
    y = clamp(y, 190, Math.max(190, window.innerHeight - 24));
    const bubble = createEl('div', 'reaction-bubble');
    const img = document.createElement('img');
    img.src = sticker.src;
    img.alt = sticker.label;
    bubble.appendChild(img);
    bubble.appendChild(createEl('div', 'reaction-name', message.name || '玩家'));
    bubble.style.left = x + 'px';
    bubble.style.top = y + 'px';
    layer.appendChild(bubble);
    setTimeout(function () {
      if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
    }, 2000);
  }
  function onReactionMessage(message) {
    if (!message || typeof message.sticker !== 'string') return;
    if (!app.room || app.view === 'home') return;
    showReactionBubble(message);
  }

  /* ---------------- WebSocket ---------------- */
  function buildSocketUrl(mode, params) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams();
    qs.set('mode', mode);
    qs.set('code', params.code);
    qs.set('clientId', getClientId());
    if (mode === 'create') {
      qs.set('name', params.name);
      qs.set('maxPlayers', String(params.maxPlayers));
      qs.set('settings', JSON.stringify(params.settings));
    } else if (mode === 'join') {
      qs.set('name', params.name);
    } else if (mode === 'resume') {
      qs.set('playerId', params.playerId);
      qs.set('token', params.token);
    }
    return proto + '//' + window.location.host + '/online/ws?' + qs.toString();
  }
  function sendMessage(message) {
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      return false;
    }
  }
  function stopSocketForLeave() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const old = socket;
    socket = null;
    if (old) {
      old._stopReconnect = true;
      try { old.close(1000, 'leaving'); } catch (err) { /* ignore */ }
    }
  }
  function openSocket(mode, params) {
    const previous = socket;
    if (previous) {
      previous._stopReconnect = true;
      previous._suppressClose = true;
      try { previous.close(1000, 'switch'); } catch (err) { /* ignore */ }
    }
    let ws;
    try {
      ws = new WebSocket(buildSocketUrl(mode, params));
    } catch (err) {
      socket = null;
      if (mode === 'resume') scheduleReconnect();
      else {
        endConnecting();
        app.pendingCreate = null;
        app.pendingJoin = null;
        showToast('无法连接联机服务。', 'err');
      }
      return;
    }
    socket = ws;
    ws._mode = mode;
    ws._params = params;
    ws._sessionReceived = false;
    ws._stopReconnect = false;
    ws._suppressClose = false;
    ws._retryCreate = false;
    ws.onmessage = function (event) {
      if (socket !== ws) return;
      let message;
      try { message = JSON.parse(event.data); } catch (err) { return; }
      if (!message || typeof message.type !== 'string') return;
      if (message.type === 'session') onSession(ws, message);
      else if (message.type === 'state') onState(ws, message);
      else if (message.type === 'reaction') onReactionMessage(message);
      else if (message.type === 'error') onServerError(ws, message);
    };
    ws.onclose = function (event) {
      onSocketClose(ws, event);
    };
    ws.onerror = function () {
      /* close 会处理 */
    };
  }
  function onSession(ws, message) {
    ws._sessionReceived = true;
    app.recovering = true;
    const session = {
      code: String(message.code || '').toUpperCase(),
      playerId: String(message.playerId || ''),
      token: String(message.token || '')
    };
    if (!session.code || !session.playerId || !session.token) return;
    app.session = session;
    saveSession(session);
    setUrlRoom(session.code);
  }
  function onServerError(ws, message) {
    const code = String(message.code || 'ERROR');
    if (ws._mode === 'create' && !ws._sessionReceived && code === 'ROOM_EXISTS') {
      ws._retryCreate = true;
      ws._stopReconnect = true;
      return;
    }
    if (!ws._sessionReceived) {
      ws._stopReconnect = true;
      if (ws._mode === 'resume') {
        clearSession();
        app.recovering = false;
        app.pendingCreate = null;
        app.pendingJoin = null;
        leaving = true;
        stopSocketForLeave();
        leaving = false;
        hideConnectionBanner();
        endConnecting();
        app.room = null;
        app.you = null;
        clearSpectatorGame();
        setView('home');
        clearUrlRoom();
        setDocumentTitle(null);
      } else {
        endConnecting();
        app.pendingCreate = null;
        app.pendingJoin = null;
      }
      showToast(message.message || '操作失败，请重试。', 'err', 4500);
      return;
    }
    if ((code === 'COOLDOWN' || code === 'BAD_MATCH' || code === 'BAD_PROGRESS') &&
        app.room && app.room.phase === 'playing') {
      app.forceRebuild = true;
      showToast('操作节奏太快，正在同步最新进度。', 'warn', 2600);
      return;
    }
    showToast(message.message || '操作失败。', 'err', 4000);
  }
  function onSocketClose(ws, event) {
    if (socket !== ws) return;
    if (ws._suppressClose) return;
    socket = null;
    if (ws._retryCreate) {
      const pending = app.pendingCreate;
      if (!pending) {
        endConnecting();
        return;
      }
      setTimeout(function () { attemptCreate(); }, 80);
      return;
    }
    if (ws._stopReconnect) return;
    const hadSession = ws._sessionReceived;
    if (!hadSession) {
      if (ws._mode === 'resume' && app.session && (app.view !== 'home' || app.recovering)) {
        scheduleReconnect();
      } else {
        endConnecting();
        app.pendingCreate = null;
        app.pendingJoin = null;
        showToast('连接失败，请检查网络后重试。', 'err', 4500);
      }
      return;
    }
    if (event && event.code === 4006) {
      clearSession();
      onTerminalError('你已被房主移出房间。');
      return;
    }
    if (event && (event.code === 4001 || event.code === 4004)) {
      const msg = event.code === 4001 ? '这个座位已经在另一个窗口打开。' : '房间已关闭。';
      if (event.code === 4001) {
        // 保留共享存储里的 token，另一个窗口仍在使用它；只让当前窗口退出。
        app.session = null;
      } else {
        clearSession();
      }
      onTerminalError(msg);
      return;
    }
    app.connected = false;
    showConnectionBanner('连接断开，正在重连…');
    scheduleReconnect();
  }
  function onTerminalError(message) {
    socket = null;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    leaving = true;
    if (socket) {
      try { socket.close(1000, 'terminal'); } catch (err) { /* ignore */ }
    }
    leaving = false;
    hideConnectionBanner();
    app.connected = false;
    app.recovering = false;
    app.pendingCreate = null;
    app.pendingJoin = null;
    app.room = null;
    app.you = null;
    app.myGame = null;
    clearSpectatorGame();
    endConnecting();
    setView('home');
    clearUrlRoom();
    setDocumentTitle(null);
    showToast(message, 'err', 4500);
  }
  function scheduleReconnect() {
    if (!app.session || (app.view === 'home' && !app.recovering) || reconnectTimer) return;
    app.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, app.reconnectAttempts - 1), 8000);
    showConnectionBanner('连接断开，正在重连…');
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      if (!app.session || (app.view === 'home' && !app.recovering)) return;
      app.forceRebuild = true;
      openSocket('resume', {
        code: app.session.code,
        playerId: app.session.playerId,
        token: app.session.token
      });
    }, delay);
  }
  function onState(ws, message) {
    if (!message.room || !message.you) return;
    const prevPhase = app.room ? app.room.phase : null;
    app.connected = true;
    app.reconnectAttempts = 0;
    app.recovering = false;
    app.room = message.room;
    app.you = message.you;
    app.serverOffset = Number(message.serverNow) - Date.now();
    hideConnectionBanner();
    endConnecting();
    app.pendingCreate = null;
    app.pendingJoin = null;
    app.bootHandled = true;
    setUrlRoom(message.room.code);
    setDocumentTitle(message.room);
    if (pendingKick && !roomMembers(message.room).some(function (m) { return m.id === pendingKick.id; })) {
      closeKickConfirm();
    }
    if (prevPhase === 'finished' && message.room.phase !== 'finished') {
      closeKickConfirm();
    }
    if (message.room.phase === 'lobby') {
      app.myGame = null;
      clearSpectatorGame();
      app.forceRebuild = false;
      setView('lobby');
      hideResult();
      renderLobby();
      return;
    }
    if (message.room.phase === 'playing') {
      const round = message.room.round;
      if (message.you.role === 'spectator') {
        app.myGame = null;
        const boardCount = Array.isArray(message.you.spectatorBoards) ? message.you.spectatorBoards.length : 0;
        if (!app.spectatorGame || app.forceRebuild ||
            app.spectatorGame.roundId !== (round && round.id) ||
            app.spectatorGame.boards.length !== boardCount) {
          buildSpectatorBoards();
          app.forceRebuild = false;
        } else {
          updateSpectatorBoards();
        }
      } else {
        if (!app.myGame || app.forceRebuild || app.myGame.roundId !== (round && round.id)) {
          buildOwnBoard();
          app.forceRebuild = false;
        }
      }
      setView('game');
      hideResult();
      renderGameState();
      return;
    }
    if (message.room.phase === 'finished') {
      const round = message.room.round;
      if (message.you.role === 'spectator') {
        const boardCount = Array.isArray(message.you.spectatorBoards) ? message.you.spectatorBoards.length : 0;
        if (!app.spectatorGame || app.forceRebuild ||
            app.spectatorGame.roundId !== (round && round.id) ||
            app.spectatorGame.boards.length !== boardCount) {
          buildSpectatorBoards();
          app.forceRebuild = false;
        } else {
          updateSpectatorBoards();
        }
      } else if (!app.myGame && message.you.board) {
        buildOwnBoard();
      }
      setView('game');
      renderGameState();
      renderResult();
    }
  }

  /* ---------------- Create / join / leave ---------------- */
  function attemptCreate() {
    const pending = app.pendingCreate;
    if (!pending) {
      endConnecting();
      return;
    }
    pending.attempt = (pending.attempt || 0) + 1;
    if (pending.attempt > 5) {
      app.pendingCreate = null;
      endConnecting();
      showToast('创建房间失败，请稍后重试。', 'err');
      return;
    }
    const code = generateRoomCode();
    pending.code = code;
    openSocket('create', {
      code: code,
      name: pending.name,
      maxPlayers: pending.maxPlayers,
      settings: pending.settings
    });
  }
  function startCreate() {
    if (app.homeConnecting || socket) return;
    if (!app.meta) {
      showToast('联机服务还没准备好，请稍后再试。', 'warn');
      return;
    }
    const name = sanitizeName($('homeName').value);
    if (!name) {
      showToast('先填写昵称。', 'warn');
      $('homeName').focus();
      return;
    }
    setHomeName(name);
    $('homeName').value = name;
    app.homeDraft = adjustSettings(app.homeDraft || defaultSettings());
    const maxPlayers = Number($('homeMaxPlayers').value);
    app.pendingCreate = {
      name: name,
      maxPlayers: maxPlayers,
      settings: app.homeDraft,
      attempt: 0
    };
    beginConnecting($('btnCreate'), '创建中…');
    attemptCreate();
  }
  function startJoin() {
    if (app.homeConnecting || socket) return;
    if (!app.meta) {
      showToast('联机服务还没准备好，请稍后再试。', 'warn');
      return;
    }
    const name = sanitizeName($('homeName').value);
    if (!name) {
      showToast('先填写昵称。', 'warn');
      $('homeName').focus();
      return;
    }
    const code = normalizeCode($('homeRoom').value);
    if (!/^[A-Z0-9]{4,8}$/.test(code)) {
      showToast('请输入正确的房间码。', 'warn');
      $('homeRoom').focus();
      return;
    }
    setHomeName(name);
    $('homeName').value = name;
    app.pendingJoin = { name: name, code: code };
    beginConnecting($('btnJoin'), '加入中…');
    openSocket('join', { code: code, name: name });
  }
  function leaveRoom() {
    if (!app.room) {
      setView('home');
      return;
    }
    if (socket && socket.readyState === 1) {
      sendMessage({ type: 'leave' });
      const old = socket;
      socket = null;
      old._stopReconnect = true;
      old._suppressClose = true;
      setTimeout(function () {
        try { old.close(1000, 'left'); } catch (err) { /* ignore */ }
      }, 80);
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    } else {
      stopSocketForLeave();
    }
    clearSession();
    app.reconnectAttempts = 0;
    app.recovering = false;
    app.room = null;
    app.you = null;
    app.myGame = null;
    clearSpectatorGame();
    app.forceRebuild = false;
    hideConnectionBanner();
    endConnecting();
    setView('home');
    hideResult();
    clearUrlRoom();
    setDocumentTitle(null);
    switchHomeTab('create');
  }
  function copyText(text, successMessage) {
    function fallback() {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(area);
      showToast(ok ? successMessage : '复制失败，请手动复制。', ok ? 'ok' : 'warn', 2600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast(successMessage, 'ok', 2200);
      }).catch(fallback);
    } else {
      fallback();
    }
  }
  function inviteLink() {
    const code = app.room ? app.room.code : roomParam();
    const path = window.location.pathname.endsWith('/') ? window.location.pathname : window.location.pathname + '/';
    return window.location.origin + path + '?room=' + encodeURIComponent(code);
  }

  /* ---------------- Wiring ---------------- */
  function bindUi() {
    $('homeName').addEventListener('input', function () {
      if ($('homeName').value.length > 16) $('homeName').value = $('homeName').value.slice(0, 16);
      setHomeName($('homeName').value);
    });
    $('homeRoom').addEventListener('input', function () {
      const value = normalizeCode($('homeRoom').value).slice(0, 5);
      $('homeRoom').value = value;
    });
    $('homeRoom').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        $('btnJoin').click();
      }
    });
    $('tabCreate').addEventListener('click', function () { switchHomeTab('create'); });
    $('tabJoin').addEventListener('click', function () { switchHomeTab('join'); });
    $('homeMaxPlayers').addEventListener('change', function () {
      app.homeMaxPlayers = Number($('homeMaxPlayers').value);
    });
    $('btnCreate').addEventListener('click', startCreate);
    $('btnJoin').addEventListener('click', startJoin);
    $('btnReady').addEventListener('click', function () {
      if (!app.you || !app.connected) return;
      sendMessage({ type: 'ready', ready: !app.you.ready });
    });
    $('btnStart').addEventListener('click', function () {
      sendMessage({ type: 'start' });
    });
    $('btnLeaveLobby').addEventListener('click', leaveRoom);
    $('btnQuitGame').addEventListener('click', leaveRoom);
    $('btnCopyCode').addEventListener('click', function () {
      if (!app.room) return;
      copyText(app.room.code, '房间码已复制。');
    });
    $('btnCopyLink').addEventListener('click', function () {
      if (!app.room) return;
      copyText(inviteLink(), '邀请链接已复制。');
    });
    $('hostRolePlayer').addEventListener('click', function () {
      if (!app.connected) return;
      sendMessage({ type: 'hostRole', role: 'player' });
    });
    $('hostRoleSpectator').addEventListener('click', function () {
      if (!app.connected) return;
      sendMessage({ type: 'hostRole', role: 'spectator' });
    });
    $('lobbyMaxPlayers').addEventListener('change', function () {
      if (!app.connected || !app.room) return;
      const value = Number($('lobbyMaxPlayers').value);
      if (!Number.isInteger(value) || value === app.room.maxPlayers) return;
      sendMessage({ type: 'maxPlayers', maxPlayers: value });
    });
    $('kickCancel').addEventListener('click', closeKickConfirm);
    $('kickConfirmBtn').addEventListener('click', confirmKick);
    $('kickConfirm').addEventListener('click', function (event) {
      if (event.target === this) closeKickConfirm();
    });
    document.addEventListener('click', function (event) {
      const target = event.target;
      const trigger = target && target.closest ? target.closest('.emoji-trigger') : null;
      if (trigger) {
        event.preventDefault();
        toggleStickerPicker();
        return;
      }
      const picker = $('stickerPicker');
      if (picker && !picker.hidden && target && target.closest && !target.closest('#stickerPicker')) {
        closeStickerPicker();
      }
    });
    $('stickerPickerClose').addEventListener('click', closeStickerPicker);
    const brand = document.querySelector('.online-topbar .brand');
    if (brand) {
      brand.addEventListener('click', function (event) {
        if (app.room && app.view !== 'home') {
          event.preventDefault();
          leaveRoom();
        }
      });
    }
    window.addEventListener('online', function () {
      if (app.session && app.view !== 'home' && !socket) scheduleReconnect();
    });
    window.addEventListener('beforeunload', function () {
      if (socket) {
        socket._stopReconnect = true;
      }
    });
  }
  function init() {
    initTheme();
    loadHomeName();
    bindUi();
    renderStickerPicker();
    updateHomeControls();
    renderHomeSettings();
    clockTimer = setInterval(updateClock, 250);
    loadMeta();
  }

  window.VocabOnline = {
    version: app.version,
    getState: function () {
      return {
        view: app.view,
        code: app.room ? app.room.code : null,
        phase: app.room ? app.room.phase : null,
        connected: app.connected
      };
    }
  };

  document.addEventListener('DOMContentLoaded', init);
})();
