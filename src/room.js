import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  validateSettings,
  pickBoard,
  MATCH_COOLDOWN_MS,
  MISS_COOLDOWN_MS,
  REACTIONS
} from './banks.js';

const STORAGE_KEY = 'room';
const ROOM_TTL_MS = 30 * 60 * 1000;
const MAX_MESSAGE_BYTES = 8192;
const NAME_MAX = 16;
const FEED_LIMIT = 30;
const COOLDOWN_GRACE_MS = 300;
const REACTION_MIN_INTERVAL_MS = 450;
const ROLE_PLAYER = 'player';
const ROLE_SPECTATOR = 'spectator';
const KICK_CLOSE_CODE = 4006;

function sanitizeName(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
}

function sanitizeClientId(value) {
  const id = String(value == null ? '' : value).trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : '';
}

function randomBytesHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function newPlayerId() {
  return 'p_' + randomBytesHex(10);
}

function newToken() {
  return randomBytesHex(24);
}

function normalizeCode(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function validCode(value) {
  return /^[A-Z0-9]{4,8}$/.test(value);
}

function jsonResponse(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });
}

function sendJson(ws, message) {
  if (!ws) return false;
  try {
    ws.send(JSON.stringify(message));
    return true;
  } catch (err) {
    return false;
  }
}

function closeSocket(ws, code, reason) {
  if (!ws) return;
  try {
    ws.close(code || 1000, reason || '');
  } catch (err) {
    /* 已关闭 */
  }
}

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function nextNumber(players) {
  for (let i = 1; i <= MAX_PLAYERS; i++) {
    if (!players.some((p) => p.number === i)) return i;
  }
  return players.length + 1;
}

function activeMembers(state) {
  return (state.players || []).filter((p) => !p.leftRoom);
}

function activePlayers(state) {
  return activeMembers(state).filter((p) => p.role === ROLE_PLAYER);
}

function hostSpectatorOf(state) {
  return activeMembers(state).find((p) => p.role === ROLE_SPECTATOR && p.id === state.hostId) || null;
}

function now() {
  return Date.now();
}

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.state = null;
    this.playersBySocket = new Map();
    this.socketsByPlayer = new Map();
    this.queue = Promise.resolve();
    this.ready = this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get(STORAGE_KEY);
      if (saved && typeof saved === 'object') {
        this.state = saved;
        if (!Array.isArray(this.state.players)) this.state.players = [];
        if (!Array.isArray(this.state.feed)) this.state.feed = [];
        if (!Number.isFinite(this.state.feedSeq)) this.state.feedSeq = 0;
        if (!Array.isArray(this.state.kickedClients)) this.state.kickedClients = [];
        if (!Array.isArray(this.state.kickedNames)) this.state.kickedNames = [];
        const knownNumbers = new Set();
        for (const player of this.state.players) {
          if (player.role !== ROLE_PLAYER && player.role !== ROLE_SPECTATOR) {
            player.role = ROLE_PLAYER;
          }
          if (!Number.isFinite(player.lastReactionAt)) player.lastReactionAt = 0;
          if (typeof player.clientId !== 'string') player.clientId = '';
          if (typeof player.rematch !== 'boolean') player.rematch = false;
          if (player.number != null) knownNumbers.add(player.number);
        }
        for (const player of this.state.players) {
          player.connected = false;
          /* 只有当前房主可以坐观战席；旧状态或异常状态里的其他观战者转回玩家。 */
          if (player.role === ROLE_SPECTATOR && player.id !== this.state.hostId) {
            player.role = ROLE_PLAYER;
          }
          if (player.role === ROLE_PLAYER && player.number == null) {
            let n = 1;
            while (knownNumbers.has(n)) n++;
            player.number = n;
            knownNumbers.add(n);
          }
        }
        if (this.state.round && Array.isArray(this.state.round.participants)) {
          for (const participant of this.state.round.participants) {
            if (!Array.isArray(participant.clearedKeys)) {
              participant.clearedKeys = [];
              const cleared = Math.max(0, Math.min(toInt(participant.cleared, 0), toInt(participant.total, 0)));
              for (let k = 0; k < cleared; k++) participant.clearedKeys.push(k);
            }
            if (!Number.isFinite(participant.nextActionAt)) participant.nextActionAt = 0;
          }
        }
      }
    });
  }

  enqueue(task) {
    const run = this.queue.then(task, task).catch((err) => {
      console.error('[room] task failed', err && err.stack ? err.stack : err);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname !== '/ws' && url.pathname !== '/online/ws') {
      return jsonResponse({ ok: false, error: 'NOT_FOUND' }, 404);
    }
    if (request.headers.get('Upgrade') !== 'websocket') {
      return jsonResponse({ ok: false, error: 'UPGRADE_REQUIRED' }, 426);
    }
    if (url.searchParams.get('mode') && !['create', 'join', 'resume'].includes(url.searchParams.get('mode'))) {
      return jsonResponse({ ok: false, error: 'BAD_MODE' }, 400);
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    await this.handleHandshake(server, url);
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleHandshake(ws, url) {
    const mode = url.searchParams.get('mode') || 'join';
    const code = normalizeCode(url.searchParams.get('code'));
    if (!validCode(code)) {
      this.rejectSocket(ws, 'INVALID_CODE', '房间码无效。');
      return;
    }
    const name = sanitizeName(url.searchParams.get('name'));
    const clientId = sanitizeClientId(url.searchParams.get('clientId'));

    if (mode === 'create') {
      if (this.state && (this.state.players || []).length > 0) {
        this.rejectSocket(ws, 'ROOM_EXISTS', '这个房间码已经被占用。');
        return;
      }
      if (!name) {
        this.rejectSocket(ws, 'BAD_NAME', '请先填写昵称。');
        return;
      }
      const maxPlayers = toInt(url.searchParams.get('maxPlayers'), 0);
      if (!Number.isInteger(maxPlayers) || maxPlayers < MIN_PLAYERS || maxPlayers > MAX_PLAYERS) {
        this.rejectSocket(ws, 'BAD_MAX_PLAYERS', '房间人数只能是 2 到 10 人。');
        return;
      }
      let settingsInput = null;
      try {
        settingsInput = JSON.parse(url.searchParams.get('settings') || 'null');
      } catch (err) {
        settingsInput = null;
      }
      const checked = validateSettings(settingsInput);
      if (!checked.ok) {
        this.rejectSocket(ws, 'BAD_SETTINGS', checked.error);
        return;
      }
      const host = {
        id: newPlayerId(),
        token: newToken(),
        name,
        role: ROLE_PLAYER,
        number: 1,
        ready: true,
        connected: true,
        leftRoom: false,
        joinedAt: now(),
        lastReactionAt: 0,
        clientId,
        rematch: false
      };
      this.state = {
        version: 1,
        code,
        createdAt: now(),
        updatedAt: now(),
        lastActivityAt: now(),
        hostId: host.id,
        maxPlayers,
        settings: checked.settings,
        phase: 'lobby',
        players: [host],
        round: null,
        feed: [],
        feedSeq: 0,
        kickedClients: [],
        kickedNames: []
      };
      this.attachSocket(ws, host);
      await this.persist();
      this.sendSession(ws, host);
      this.sendStateToPlayer(ws, host);
      return;
    }

    if (mode === 'resume') {
      if (this.state && clientId && this.state.kickedClients.includes(clientId)) {
        this.rejectSocket(ws, 'KICKED', '你已经被房主移出这个房间。');
        return;
      }
      const playerId = String(url.searchParams.get('playerId') || '');
      const token = String(url.searchParams.get('token') || '');
      const player = this.state && (this.state.players || []).find((p) => p.id === playerId && p.token === token && !p.leftRoom);
      if (!player) {
        this.rejectSocket(ws, 'RESUME_INVALID', '这个座位已经失效，请重新加入房间。');
        return;
      }
      const old = this.socketsByPlayer.get(player.id);
      if (old) {
        this.playersBySocket.delete(old);
        this.socketsByPlayer.delete(player.id);
        this.removeSocketListeners(old);
        closeSocket(old, 4001, 'replaced');
      }
      player.connected = true;
      this.attachSocket(ws, player);
      this.ensureHost();
      await this.persist();
      this.sendSession(ws, player);
      this.broadcastState();
      return;
    }

    if (!this.state) {
      this.rejectSocket(ws, 'ROOM_NOT_FOUND', '房间不存在，请检查房间码。');
      return;
    }
    if (this.state.code !== code) {
      this.rejectSocket(ws, 'ROOM_NOT_FOUND', '房间不存在，请检查房间码。');
      return;
    }
    if (!name) {
      this.rejectSocket(ws, 'BAD_NAME', '请先填写昵称。');
      return;
    }
    if ((clientId && this.state.kickedClients.includes(clientId)) ||
        this.state.kickedNames.includes(name.toLowerCase())) {
      this.rejectSocket(ws, 'KICKED', '你已经被房主移出这个房间。');
      return;
    }
    if (this.state.phase !== 'lobby') {
      this.rejectSocket(ws, 'ROOM_STARTED', '这局已经开始，等房主结束本局后再加入。');
      return;
    }
    if (activePlayers(this.state).length >= this.state.maxPlayers) {
      this.rejectSocket(ws, 'ROOM_FULL', '房间人数已满。');
      return;
    }
    if (activeMembers(this.state).some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      this.rejectSocket(ws, 'NAME_TAKEN', '这个昵称已经被占用，请换一个。');
      return;
    }
    const player = {
      id: newPlayerId(),
      token: newToken(),
      name,
      role: ROLE_PLAYER,
      number: nextNumber(activePlayers(this.state)),
      ready: false,
      connected: true,
      leftRoom: false,
      joinedAt: now(),
      lastReactionAt: 0,
      clientId,
      rematch: false
    };
    this.state.players.push(player);
    this.attachSocket(ws, player);
    this.ensureHost();
    await this.persist();
    this.sendSession(ws, player);
    this.broadcastState();
  }

  rejectSocket(ws, code, message) {
    sendJson(ws, { type: 'error', code, message });
    closeSocket(ws, 4000 + (this.errorCodeNumber(code) || 1), message);
  }

  errorCodeNumber(code) {
    const map = {
      INVALID_CODE: 1,
      ROOM_EXISTS: 2,
      BAD_NAME: 3,
      BAD_MAX_PLAYERS: 4,
      BAD_SETTINGS: 5,
      RESUME_INVALID: 6,
      ROOM_NOT_FOUND: 7,
      ROOM_STARTED: 8,
      ROOM_FULL: 9,
      NAME_TAKEN: 10,
      KICKED: 11
    };
    return map[code] || 99;
  }

  attachSocket(ws, player) {
    this.playersBySocket.set(ws, player.id);
    this.socketsByPlayer.set(player.id, ws);
    player.connected = true;

    const messageListener = (event) => {
      this.enqueue(() => this.handleMessage(ws, player.id, event.data));
    };
    const closeListener = () => {
      this.enqueue(() => this.handleSocketClose(ws, player.id));
    };
    const errorListener = () => {
      /* close 事件会统一处理 */
    };
    ws.addEventListener('message', messageListener);
    ws.addEventListener('close', closeListener);
    ws.addEventListener('error', errorListener);
    ws._vocabListeners = { messageListener, closeListener, errorListener };
  }

  removeSocketListeners(ws) {
    const listeners = ws && ws._vocabListeners;
    if (!listeners) return;
    try { ws.removeEventListener('message', listeners.messageListener); } catch (err) { /* ignore */ }
    try { ws.removeEventListener('close', listeners.closeListener); } catch (err) { /* ignore */ }
    try { ws.removeEventListener('error', listeners.errorListener); } catch (err) { /* ignore */ }
    delete ws._vocabListeners;
  }

  disconnectMember(memberId, code, reason) {
    const ws = this.socketsByPlayer.get(memberId);
    if (!ws) return;
    this.playersBySocket.delete(ws);
    this.socketsByPlayer.delete(memberId);
    this.removeSocketListeners(ws);
    closeSocket(ws, code, reason);
  }

  sendSession(ws, player) {
    sendJson(ws, {
      type: 'session',
      code: this.state.code,
      playerId: player.id,
      token: player.token
    });
  }

  playerById(id) {
    return this.state ? (this.state.players || []).find((p) => p.id === id) : null;
  }

  participantById(round, id) {
    return round && Array.isArray(round.participants)
      ? round.participants.find((p) => p.id === id)
      : null;
  }

  progressFor(playerId) {
    const participant = this.participantById(this.state && this.state.round, playerId);
    if (!participant) {
      return { cleared: 0, total: 0, left: 0, errors: 0, combo: 0, maxCombo: 0, finishedAt: null };
    }
    return {
      cleared: participant.cleared,
      total: participant.total,
      left: Math.max(0, participant.total - participant.cleared),
      errors: participant.errors,
      combo: participant.combo,
      maxCombo: participant.maxCombo,
      finishedAt: participant.finishedAt,
      clearedKeys: Array.isArray(participant.clearedKeys) ? participant.clearedKeys.slice() : [],
      nextActionAt: participant.nextActionAt || 0
    };
  }

  buildRoomSnapshot() {
    const state = this.state;
    const round = state.round;
    const spectator = hostSpectatorOf(state);
    return {
      code: state.code,
      phase: state.phase,
      hostId: state.hostId,
      maxPlayers: state.maxPlayers,
      settings: state.settings,
      players: activePlayers(state)
        .slice()
        .sort((a, b) => a.number - b.number)
        .map((player) => ({
          id: player.id,
          name: player.name,
          number: player.number,
          ready: !!player.ready,
          connected: !!player.connected,
          leftRoom: !!player.leftRoom,
          isHost: player.id === state.hostId,
          rematch: !!player.rematch,
          progress: this.progressFor(player.id)
        })),
      spectator: spectator ? {
        id: spectator.id,
        name: spectator.name,
        role: ROLE_SPECTATOR,
        connected: !!spectator.connected,
        isHost: spectator.id === state.hostId,
        rematch: !!spectator.rematch,
        joinedAt: spectator.joinedAt || 0
      } : null,
      feed: Array.isArray(state.feed) ? state.feed.slice(-FEED_LIMIT) : [],
      round: round ? {
        id: round.id,
        startedAt: round.startedAt,
        endedAt: round.endedAt || null,
        finished: !!round.finished,
        winnerId: round.winnerId || null,
        winnerName: round.winnerName || null,
        elapsedMs: round.elapsedMs == null ? null : round.elapsedMs,
        settings: round.settings,
        bankName: round.bankName,
        ranking: Array.isArray(round.ranking) ? round.ranking : []
      } : null
    };
  }

  buildYou(player) {
    const round = this.state && this.state.round;
    const participant = this.participantById(round, player.id);
    const out = {
      id: player.id,
      name: player.name,
      number: player.number,
      role: player.role || ROLE_PLAYER,
      isHost: player.id === this.state.hostId,
      ready: !!player.ready,
      rematch: !!player.rematch,
      progress: this.progressFor(player.id)
    };
    if (this.state.phase === 'playing' && participant) {
      out.board = participant.words;
    }
    if (player.role === ROLE_SPECTATOR && round && ['playing', 'finished'].includes(this.state.phase)) {
      out.spectatorBoards = round.participants.map((item) => ({
        id: item.id,
        name: item.name,
        number: item.number,
        words: item.words,
        total: item.total,
        cleared: item.cleared,
        errors: item.errors,
        combo: item.combo,
        maxCombo: item.maxCombo,
        finishedAt: item.finishedAt,
        clearedKeys: Array.isArray(item.clearedKeys) ? item.clearedKeys.slice() : [],
        nextActionAt: item.nextActionAt || 0
      }));
    }
    return out;
  }

  sendStateToPlayer(ws, player) {
    if (!this.state) return;
    sendJson(ws, {
      type: 'state',
      serverNow: now(),
      room: this.buildRoomSnapshot(),
      you: this.buildYou(player)
    });
  }

  broadcastState() {
    if (!this.state) return;
    for (const [playerId, ws] of this.socketsByPlayer.entries()) {
      const player = this.playerById(playerId);
      if (!player) continue;
      this.sendStateToPlayer(ws, player);
    }
  }

  notify(ws, code, message) {
    sendJson(ws, { type: 'error', code, message });
  }

  pushFeed(event) {
    if (!this.state) return null;
    const item = Object.assign({
      id: ++this.state.feedSeq,
      at: now()
    }, event);
    if (!Array.isArray(this.state.feed)) this.state.feed = [];
    this.state.feed.push(item);
    if (this.state.feed.length > FEED_LIMIT) {
      this.state.feed = this.state.feed.slice(-FEED_LIMIT);
    }
    return item;
  }

  broadcastReaction(player, sticker) {
    const payload = {
      type: 'reaction',
      playerId: player.id,
      name: player.name,
      role: player.role || ROLE_PLAYER,
      number: player.number == null ? null : player.number,
      sticker,
      at: now()
    };
    for (const [playerId, ws] of this.socketsByPlayer.entries()) {
      const member = this.playerById(playerId);
      if (!member) continue;
      sendJson(ws, payload);
    }
  }

  senderFromSocket(ws) {
    const id = this.playersBySocket.get(ws);
    if (!id) return null;
    return this.playerById(id);
  }

  async handleMessage(ws, playerId, raw) {
    if (!this.state) return;
    const player = this.playerById(playerId);
    if (!player || player.leftRoom) return;
    if (this.socketsByPlayer.get(playerId) !== ws) return;

    let text;
    if (typeof raw === 'string') text = raw;
    else {
      try { text = new TextDecoder().decode(raw); } catch (err) { return; }
    }
    if (typeof text !== 'string' || text.length > MAX_MESSAGE_BYTES) {
      this.notify(ws, 'BAD_MESSAGE', '消息过大或格式无效。');
      return;
    }
    let message;
    try {
      message = JSON.parse(text);
    } catch (err) {
      this.notify(ws, 'BAD_MESSAGE', '消息不是有效 JSON。');
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      this.notify(ws, 'BAD_MESSAGE', '消息格式无效。');
      return;
    }

    switch (message.type) {
      case 'ready':
        await this.onReady(ws, player, message);
        break;
      case 'settings':
        await this.onSettings(ws, player, message);
        break;
      case 'maxPlayers':
        await this.onMaxPlayers(ws, player, message);
        break;
      case 'start':
        await this.onStart(ws, player);
        break;
      case 'rematch':
        await this.onRematch(ws, player, message);
        break;
      case 'kick':
        await this.onKick(ws, player, message);
        break;
      case 'toLobby':
        await this.onToLobby(ws, player);
        break;
      case 'progress':
        await this.onProgress(ws, player, message);
        break;
      case 'hostRole':
        await this.onHostRole(ws, player, message);
        break;
      case 'reaction':
        await this.onReaction(ws, player, message);
        break;
      case 'leave':
        await this.onLeave(ws, player, true);
        break;
      default:
        this.notify(ws, 'UNKNOWN_TYPE', '未知消息类型。');
    }
  }

  async onReady(ws, player, message) {
    if (this.state.phase !== 'lobby') return;
    if (player.role !== ROLE_PLAYER) return;
    if (player.id === this.state.hostId) {
      player.ready = true;
    } else {
      player.ready = !!message.ready;
    }
    await this.persist();
    this.broadcastState();
  }

  async onHostRole(ws, player, message) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以切换自己的参赛身份。');
      return;
    }
    if (this.state.phase !== 'lobby') {
      this.notify(ws, 'NOT_IN_LOBBY', '只能在房间里切换参赛或观战，请等本局结束。');
      return;
    }
    if (message.role !== ROLE_PLAYER && message.role !== ROLE_SPECTATOR) {
      this.notify(ws, 'BAD_ROLE', '观战身份无效。');
      return;
    }
    if (player.role === message.role) return;
    if (message.role === ROLE_SPECTATOR) {
      player.role = ROLE_SPECTATOR;
      player.number = null;
      player.ready = false;
    } else {
      const players = activePlayers(this.state);
      if (players.length >= this.state.maxPlayers) {
        this.notify(ws, 'ROOM_FULL', '玩家名额已满，先让一位玩家离开再切回参赛。');
        return;
      }
      player.role = ROLE_PLAYER;
      player.number = nextNumber(players);
      player.ready = true;
    }
    await this.persist();
    this.broadcastState();
  }

  async onReaction(ws, player, message) {
    const sticker = typeof message.sticker === 'string' ? message.sticker : '';
    if (!REACTIONS.some((item) => item.id === sticker)) {
      this.notify(ws, 'BAD_REACTION', '这个表情不可用。');
      return;
    }
    const ts = now();
    if (ts - (player.lastReactionAt || 0) < REACTION_MIN_INTERVAL_MS) return;
    player.lastReactionAt = ts;
    this.pushFeed({
      type: 'reaction',
      playerId: player.id,
      name: player.name,
      number: player.number,
      sticker
    });
    this.broadcastReaction(player, sticker);
    await this.persist();
    this.broadcastState();
  }

  async onSettings(ws, player, message) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以修改设置。');
      return;
    }
    if (this.state.phase !== 'lobby') {
      this.notify(ws, 'NOT_IN_LOBBY', '开始游戏后不能修改设置，请等本局结束返回房间。');
      return;
    }
    const checked = validateSettings(message.settings);
    if (!checked.ok) {
      this.notify(ws, 'BAD_SETTINGS', checked.error);
      return;
    }
    this.state.settings = checked.settings;
    await this.persist();
    this.broadcastState();
  }

  async onMaxPlayers(ws, player, message) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以修改玩家名额。');
      return;
    }
    if (this.state.phase !== 'lobby') {
      this.notify(ws, 'NOT_IN_LOBBY', '只能在大厅修改玩家名额。');
      return;
    }
    const value = Number(message.maxPlayers);
    if (!Number.isInteger(value) || value < MIN_PLAYERS || value > MAX_PLAYERS) {
      this.notify(ws, 'BAD_MAX_PLAYERS', '玩家名额只能是 2 到 10 人。');
      return;
    }
    const current = activePlayers(this.state).length;
    if (value < current) {
      this.notify(ws, 'BAD_MAX_PLAYERS', '玩家名额不能少于当前 ' + current + ' 名玩家。');
      return;
    }
    if (value === this.state.maxPlayers) return;
    this.state.maxPlayers = value;
    await this.persist();
    this.broadcastState();
  }

  async onStart(ws, player) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以开始游戏。');
      return;
    }
    if (this.state.phase !== 'lobby') {
      this.notify(ws, 'NOT_IN_LOBBY', '要等全员确认再来一局；房主也可以先返回房间。');
      return;
    }
    await this.startRound(ws);
  }

  async onRematch(ws, player, message) {
    if (this.state.phase !== 'finished') {
      this.notify(ws, 'NOT_IN_LOBBY', '当前不是结算等待界面。');
      return;
    }
    player.rematch = !!message.confirm;
    const started = await this.maybeStartRematch(ws);
    if (started) return;
    await this.persist();
    this.broadcastState();
  }

  async onKick(ws, player, message) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以踢人。');
      return;
    }
    const target = this.playerById(String(message.playerId || ''));
    if (!target || target.leftRoom) {
      this.notify(ws, 'NOT_FOUND', '这个玩家已经不在房间里了。');
      return;
    }
    if (target.id === player.id) {
      this.notify(ws, 'BAD_KICK', '不能踢出自己。');
      return;
    }
    const phase = this.state.phase;
    this.disconnectMember(target.id, KICK_CLOSE_CODE, 'kicked');
    this.state.players = this.state.players.filter((p) => p.id !== target.id);
    if (target.clientId && !this.state.kickedClients.includes(target.clientId)) {
      this.state.kickedClients.push(target.clientId);
    }
    const lowerName = target.name.toLowerCase();
    if (!this.state.kickedNames.includes(lowerName)) {
      this.state.kickedNames.push(lowerName);
    }
    if (phase === 'playing' && this.state.round) {
      this.state.round.participants = this.state.round.participants.filter((p) => p.id !== target.id);
      if (activePlayers(this.state).length < MIN_PLAYERS) {
        this.state.phase = 'lobby';
        this.state.round = null;
        this.state.feed = [];
        for (const member of this.state.players) {
          member.ready = member.role === ROLE_PLAYER && member.id === this.state.hostId;
          member.rematch = false;
        }
      }
    } else if (phase === 'finished') {
      const started = await this.maybeStartRematch(ws);
      if (started) return;
    }
    await this.persist();
    this.broadcastState();
  }

  async maybeStartRematch(ws) {
    if (!this.state || this.state.phase !== 'finished' || !this.state.round) return false;
    const members = activeMembers(this.state);
    if (!members.length || !members.every((p) => p.rematch)) return false;
    await this.startRound(ws);
    return this.state.phase === 'playing';
  }

  async startRound(ws) {
    const state = this.state;
    const players = activePlayers(state);
    const connectedPlayers = players.filter((p) => p.connected);
    if (players.length < MIN_PLAYERS || connectedPlayers.length < MIN_PLAYERS) {
      this.notify(ws, 'NOT_ENOUGH_PLAYERS', '至少需要 2 名玩家在线才能开始。');
      return;
    }
    if (state.phase === 'lobby') {
      const notReady = connectedPlayers.find((p) => !p.ready);
      if (notReady) {
        this.notify(ws, 'NOT_READY', '还有玩家没有准备：' + notReady.name);
        return;
      }
    }
    const checked = validateSettings(state.settings);
    if (!checked.ok) {
      this.notify(ws, 'BAD_SETTINGS', checked.error);
      return;
    }
    const startedAt = now();
    const participants = [];
    for (const player of players) {
      let picked;
      try {
        picked = pickBoard(checked.settings);
      } catch (err) {
        this.notify(ws, 'BAD_SETTINGS', err && err.message ? err.message : '无法生成题板。');
        return;
      }
      participants.push({
        id: player.id,
        name: player.name,
        number: player.number,
        words: picked.words,
        total: picked.words.length,
        cleared: 0,
        clearedKeys: [],
        errors: 0,
        combo: 0,
        maxCombo: 0,
        finishedAt: null,
        nextActionAt: 0
      });
    }
    state.settings = checked.settings;
    state.phase = 'playing';
    state.feed = [];
    state.round = {
      id: 'r_' + randomBytesHex(8),
      startedAt,
      endedAt: null,
      finished: false,
      winnerId: null,
      winnerName: null,
      elapsedMs: null,
      settings: checked.settings,
      bankName: checked.settings.bankName,
      participants,
      ranking: []
    };
    for (const player of state.players) {
      player.ready = player.role === ROLE_PLAYER && player.id === state.hostId;
      player.rematch = false;
    }
    await this.persist();
    this.broadcastState();
  }

  async onProgress(ws, player, message) {
    if (this.state.phase !== 'playing' || !this.state.round || this.state.round.finished) return;
    const participant = this.participantById(this.state.round, player.id);
    if (!participant) return;
    if (message.event !== 'match' && message.event !== 'miss') {
      this.notify(ws, 'BAD_PROGRESS', '操作结果无效。');
      this.sendStateToPlayer(ws, player);
      return;
    }
    const ts = now();
    if (participant.nextActionAt && ts < participant.nextActionAt - COOLDOWN_GRACE_MS) {
      this.notify(ws, 'COOLDOWN', '操作太快，等冷却结束再试。');
      this.sendStateToPlayer(ws, player);
      return;
    }
    if (message.event === 'match') {
      if (!Array.isArray(participant.clearedKeys)) participant.clearedKeys = [];
      const key = Number(message.matchedKey);
      if (!Number.isInteger(key) || key < 0 || key >= participant.total || participant.clearedKeys.includes(key)) {
        this.notify(ws, 'BAD_MATCH', '配对结果无效。');
        this.sendStateToPlayer(ws, player);
        return;
      }
      participant.clearedKeys.push(key);
      participant.cleared = participant.clearedKeys.length;
      participant.combo = Math.max(0, participant.combo) + 1;
      participant.maxCombo = Math.max(participant.maxCombo, participant.combo);
      participant.nextActionAt = ts + MATCH_COOLDOWN_MS;
      const left = Math.max(0, participant.total - participant.cleared);
      this.pushFeed({
        type: 'match',
        playerId: player.id,
        name: player.name,
        number: player.number,
        left,
        combo: participant.combo
      });
      if (participant.cleared >= participant.total) {
        participant.finishedAt = Math.max(0, ts - this.state.round.startedAt);
        this.finishRound(player.id);
      }
    } else {
      participant.errors = Math.min(1000000, Math.max(0, participant.errors) + 1);
      participant.combo = 0;
      participant.nextActionAt = ts + MISS_COOLDOWN_MS;
      this.pushFeed({
        type: 'miss',
        playerId: player.id,
        name: player.name,
        number: player.number,
        errors: participant.errors
      });
    }
    await this.persist();
    this.broadcastState();
  }

  finishRound(winnerId) {
    const state = this.state;
    const round = state.round;
    if (!round || round.finished) return;
    const endedAt = now();
    const winner = round.participants.find((p) => p.id === winnerId);
    if (!winner) return;
    round.finished = true;
    round.endedAt = endedAt;
    round.elapsedMs = Math.max(0, endedAt - round.startedAt);
    round.winnerId = winner.id;
    round.winnerName = winner.name;
    const ranking = round.participants.map((participant) => ({
      id: participant.id,
      name: participant.name,
      number: participant.number,
      cleared: participant.cleared,
      total: participant.total,
      left: Math.max(0, participant.total - participant.cleared),
      errors: participant.errors,
      maxCombo: participant.maxCombo,
      finishedAt: participant.finishedAt
    }));
    ranking.sort((a, b) => {
      if (a.left !== b.left) return a.left - b.left;
      const af = a.finishedAt == null ? Infinity : a.finishedAt;
      const bf = b.finishedAt == null ? Infinity : b.finishedAt;
      if (af !== bf) return af - bf;
      if (a.errors !== b.errors) return a.errors - b.errors;
      return a.number - b.number;
    });
    round.ranking = ranking;
    state.phase = 'finished';
    this.pushFeed({
      type: 'finish',
      playerId: winner.id,
      name: winner.name,
      number: winner.number,
      elapsedMs: round.elapsedMs
    });
    for (const player of state.players) {
      player.ready = player.role === ROLE_PLAYER && player.id === state.hostId;
      player.rematch = false;
    }
    this.ensureHost();
  }

  async onToLobby(ws, player) {
    if (player.id !== this.state.hostId) {
      this.notify(ws, 'HOST_ONLY', '只有房主可以返回房间。');
      return;
    }
    if (this.state.phase !== 'finished') return;
    this.state.phase = 'lobby';
    this.state.round = null;
    this.state.feed = [];
    for (const p of this.state.players) {
      p.ready = p.role === ROLE_PLAYER && p.id === this.state.hostId;
      p.rematch = false;
    }
    this.ensureHost();
    await this.persist();
    this.broadcastState();
  }

  async onLeave(ws, player, explicit) {
    if (explicit) {
      const wasHost = player.id === this.state.hostId;
      const roundId = this.state.round && this.state.round.id;
      this.playersBySocket.delete(ws);
      if (this.socketsByPlayer.get(player.id) === ws) this.socketsByPlayer.delete(player.id);
      this.removeSocketListeners(ws);
      closeSocket(ws, 1000, 'left');
      this.state.players = this.state.players.filter((p) => p.id !== player.id);
      if (wasHost && this.state.phase === 'finished') {
        this.ensureHost();
      }
      if (!this.state.players.length) {
        await this.destroyRoom();
        return;
      }
      this.ensureHost();
      if (this.state.phase === 'finished') {
        const started = await this.maybeStartRematch(null);
        if (started) return;
      }
      await this.persist();
      this.broadcastState();
    }
  }

  async handleSocketClose(ws) {
    const playerId = this.playersBySocket.get(ws);
    if (!playerId) return;
    this.playersBySocket.delete(ws);
    if (this.socketsByPlayer.get(playerId) === ws) {
      this.socketsByPlayer.delete(playerId);
      const player = this.playerById(playerId);
      if (player) player.connected = false;
    }
    if (!this.state) return;
    this.ensureHost();
    if (this.state.phase === 'finished') {
      await this.maybeStartRematch(null);
    }
    if (this.socketsByPlayer.size === 0) {
      /* 保留房间一段时间，供断线重连 */
    }
    await this.persist();
    this.broadcastState();
  }

  ensureHost() {
    if (!this.state || this.state.phase === 'playing') return;
    const members = activeMembers(this.state);
    if (!members.length) return;
    const current = members.find((p) => p.id === this.state.hostId);
    if (current && current.connected) return;
    const connected = activePlayers(this.state)
      .filter((p) => p.connected)
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
    const nextHost = connected[0];
    if (!nextHost) return;
    if (current && current.role === ROLE_SPECTATOR && current.id !== nextHost.id) {
      this.state.players = this.state.players.filter((p) => p.id !== current.id);
    }
    this.state.hostId = nextHost.id;
    nextHost.ready = true;
  }

  async persist() {
    if (!this.state) return;
    this.state.updatedAt = now();
    this.state.lastActivityAt = now();
    await this.ctx.storage.put(STORAGE_KEY, this.state);
    try {
      await this.ctx.storage.setAlarm(now() + ROOM_TTL_MS);
    } catch (err) {
      /* 某些测试环境不支持 alarm，不影响房间功能 */
    }
  }

  async destroyRoom() {
    if (this.state) {
      for (const ws of Array.from(this.playersBySocket.keys())) {
        closeSocket(ws, 4004, 'room closed');
      }
      for (const ws of Array.from(this.socketsByPlayer.values())) {
        closeSocket(ws, 4004, 'room closed');
      }
      this.playersBySocket.clear();
      this.socketsByPlayer.clear();
    }
    this.state = null;
    try { await this.ctx.storage.deleteAll(); } catch (err) { /* ignore */ }
    try { await this.ctx.storage.deleteAlarm(); } catch (err) { /* ignore */ }
  }

  async alarm() {
    await this.ready;
    if (!this.state) return;
    if (!this.socketsByPlayer.size && now() - (this.state.lastActivityAt || 0) >= ROOM_TTL_MS - 1000) {
      await this.destroyRoom();
      return;
    }
    try {
      await this.ctx.storage.setAlarm(now() + ROOM_TTL_MS);
    } catch (err) { /* ignore */ }
  }
}

export function roomMeta() {
  return { minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS };
}
