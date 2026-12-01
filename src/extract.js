// jasRecipe extraction pipeline.
// Order of attempts (cheapest first, AI last):
//   1. schema.org/Recipe JSON-LD on the page (most recipe blogs)          -> no AI
//   2. Recipe blog links found in a video description / caption           -> no AI
//   3. Rule-based parse of caption / description / transcript             -> no AI
//   4. Open-source LLM (Workers AI Llama, or any OpenAI-compatible server) -> only if needed

import { aiAvailable, aiExtract } from './ai.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_HTML = 4_000_000;

export class UserError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- fetching

export async function fetchText(url, headers = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'user-agent': UA,
      'accept-language': 'en-US,en;q=0.9',
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      ...headers,
    },
  });
  if (!res.ok) throw new UserError(`The site answered ${res.status} for ${new URL(url).hostname}.`, 502);
  const text = await res.text();
  return text.length > MAX_HTML ? text.slice(0, MAX_HTML) : text;
}

export function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  const m = s.match(/https?:\/\/\S+/i);
  if (m) s = m[0];
  else if (/^[\w.-]+\.[a-z]{2,}\//i.test(s)) s = 'https://' + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new UserError('That does not look like a link. Paste a full video or recipe URL.', 400);
  }
  if (!/^https?:$/.test(u.protocol)) throw new UserError('Only http(s) links are supported.', 400);
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/i.test(u.hostname) || !u.hostname.includes('.'))
    throw new UserError('That address is not allowed.', 400);
  return u;
}

export function detectPlatform(u) {
  const h = u.hostname.toLowerCase().replace(/^(www|m|mobile|vm|vt)\./, '');
  if (h === 'youtu.be' || h.endsWith('youtube.com')) return 'youtube';
  if (h.endsWith('tiktok.com')) return 'tiktok';
  if (h.endsWith('instagram.com')) return 'instagram';
  if (h.endsWith('facebook.com') || h === 'fb.watch') return 'facebook';
  if (h.includes('pinterest.') || h === 'pin.it') return 'pinterest';
  return 'web';
}

const SOCIAL = /(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|fb\.watch|pinterest\.|pin\.it|twitter\.com|x\.com|amzn\.|amazon\.|bit\.ly\/?$|linktr\.ee|patreon\.com|spotify\.com|threads\.net|snapchat\.com|ltk\.app|liketk\.it|shopmy|geni\.us)/i;

// ---------------------------------------------------------------- html helpers

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function stripTags(s) {
  return decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function htmlToText(html) {
  let s = String(html)
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|iframe|aside)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s)
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return s;
}

export function meta(html, key) {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${key.replace(/[:.]/g, '\\$&')}["'][^>]*>`,
    'i'
  );
  const tag = html.match(re)?.[0];
  if (!tag) return '';
  return decodeEntities(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? '').trim();
}

// Pull a JS object literal assigned to a variable (e.g. ytInitialPlayerResponse) out of a page.
export function extractJsonAfter(html, marker) {
  let i = html.indexOf(marker);
  while (i !== -1) {
    const start = html.indexOf('{', i + marker.length);
    if (start === -1) return null;
    // Must be the next non-space char after "=" / ":"
    const between = html.slice(i + marker.length, start);
    if (/^[\s=:]*$/.test(between)) {
      const end = matchBrace(html, start);
      if (end !== -1) {
        try {
          return JSON.parse(html.slice(start, end + 1));
        } catch {
          /* keep looking */
        }
      }
    }
    i = html.indexOf(marker, i + 1);
  }
  return null;
}

function matchBrace(s, start) {
  let depth = 0,
    inStr = false,
    q = '',
    esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === q) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      q = c;
    } else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function findLinks(text) {
  const out = [];
  for (const m of String(text).matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) {
    const link = m[0].replace(/[.,;!?]+$/, '');
    if (!SOCIAL.test(link) && !out.includes(link)) out.push(link);
  }
  return out;
}

// ---------------------------------------------------------------- schema.org Recipe

export function findJsonLdRecipes(html) {
  const found = [];
  for (const m of String(html).matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      try {
        data = JSON.parse(m[1].trim().replace(/[\u0000-\u001f]+/g, ' '));
      } catch {
        continue;
      }
    }
    walk(data, found);
  }
  return found;
}

function walk(node, found) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, found));
  const t = node['@type'];
  const types = Array.isArray(t) ? t : [t];
  if (types.some((x) => String(x).toLowerCase() === 'recipe')) found.push(node);
  if (node['@graph']) walk(node['@graph'], found);
  if (node.mainEntity) walk(node.mainEntity, found);
  if (node.itemListElement && !types.includes('Recipe')) walk(node.itemListElement, found);
  if (node.item) walk(node.item, found);
}

export function isoDuration(v) {
  if (!v) return '';
  const s = String(v);
  const m = s.match(/^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:\d+(?:\.\d+)?S)?)?$/i);
  if (!m) return stripTags(s);
  const d = +(m[1] || 0),
    h = +(m[2] || 0),
    min = Math.round(+(m[3] || 0));
  const totalMin = d * 1440 + h * 60 + min;
  if (!totalMin) return '';
  const H = Math.floor(totalMin / 60),
    M = totalMin % 60;
  return [H && `${H} hr`, M && `${M} min`].filter(Boolean).join(' ');
}

function textOf(x) {
  if (x == null) return '';
  if (typeof x === 'string' || typeof x === 'number') return stripTags(String(x));
  if (Array.isArray(x)) return x.map(textOf).filter(Boolean).join(', ');
  return stripTags(x.text || x.name || x['@value'] || '');
}

function imageOf(img) {
  if (!img) return '';
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) return imageOf(img[0]);
  return img.url || img.contentUrl || '';
}

function instructionsOf(x, out = []) {
  if (!x) return out;
  if (typeof x === 'string') {
    const clean = htmlToText(x);
    clean
      .split(/\n+/)
      .map((l) => l.replace(/^\s*(?:step\s*)?\d+[.)]\s*/i, '').replace(/^•\s*/, '').trim())
      .filter(Boolean)
      .forEach((l) => out.push(l));
    return out;
  }
  if (Array.isArray(x)) {
    x.forEach((i) => instructionsOf(i, out));
    return out;
  }
  const type = String(x['@type'] || '');
  if (/HowToSection/i.test(type) || (x.itemListElement && !x.text)) {
    if (x.name) out.push('## ' + stripTags(x.name));
    instructionsOf(x.itemListElement, out);
    return out;
  }
  const t = stripTags(x.text || x.name || '');
  if (t) out.push(t);
  return out;
}

export function parseServings(y) {
  const arr = Array.isArray(y) ? y : [y];
  for (const v of arr) {
    const n = String(v ?? '').match(/\d+/);
    if (n) return { servings: +n[0], yieldText: textOf(arr.find((a) => /\D/.test(String(a))) ?? v) };
  }
  return { servings: null, yieldText: textOf(y) };
}

export function normalizeSchemaRecipe(r) {
  const { servings, yieldText } = parseServings(r.recipeYield);
  const tags = [r.recipeCategory, r.recipeCuisine, r.keywords]
    .flatMap((k) => (Array.isArray(k) ? k : String(k || '').split(',')))
    .map((k) => stripTags(k).toLowerCase())
    .filter((k) => k && k.length < 30);
  return cleanRecipe({
    title: stripTags(r.name || r.headline || 'Untitled recipe'),
    description: stripTags(r.description || ''),
    image: imageOf(r.image),
    servings,
    yieldText,
    prepTime: isoDuration(r.prepTime),
    cookTime: isoDuration(r.cookTime),
    totalTime: isoDuration(r.totalTime),
    ingredients: (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : r.ingredients || []).map((i) =>
      stripTags(typeof i === 'string' ? i : textOf(i))
    ),
    steps: instructionsOf(r.recipeInstructions),
    equipment: (Array.isArray(r.tool) ? r.tool : r.tool ? [r.tool] : []).map(textOf),
    tips: [],
    tags: [...new Set(tags)].slice(0, 8),
    nutrition: r.nutrition?.calories ? { calories: stripTags(r.nutrition.calories) } : null,
  });
}

export function cleanRecipe(r) {
  const list = (a) => (Array.isArray(a) ? a : []).map((s) => String(s ?? '').trim()).filter(Boolean);
  return {
    title: String(r.title || 'Untitled recipe').trim(),
    description: String(r.description || '').trim(),
    image: r.image || '',
    servings: Number.isFinite(+r.servings) && +r.servings > 0 ? Math.round(+r.servings) : null,
    yieldText: r.yieldText || '',
    prepTime: r.prepTime || '',
    cookTime: r.cookTime || '',
    totalTime: r.totalTime || '',
    ingredients: list(r.ingredients),
    steps: list(r.steps),
    equipment: list(r.equipment),
    tips: list(r.tips),
    tags: list(r.tags),
    nutrition: r.nutrition || null,
  };
}

// ---------------------------------------------------------------- caption heuristics (no AI)

const QTY = '(?:\\d+\\s*\\/\\s*\\d+|\\d+(?:[.,]\\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚])';
const UNIT_WORDS =
  'cups?|c\\.|tbsps?|tbs|tablespoons?|tsps?|teaspoons?|grams?|g|kgs?|kilograms?|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|oz|ounces?|lbs?|pounds?|cloves?|pinch(?:es)?|dash(?:es)?|cans?|sticks?|slices?|pieces?|bunch(?:es)?|handfuls?|sprigs?|packets?|packages?|eggs?|large|medium|small|whole';
const ING_LINE = new RegExp(`^\\s*(?:[-•*▪️✅✔️🔸🔹➡️▫️◽]\\s*)?(?:${QTY}[\\s-]*(?:${QTY})?\\s*(?:${UNIT_WORDS})?\\b|(?:a|one|two|three)\\s+(?:${UNIT_WORDS})\\b)`, 'iu');
const ING_HEAD = /^\W*(ingredients?|ingredientes|you(?:'|’)ll need|what you need|shopping list)\b\W*$/iu;
const STEP_HEAD = /^\W*(instructions?|directions?|method|steps?|how to make( it)?|preparation|procedure|recipe steps)\b\W*$/iu;
const EQUIP_HEAD = /^\W*(equipment|tools?|you(?:'|’)ll also need)\b\W*$/iu;
const TIP_HEAD = /^\W*(tips?|notes?|chef'?s? notes?)\b\W*$/iu;
const STOP = /^\W*(follow|subscribe|music|song|#|links?|shop|affiliate|my (?:cookbook|book|merch)|order|use code|for more)/i;

function cleanLine(l) {
  return l
    .replace(/^\s*(?:[-•*▪️✅✔️🔸🔹➡️▫️◽]+|\d+[.)])\s*/u, '')
    .replace(/\s*#\w+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function heuristicParse(text, title = '') {
  const lines = String(text || '')
    .replace(/\r/g, '')
    .split(/\n|(?<=\.)\s+(?=\d+[.)]\s)/)
    .map((l) => l.trim())
    .filter(Boolean);
  const r = { title: title || '', ingredients: [], steps: [], equipment: [], tips: [] };
  let mode = null;
  for (const raw of lines) {
    if (ING_HEAD.test(raw)) { mode = 'ingredients'; continue; }
    if (STEP_HEAD.test(raw)) { mode = 'steps'; continue; }
    if (EQUIP_HEAD.test(raw)) { mode = 'equipment'; continue; }
    if (TIP_HEAD.test(raw)) { mode = 'tips'; continue; }
    if (STOP.test(raw) && mode) { mode = null; continue; }
    const line = cleanLine(raw);
    if (!line || line.length < 2) continue;
    // Sub-headers inside ingredients like "For the sauce:"
    if (mode === 'ingredients' && /^(for the|sauce|dough|filling|topping|marinade|glaze|dressing)\b.*:?$/i.test(line) && line.length < 40 && !ING_LINE.test(raw)) {
      r.ingredients.push('## ' + line.replace(/:$/, ''));
      continue;
    }
    if (mode) { r[mode].push(line); continue; }
    // No header seen yet: guess by shape
    if (/^\s*(?:step\s*)?\d+[.)]\s+\S/i.test(raw) && line.split(' ').length > 3) r.steps.push(line);
    else if (ING_LINE.test(raw) && line.length < 90) r.ingredients.push(line);
  }
  if (!r.title) {
    const first = lines.find((l) => !ING_LINE.test(l) && l.length > 3 && l.length < 90);
    r.title = first ? cleanLine(first).replace(/[!.:]+$/, '') : 'Untitled recipe';
  }
  return cleanRecipe(r);
}

export function isGoodRecipe(r) {
  const ings = r.ingredients.filter((i) => !i.startsWith('## '));
  return ings.length >= 3 && r.steps.length >= 2;
}

// ---------------------------------------------------------------- platform readers

export function youtubeId(u) {
  if (u.hostname.includes('youtu.be')) return u.pathname.slice(1).split('/')[0];
  const v = u.searchParams.get('v');
  if (v) return v;
  const m = u.pathname.match(/\/(shorts|embed|live|v)\/([\w-]{6,})/);
  return m ? m[2] : null;
}

async function readYouTube(u) {
  const id = youtubeId(u);
  if (!id) throw new UserError('Could not find the YouTube video ID in that link.', 400);
  const watch = `https://www.youtube.com/watch?v=${id}`;
  const out = { url: watch, platform: 'youtube', title: '', author: '', thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, text: '', transcript: '' };
  let pr = null;
  try {
    const html = await fetchText(watch + '&hl=en', { cookie: 'CONSENT=YES+cb; SOCS=CAI' });
    pr = extractJsonAfter(html, 'ytInitialPlayerResponse');
    if (!pr) {
      out.title = meta(html, 'og:title');
      out.text = meta(html, 'og:description');
    }
  } catch { /* fall back to oEmbed */ }
  if (pr?.videoDetails) {
    out.title = pr.videoDetails.title || '';
    out.author = pr.videoDetails.author || '';
    out.text = pr.videoDetails.shortDescription || '';
    out.lengthSeconds = +pr.videoDetails.lengthSeconds || 0;
    const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const track = tracks.find((t) => /^en/.test(t.languageCode) && t.kind !== 'asr') || tracks.find((t) => /^en/.test(t.languageCode)) || tracks[0];
    if (track?.baseUrl) {
      try {
        const j = JSON.parse(await fetchText(track.baseUrl + '&fmt=json3'));
        out.transcript = (j.events || [])
          .map((e) => (e.segs || []).map((s) => s.utf8).join(''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
      } catch { /* captions are optional */ }
    }
  }
  if (!out.title) {
    try {
      const o = JSON.parse(await fetchText(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`));
      out.title = o.title || '';
      out.author = o.author_name || '';
    } catch { /* ignore */ }
  }
  if (!out.title && !out.text) throw new UserError('YouTube did not return this video. It may be private, age-restricted or deleted.');
  return out;
}

async function readTikTok(u) {
  const out = { url: u.href, platform: 'tiktok', title: '', author: '', thumbnail: '', text: '' };
  try {
    const o = JSON.parse(await fetchText(`https://www.tiktok.com/oembed?url=${encodeURIComponent(u.href)}`));
    out.text = o.title || '';
    out.author = o.author_name || '';
    out.thumbnail = o.thumbnail_url || '';
  } catch { /* try page */ }
  if (!out.text) {
    const html = await fetchText(u.href);
    const data = extractJsonAfter(html, '"__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">') ;
    const desc = data?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct?.desc;
    out.text = desc || meta(html, 'og:description') || meta(html, 'description');
    out.thumbnail ||= meta(html, 'og:image');
  }
  if (!out.text) throw new UserError('TikTok did not share the caption for this video (private or removed?). Try pasting the caption text instead.');
  out.title = out.text.split('\n')[0].replace(/#\w+/g, '').trim().slice(0, 90);
  return out;
}

async function readInstagram(u) {
  const code = u.pathname.match(/\/(p|reel|reels|tv)\/([\w-]+)/)?.[2];
  const out = { url: u.href, platform: 'instagram', title: '', author: '', thumbnail: '', text: '' };
  if (code) {
    try {
      const html = await fetchText(`https://www.instagram.com/p/${code}/embed/captioned/`);
      const cap = html.match(/class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/i)?.[1];
      if (cap) {
        out.text = htmlToText(cap.replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/i, ''));
        out.author = stripTags(html.match(/class="UsernameText"[^>]*>([\s\S]*?)</i)?.[1] || '');
      }
      out.thumbnail = decodeEntities(html.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/i)?.[1] || '');
    } catch { /* try main page */ }
  }
  if (!out.text) {
    try {
      const html = await fetchText(u.href);
      const d = meta(html, 'og:description') || meta(html, 'description');
      out.text = d.replace(/^[\d,.kKmM]+ likes?, [\d,.kKmM]+ comments? - [^:]+:\s*/i, '').replace(/^"|"\.?$/g, '');
      out.thumbnail ||= meta(html, 'og:image');
    } catch { /* ignore */ }
  }
  if (!out.text) throw new UserError('Instagram hides this post from logged-out visitors. Open it, copy the caption, and use "Paste text" instead.');
  out.title = out.text.split('\n')[0].replace(/#\w+/g, '').trim().slice(0, 90);
  return out;
}

async function readGenericSocial(u, platform) {
  const html = await fetchText(u.href);
  const recipes = findJsonLdRecipes(html);
  return {
    url: u.href,
    platform,
    html,
    recipes,
    title: meta(html, 'og:title') || stripTags(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || ''),
    author: '',
    thumbnail: meta(html, 'og:image'),
    text: meta(html, 'og:description') || meta(html, 'description'),
  };
}

// ---------------------------------------------------------------- main entry

export async function tryRecipeLink(link) {
  try {
    const html = await fetchText(link);
    const found = findJsonLdRecipes(html);
    if (found.length) return found.map(normalizeSchemaRecipe);
  } catch { /* ignore */ }
  return null;
}

function result(src, recipes, method, ai, warnings = []) {
  const thumb = src.thumbnail || '';
  return {
    source: { url: src.url, platform: src.platform, title: src.title || '', author: src.author || '', thumbnail: thumb },
    recipes: recipes.map((r) => ({ ...r, image: r.image || thumb })),
    method,
    ai,
    warnings,
  };
}

export async function extractFromText(text, env, source = { url: '', platform: 'text', title: '' }) {
  const h = heuristicParse(text, source.title);
  if (isGoodRecipe(h)) return result(source, [h], 'caption', false);
  if (aiAvailable(env)) {
    const recipes = await aiExtract({ title: source.title, text }, env);
    if (recipes.length) return result(source, recipes, 'ai', true, ['Extracted by an AI model — double-check quantities.']);
  }
  if (h.ingredients.length || h.steps.length)
    return result(source, [h], 'caption', false, ['Only part of a recipe was found. Use Edit to fill in the rest.']);
  throw new UserError('No recipe found in that text.');
}

export async function extractRecipe(rawUrl, env = {}) {
  const u = normalizeUrl(rawUrl);
  const platform = detectPlatform(u);

  // 1. Plain recipe websites
  if (platform === 'web') {
    const html = await fetchText(u.href);
    const src = {
      url: u.href,
      platform,
      title: meta(html, 'og:title') || stripTags(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || ''),
      thumbnail: meta(html, 'og:image'),
      author: meta(html, 'author') || meta(html, 'og:site_name'),
    };
    const found = findJsonLdRecipes(html);
    if (found.length) return result(src, found.map(normalizeSchemaRecipe), 'schema', false);
    const body = htmlToText(html.match(/<(article|main)[\s\S]*?<\/\1>/i)?.[0] || html);
    return extractFromText(body.slice(0, 20000), env, src);
  }

  // 2. Social platforms
  let src;
  if (platform === 'youtube') src = await readYouTube(u);
  else if (platform === 'tiktok') src = await readTikTok(u);
  else if (platform === 'instagram') src = await readInstagram(u);
  else src = await readGenericSocial(u, platform);

  if (src.recipes?.length) return result(src, src.recipes.map(normalizeSchemaRecipe), 'schema', false);

  // 2a. Creator linked the written recipe? Use it — exact quantities, no AI.
  for (const link of findLinks(src.text).slice(0, 3)) {
    const linked = await tryRecipeLink(link);
    if (linked) return result({ ...src }, linked, 'linked-recipe', false, [`Taken from the recipe linked in the description: ${new URL(link).hostname}`]);
  }

  // 2b. Caption / description first, then add transcript for AI.
  const h = heuristicParse(src.text, src.title);
  if (isGoodRecipe(h)) return result(src, [h], 'caption', false);

  if (aiAvailable(env)) {
    const text = [src.text, src.transcript && `TRANSCRIPT:\n${src.transcript}`].filter(Boolean).join('\n\n');
    const recipes = await aiExtract({ title: src.title, text }, env);
    if (recipes.length) return result(src, recipes, 'ai', true, ['Extracted by an AI model — double-check quantities.']);
  }
  if (h.ingredients.length || h.steps.length)
    return result(src, [h], 'caption', false, ['Only part of a recipe was found in the caption. Use Edit to fill in the rest.']);
  throw new UserError("Couldn't find a recipe in this post's caption or description.");
}
