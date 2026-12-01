import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRecipe, extractFromText, heuristicParse, isoDuration, findJsonLdRecipes, normalizeUrl } from '../src/extract.js';
import { transformIngredient, transformStep, parseIngredient } from '../public/units.js';
import worker from '../src/worker.js';

const BLOG = `<html><head><title>Best Chili</title><meta property="og:image" content="https://x.com/c.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":["Recipe"],"name":"Best Chili &amp; Beans","recipeYield":["6","6 bowls"],"prepTime":"PT15M","cookTime":"PT1H","totalTime":"PT1H15M","recipeIngredient":["2 lb ground beef","1 (15 oz) can kidney beans","2 tbsp chili powder"],"recipeInstructions":[{"@type":"HowToSection","name":"Cook","itemListElement":[{"@type":"HowToStep","text":"Brown the beef."},{"@type":"HowToStep","text":"Add beans and simmer at 350°F."}]}],"recipeCategory":"Dinner","keywords":"chili, beef"}]}</script></head><body></body></html>`;

const TIKTOK_CAPTION = `Crispy garlic noodles 🍜 #fyp #noodles
Ingredients:
- 200g noodles
- 3 tbsp butter
- 6 cloves garlic
- 2 tbsp soy sauce
- 1 tbsp oyster sauce
Instructions:
1. Boil the noodles until just tender.
2. Melt butter and fry the garlic until golden.
3. Toss everything with the sauces and serve.
Follow for more!`;

function mockFetch(routes) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    for (const [pat, body] of routes) {
      if (u.includes(pat)) return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

test('ISO durations', () => {
  assert.equal(isoDuration('PT1H15M'), '1 hr 15 min');
  assert.equal(isoDuration('PT90M'), '1 hr 30 min');
  assert.equal(isoDuration('P0DT0H20M'), '20 min');
});

test('blog JSON-LD → recipe, no AI', async () => {
  mockFetch([['myblog.com', BLOG]]);
  const r = await extractRecipe('https://myblog.com/chili', {});
  assert.equal(r.method, 'schema');
  assert.equal(r.ai, false);
  const rec = r.recipes[0];
  assert.equal(rec.title, 'Best Chili & Beans');
  assert.equal(rec.servings, 6);
  assert.equal(rec.totalTime, '1 hr 15 min');
  assert.deepEqual(rec.steps, ['## Cook', 'Brown the beef.', 'Add beans and simmer at 350°F.']);
  assert.ok(rec.tags.includes('chili'));
  assert.equal(rec.image, 'https://x.com/c.jpg');
});

test('TikTok caption parsed by rules, no AI', async () => {
  mockFetch([['tiktok.com/oembed', { title: TIKTOK_CAPTION, author_name: 'chefjo', thumbnail_url: 'https://t/1.jpg' }]]);
  let aiCalled = false;
  const r = await extractRecipe('https://www.tiktok.com/@chefjo/video/123', { AI: { run: async () => { aiCalled = true; } } });
  assert.equal(r.method, 'caption');
  assert.equal(aiCalled, false);
  assert.equal(r.recipes[0].ingredients.length, 5);
  assert.equal(r.recipes[0].steps.length, 3);
  assert.equal(r.recipes[0].title, 'Crispy garlic noodles 🍜');
  assert.ok(!r.recipes[0].steps.some((s) => /follow/i.test(s)));
});

test('YouTube description links to blog → uses linked recipe', async () => {
  const pr = { videoDetails: { title: 'Chili video', author: 'Chef', shortDescription: 'Full recipe: https://myblog.com/chili\nMy merch: https://amzn.to/x', lengthSeconds: '600' } };
  mockFetch([['youtube.com/watch', `<script>var ytInitialPlayerResponse = ${JSON.stringify(pr)};</script>`], ['myblog.com', BLOG]]);
  const r = await extractRecipe('https://youtu.be/abcdefghijk', {});
  assert.equal(r.method, 'linked-recipe');
  assert.equal(r.source.platform, 'youtube');
  assert.equal(r.recipes[0].servings, 6);
});

test('Messy caption → open-source AI fallback (mocked), multi-dish', async () => {
  mockFetch([['tiktok.com/oembed', { title: 'ok so tonight im doing a quick salmon thing w some rice, honestly just eyeball the soy and honey lol', author_name: 'x' }]]);
  const env = {
    AI: {
      run: async (model, input) => {
        assert.match(model, /llama/);
        assert.ok(input.messages[1].content.includes('salmon'));
        return { response: 'Sure! ```json\n{"recipes":[{"title":"Honey Soy Salmon","servings":2,"ingredients":["salmon","soy sauce","honey"],"steps":["Glaze salmon.","Bake."]},{"title":"Rice","ingredients":["1 cup rice"],"steps":["Cook rice."]}]}\n```' };
      },
    },
  };
  const r = await extractRecipe('https://www.tiktok.com/@x/video/9', env);
  assert.equal(r.method, 'ai');
  assert.equal(r.ai, true);
  assert.equal(r.recipes.length, 2);
  assert.equal(r.recipes[0].servings, 2);
});

test('No AI configured + messy caption → clear error', async () => {
  mockFetch([['tiktok.com/oembed', { title: 'vibes only tonight', author_name: 'x' }]]);
  await assert.rejects(() => extractRecipe('https://www.tiktok.com/@x/video/9', {}), /Couldn't find a recipe/);
});

test('Instagram embed caption', async () => {
  const html = `<div class="Caption"><a class="CaptionUsername">chef</a>Easy pancakes<br>Ingredients<br>1 cup flour<br>1 egg<br>3/4 cup milk<br>Method<br>1. Whisk everything together well.<br>2. Fry on a hot pan until bubbles form.<div class="CaptionComments"></div></div>`;
  mockFetch([['/embed/captioned/', html]]);
  const r = await extractRecipe('https://www.instagram.com/reel/ABC123/', {});
  assert.equal(r.method, 'caption');
  assert.deepEqual(r.recipes[0].ingredients, ['1 cup flour', '1 egg', '3/4 cup milk']);
});

test('pasted text endpoint via worker', async () => {
  const req = new Request('https://x/api/extract', { method: 'POST', body: JSON.stringify({ text: TIKTOK_CAPTION }) });
  const res = await worker.fetch(req, { ASSETS: { fetch: () => new Response('') } }, { waitUntil() {} });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.recipes[0].ingredients.length, 5);
});

test('worker rejects bad / private URLs', async () => {
  for (const url of ['not a link', 'http://localhost/x', 'ftp://a.com/x']) {
    const res = await worker.fetch(new Request('https://x/api/extract', { method: 'POST', body: JSON.stringify({ url }) }), {}, { waitUntil() {} });
    assert.equal(res.status, 400, url);
  }
});

test('normalizeUrl pulls link out of shared text', () => {
  assert.equal(normalizeUrl('Check this out! https://vm.tiktok.com/ZM123/ so good').href, 'https://vm.tiktok.com/ZM123/');
});

test('units: parse, scale, convert', () => {
  assert.equal(parseIngredient('1 1/2 cups flour').qty, 1.5);
  assert.equal(transformIngredient('1 1/2 cups flour', 2), '3 cups flour');
  assert.equal(transformIngredient('½ tsp salt', 1, 'metric'), '2.5 ml salt');
  assert.equal(transformIngredient('2 cups milk', 1, 'metric'), '475 ml milk');
  assert.equal(transformIngredient('500 g chicken', 1, 'us'), '1⅛ lb chicken');
  assert.equal(transformIngredient('200g noodles', 1, 'us'), '7 oz noodles');
  assert.equal(transformIngredient('2-3 tbsp oil', 2), '4–6 tbsp oil');
  assert.equal(transformIngredient('3 eggs', 0.5), '1½ eggs');
  assert.equal(transformIngredient('1 (15 oz) can beans', 2), '2 (15 oz) can beans');
  assert.equal(transformIngredient('Salt to taste', 3), 'Salt to taste');
  assert.equal(transformIngredient('1 T sugar', 1, 'metric'), '15 ml sugar');
  assert.equal(transformIngredient('1 large egg', 2), '2 large egg');
  assert.equal(transformStep('Bake at 350°F for 20 min', 'metric'), 'Bake at 175°C for 20 min');
  assert.equal(transformStep('Bake at 200 C', 'us'), 'Bake at 390°F');
});

test('heuristics without headers', () => {
  const r = heuristicParse('Best brownies\n200g chocolate\n100g butter\n2 eggs\n1. Melt the chocolate and butter together.\n2. Beat in eggs and bake for 25 minutes.');
  assert.equal(r.title, 'Best brownies');
  assert.equal(r.ingredients.length, 3);
  assert.equal(r.steps.length, 2);
});

test('JSON-LD in array form', () => {
  const html = `<script type="application/ld+json">[{"@type":"Recipe","name":"A","recipeIngredient":["x"],"recipeInstructions":"Step one.\\nStep two."}]</script>`;
  assert.equal(findJsonLdRecipes(html).length, 1);
});
