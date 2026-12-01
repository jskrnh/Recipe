# jasRecipe — Release Notes

**Website:** https://recipe.jskrnh.xyz (planned, live after the first Cloudflare deploy) · **Code:** https://github.com/jskrnh/jasRecipe

## v1.0.0 — 2026-12-01

First release: an open-source alternative to ClipRecipe.

**Extraction**
- Links from TikTok, Instagram (posts/reels), YouTube (videos/Shorts), Facebook, Pinterest and recipe blogs, or pasted caption text
- Rules first: schema.org recipe data, then linked recipe blogs, then caption parsing. Open-source AI (Llama 3.1 on Workers AI, or your own Ollama) runs only when those fail
- Pulls YouTube captions to give the AI more to work with
- Several dishes in one video become tabs
- 7-day result cache, so the same link never uses AI quota twice

**Recipe view**
- Servings scaler, Original/US/Metric units (including oven °F/°C), ingredient checklist, steps you can tick off
- Translation into 20+ languages with open-source M2M100
- Editing, tags, star rating, personal notes

**Library & sharing**
- Library stored in the browser, with search, tags and sort. Export as JSON or CSV, print as a cookbook, import JSON
- Per-recipe export: Print/PDF, TXT, Markdown, JSON, copy
- Self-contained share links, WhatsApp, email, native share
- PWA: install to home screen, works offline, Android share target

**Known limits**
- No audio transcription; login-only Instagram posts need Paste text
