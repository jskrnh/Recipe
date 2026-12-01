# jasRecipe

**Paste a cooking video link. Get the written recipe.** A free, MIT-licensed, self-hostable alternative to ClipRecipe.

Works with TikTok, Instagram, YouTube (incl. Shorts), Facebook, Pinterest and any recipe blog, plus pasted caption text.

## How it extracts (AI only if needed)

| Step | What it does | AI? |
|---|---|---|
| 1 | Reads the `schema.org/Recipe` data that most recipe blogs publish | No |
| 2 | Follows recipe-blog links in a video's description and reads the recipe there | No |
| 3 | Parses ingredients and steps written in the caption or description, using rules | No |
| 4 | Sends a messy caption or YouTube transcript to an **open-weight model** | Yes, Llama 3.1 8B |

Step 4 uses **Cloudflare Workers AI** (Meta Llama 3.1, plus M2M100 for translation), which comes with a free daily allowance. You can also point it at **your own Ollama / llama.cpp / vLLM server**, or turn AI off completely. Results are cached for 7 days, so a link only uses AI once.

## Features

- Ingredient checklist, numbered steps you tap to mark done, equipment, tips
- Servings scaler, with **Original / US / Metric** conversion (oven temperatures too)
- Several dishes in one video → shown as tabs you switch between ("deck")
- Translation into 20+ languages (open-source M2M100)
- Edit any field, add tags, a 1–5 star rating and personal notes
- Library kept in your browser, with search, tag filter and sort
- Export a recipe as Print/PDF, .txt, .md or JSON. Export the library as JSON or CSV, print it as a cookbook, or import a JSON export
- Share links that hold the whole recipe (compressed), so nothing is stored on a server. Also WhatsApp, email and the native share sheet
- Installable PWA: Add to Home Screen, works offline, and Android **Share → jasRecipe** from TikTok or Instagram

## Run locally

```bash
npm i
npm test          # 13 tests, network mocked
npx wrangler dev  # http://localhost:8787
```

## Deploy (Cloudflare free plan)

```bash
npx wrangler login
npx wrangler deploy
```

Then add a custom domain (e.g. `recipe.example.com`) under the Worker → Settings → Domains & Routes.
For auto-deploy, add the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repo secrets; `.github/workflows/deploy.yml` will test and deploy on every push to `main`.

### AI options (`wrangler.toml`)

- **Default:** the `[ai]` binding runs `@cf/meta/llama-3.1-8b-instruct-fast`
- **No AI:** remove the `[ai]` block or set `AI_DISABLED = "true"`
- **Your own model:** set `OPENAI_COMPAT_URL` (e.g. `https://ollama.example.com/v1`) and `OPENAI_COMPAT_MODEL`

## Limits

- Private, deleted or login-only posts can't be read. Instagram often hides captions from logged-out visitors; when that happens, use **Paste text**.
- Audio isn't transcribed. YouTube captions are used when they exist. For silent TikTok or Instagram videos with no caption, there is nothing to read.
- AI output can be wrong. If a creator never states amounts, the app won't invent them.

## Project layout

```
src/worker.js    API routes (/api/extract, /api/translate, /api/health) + static assets
src/extract.js   JSON-LD reader, platform readers, caption heuristics
src/ai.js        Open-source model calls (Workers AI or OpenAI-compatible)
public/          Frontend (vanilla JS, no build step), PWA manifest, service worker
test/            node:test suite
```

MIT © jskrnh
