import { getMetadata } from './banks.js';
import { Room } from './room.js';

export { Room };

const SERVICE_NAME = '词汇消消乐 · 联机版';
const VERSION = '1.2.0';

function json(data, status, extraHeaders) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }, extraHeaders || {})
  });
}

function normalizeCode(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

async function handleApi(request, env, url) {
  if (url.pathname === '/online/api/health') {
    return json({
      ok: true,
      service: SERVICE_NAME,
      version: VERSION,
      capabilities: {
        rooms: true,
        websocket: true,
        reconnect: true,
        maxPlayers: 10,
        hostSpectator: true,
        activityFeed: true,
        reactions: true,
        actionCooldown: true,
        rematchConfirm: true,
        kick: true,
        changeMaxPlayers: true
      }
    });
  }
  if (url.pathname === '/online/api/meta') {
    return json(getMetadata(), 200, { 'cache-control': 'public, max-age=300' });
  }
  return json({ ok: false, error: 'NOT_FOUND' }, 404);
}

async function handleSocket(request, env, url) {
  if (request.headers.get('Upgrade') !== 'websocket') {
    return json({ ok: false, error: 'UPGRADE_REQUIRED' }, 426);
  }
  const code = normalizeCode(url.searchParams.get('code'));
  if (!/^[A-Z0-9]{4,8}$/.test(code)) {
    return json({ ok: false, error: 'INVALID_CODE' }, 400);
  }
  const id = env.ROOMS.idFromName(code);
  const stub = env.ROOMS.get(id);
  return stub.fetch(request);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/ws') {
        return await handleSocket(request, env, url);
      }
      if (url.pathname === '/online/ws') {
        return await handleSocket(request, env, url);
      }
      if (url.pathname === '/online/api/health' || url.pathname === '/online/api/meta') {
        return await handleApi(request, env, url);
      }
      if (url.pathname === '/api/health') {
        return json({
          ok: true,
          service: '词汇消消乐 · 单机版托管',
          version: VERSION,
          capabilities: { wordBanks: false, rooms: false },
          hosting: 'cloudflare'
        });
      }
      if (url.pathname === '/online') {
        return Response.redirect(url.origin + '/online/' + (url.search || ''), 308);
      }
      if (url.pathname.startsWith('/online/api/')) {
        return json({ ok: false, error: 'NOT_FOUND' }, 404);
      }
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      return await env.ASSETS.fetch(request);
    } catch (err) {
      if (url.pathname === '/online/ws' || url.pathname === '/ws' ||
          url.pathname.startsWith('/online/api/') || url.pathname.startsWith('/api/')) {
        return json({ ok: false, error: 'INTERNAL_ERROR' }, 500);
      }
      throw err;
    }
  }
};
