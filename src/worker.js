import { extractRecipe, extractFromText, UserError } from './extract.js';
import { aiAvailable, translateLines } from './ai.js';

const CACHE_SECONDS = 60 * 60 * 24 * 7;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

async function readBody(req) {
  try {
    return await req.json();
  } catch {
    throw new UserError('Body must be JSON.', 400);
  }
}

async function handleExtract(req, env, ctx) {
  const body = await readBody(req);
  if (body.text) {
    const text = String(body.text).slice(0, 20000);
    if (text.trim().length < 20) throw new UserError('Paste a bit more text — the full caption or recipe.', 400);
    return json(await extractFromText(text, env, { url: '', platform: 'text', title: String(body.title || '') }));
  }
  if (!body.url) throw new UserError('Paste a link first.', 400);

  // Cache successful extractions so repeat links never spend AI quota twice.
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request('https://cache.jasrecipe/extract?u=' + encodeURIComponent(String(body.url).trim()));
  if (cache && !body.fresh) {
    const hit = await cache.match(key);
    if (hit) return new Response(hit.body, hit);
  }
  const data = await extractRecipe(body.url, env);
  const res = json(data, 200);
  if (cache) {
    const toCache = new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${CACHE_SECONDS}` },
    });
    ctx.waitUntil(cache.put(key, toCache));
  }
  return res;
}

async function handleTranslate(req, env) {
  if (!aiAvailable(env)) throw new UserError('Translation needs the AI binding, which is turned off on this server.', 503);
  const body = await readBody(req);
  const lines = Array.isArray(body.lines) ? body.lines.slice(0, 120).map((s) => String(s).slice(0, 600)) : [];
  if (!lines.length) throw new UserError('Nothing to translate.', 400);
  const target = String(body.target || '').toLowerCase().slice(0, 5);
  if (!/^[a-z]{2,3}$/.test(target)) throw new UserError('Pick a language.', 400);
  return json({ lines: await translateLines(lines, target, String(body.source || 'en'), env) });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/health') return json({ ok: true, ai: aiAvailable(env) });
      if (url.pathname === '/api/extract' && req.method === 'POST') return await handleExtract(req, env, ctx);
      if (url.pathname === '/api/translate' && req.method === 'POST') return await handleTranslate(req, env);
      if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
      return env.ASSETS.fetch(req);
    } catch (err) {
      const status = err instanceof UserError ? err.status : 500;
      if (status === 500) console.error(err);
      return json({ error: status === 500 ? 'Something went wrong while reading that link. Try again, or paste the caption text.' : err.message }, status);
    }
  },
};
