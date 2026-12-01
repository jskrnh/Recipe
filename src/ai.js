// Open-source AI, used only when the rule-based extractors fail.
// Option A (default): Cloudflare Workers AI binding "AI" running Meta Llama (open weights, free daily allowance).
// Option B: any OpenAI-compatible server running an open model, e.g. Ollama / llama.cpp / vLLM:
//   OPENAI_COMPAT_URL = "https://ollama.example.com/v1", OPENAI_COMPAT_MODEL = "llama3.1:8b"
import { cleanRecipe } from './extract.js';

export const DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
export const TRANSLATE_MODEL = '@cf/meta/m2m100-1.2b';

export function aiAvailable(env = {}) {
  if (String(env.AI_DISABLED || '') === 'true') return false;
  return Boolean(env.AI || env.OPENAI_COMPAT_URL);
}

const SYSTEM = `You turn cooking video captions, descriptions and transcripts into written recipes.
Reply with ONLY a JSON object, no prose, in exactly this shape:
{"recipes":[{"title":"","servings":null,"prepTime":"","cookTime":"","totalTime":"","ingredients":["2 cups flour"],"steps":["Preheat the oven to 200°C."],"equipment":["baking sheet"],"tips":[]}]}
Rules:
- Use only what the text states or clearly implies. Never invent quantities: if no amount is given, write just the ingredient name.
- One ingredient per array item, with its amount and unit first.
- Steps are short imperative sentences in order.
- If the text contains several separate dishes, return one recipe object per dish.
- servings is a number or null. Times are short text like "15 min".
- If there is no recipe at all, return {"recipes":[]}.`;

async function chat(env, messages, maxTokens = 2048) {
  if (env.OPENAI_COMPAT_URL) {
    const res = await fetch(env.OPENAI_COMPAT_URL.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env.OPENAI_COMPAT_KEY ? { authorization: `Bearer ${env.OPENAI_COMPAT_KEY}` } : {}),
      },
      body: JSON.stringify({ model: env.OPENAI_COMPAT_MODEL || 'llama3.1:8b', messages, temperature: 0.1, max_tokens: maxTokens }),
    });
    if (!res.ok) throw new Error(`AI server error ${res.status}`);
    const j = await res.json();
    return j.choices?.[0]?.message?.content ?? '';
  }
  const out = await env.AI.run(env.AI_MODEL || DEFAULT_MODEL, { messages, max_tokens: maxTokens, temperature: 0.1 });
  return typeof out?.response === 'string' ? out.response : JSON.stringify(out?.response ?? out ?? '');
}

export function parseJsonLoose(s) {
  const str = String(s || '').replace(/```(?:json)?/gi, '');
  const start = str.indexOf('{');
  const end = str.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(str.slice(start, end + 1));
  } catch {
    try {
      return JSON.parse(str.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

export async function aiExtract({ title, text }, env) {
  const input = `VIDEO TITLE: ${title || '(none)'}\n\n${String(text || '').slice(0, 14000)}`;
  const raw = await chat(env, [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: input },
  ]);
  const j = parseJsonLoose(raw);
  const list = Array.isArray(j?.recipes) ? j.recipes : j?.title ? [j] : [];
  return list
    .map((r) => cleanRecipe({ ...r, title: r.title || title }))
    .filter((r) => r.ingredients.length || r.steps.length);
}

// Translate an array of strings with Meta's open-source M2M100 model (Workers AI),
// or the OpenAI-compatible server if that is what's configured.
export async function translateLines(lines, target, source, env) {
  const items = lines.map((l) => String(l ?? ''));
  if (!env.AI && env.OPENAI_COMPAT_URL) {
    const raw = await chat(env, [
      { role: 'system', content: `Translate each string in the JSON array to language code "${target}". Keep numbers and units. Reply with ONLY {"t":[...]} with the same number of items.` },
      { role: 'user', content: JSON.stringify(items) },
    ], 4096);
    const j = parseJsonLoose(raw);
    if (Array.isArray(j?.t) && j.t.length === items.length) return j.t.map(String);
    throw new Error('Translation failed');
  }
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const k = i++;
      const text = items[k];
      if (!text.trim() || /^[\d\s.,/½¼¾⅓⅔-]+$/.test(text)) { out[k] = text; continue; }
      const prefix = text.startsWith('## ') ? '## ' : '';
      try {
        const r = await env.AI.run(env.TRANSLATE_MODEL || TRANSLATE_MODEL, { text: text.slice(prefix.length), source_lang: source || 'en', target_lang: target });
        out[k] = prefix + (r?.translated_text || text);
      } catch {
        out[k] = text;
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}
