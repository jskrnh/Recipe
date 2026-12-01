import { transformIngredient, transformStep } from './units.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LIB_KEY = 'jasrecipe.library.v1';
const PREF_KEY = 'jasrecipe.prefs.v1';
const LANGS = [['', 'Original language'], ['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['pl', 'Polski'], ['tr', 'Türkçe'], ['ru', 'Русский'], ['ar', 'العربية'], ['hi', 'हिन्दी'], ['pa', 'ਪੰਜਾਬੀ'], ['ur', 'اردو'], ['bn', 'বাংলা'], ['gu', 'ગુજરાતી'], ['zh', '中文'], ['ja', '日本語'], ['ko', '한국어'], ['vi', 'Tiếng Việt'], ['tl', 'Tagalog']];

// ------------------------------------------------------------------ storage
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function store(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; } catch { toast('Could not save — browser storage is full or blocked.'); return false; }
}
let library = load(LIB_KEY, []);
const prefs = load(PREF_KEY, { system: 'original' });
const saveLib = () => { store(LIB_KEY, library); updateCount(); };

// ------------------------------------------------------------------ state
let deck = [];   // recipes currently shown
let idx = 0;
let ui = freshUI();
function freshUI(doc) {
  return { servings: doc?.servings || null, system: prefs.system || 'original', lang: '', tr: null, checked: new Set(), done: new Set(), editing: false };
}
const cur = () => deck[idx];

// ------------------------------------------------------------------ helpers
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600);
}
function status(msg, err = false, busy = false) {
  const s = $('#status'); s.className = 'status' + (err ? ' err' : '');
  s.innerHTML = (busy ? '<span class="spinner"></span>' : '') + esc(msg);
}
async function api(path, body) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let j = {};
  try { j = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(j.error || `Server error ${res.status}`);
  return j;
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const plat = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', pinterest: 'Pinterest', web: 'Website', text: 'Pasted text' };
const methodLabel = { schema: 'Read from recipe data', 'linked-recipe': 'From linked recipe', caption: 'Parsed from caption', ai: 'Open-source AI' };

function download(name, text, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const slug = (s) => String(s || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'recipe';

// ------------------------------------------------------------------ views
function show(view) {
  for (const v of ['home', 'recipe', 'library']) $('#' + v).hidden = v !== view;
  if (view === 'library') renderLibrary();
  window.scrollTo({ top: 0 });
}
document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) {
    e.preventDefault();
    const v = nav.dataset.nav;
    history.pushState(null, '', v === 'library' ? '#library' : '#');
    show(v);
  }
  if (!e.target.closest('.menu')) document.querySelectorAll('.menu .list').forEach((l) => (l.hidden = true));
});

// ------------------------------------------------------------------ extraction
function openDeck(result) {
  deck = result.recipes.map((r) => ({
    ...r,
    source: result.source, method: result.method, ai: result.ai, warnings: result.warnings || [],
    tags: r.tags || [], rating: 0, notes: '',
  }));
  idx = 0; ui = freshUI(deck[0]);
  renderDeck(); renderCard(); show('recipe');
}

async function runExtract(payload) {
  const btns = document.querySelectorAll('#home button');
  btns.forEach((b) => (b.disabled = true));
  status(payload.text ? 'Reading your text…' : 'Fetching the post and looking for the recipe…', false, true);
  const slow = setTimeout(() => status('Still working — messy captions go to the open-source AI, which takes a few seconds…', false, true), 4000);
  try {
    const result = await api('/api/extract', payload);
    status('');
    openDeck(result);
    history.pushState(null, '', '#recipe');
  } catch (err) {
    status(err.message, true);
  } finally {
    clearTimeout(slow);
    btns.forEach((b) => (b.disabled = false));
  }
}

$('#extractForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const url = $('#urlInput').value.trim();
  if (!url) return status('Paste a link first.', true);
  runExtract({ url });
});
$('#textForm').addEventListener('submit', (e) => {
  e.preventDefault();
  runExtract({ text: $('#textInput').value });
});
$('#pasteToggle').addEventListener('click', () => { const f = $('#textForm'); f.hidden = !f.hidden; if (!f.hidden) $('#textInput').focus(); });
$('#urlInput').addEventListener('paste', () => setTimeout(() => { const v = $('#urlInput').value.trim(); if (/^https?:\/\//.test(v)) runExtract({ url: v }); }, 30));
$('#demoBtn').addEventListener('click', () => openDeck(DEMO));

// ------------------------------------------------------------------ recipe card
function renderDeck() {
  const d = $('#deck');
  d.hidden = deck.length < 2;
  d.innerHTML = deck.map((r, i) => `<button data-i="${i}" class="${i === idx ? 'on' : ''}">${esc(r.title)}</button>`).join('');
  d.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; idx = +b.dataset.i; ui = freshUI(cur()); renderDeck(); renderCard(); };
}

function view(doc) {
  // Apply translation, then scaling + units.
  const t = ui.tr || doc;
  const base = doc.servings || null;
  const factor = base && ui.servings ? ui.servings / base : 1;
  return {
    ...t,
    ingredients: t.ingredients.map((l) => transformIngredient(l, factor, ui.system)),
    steps: t.steps.map((s) => transformStep(s, ui.system)),
  };
}

function renderCard() {
  const doc = cur(); if (!doc) return;
  const card = $('#card');
  if (ui.editing) return renderEditor(card, doc);
  const v = view(doc);
  const saved = doc.id && library.some((r) => r.id === doc.id);
  const times = [['Prep', v.prepTime], ['Cook', v.cookTime], ['Total', v.totalTime]].filter((x) => x[1]);
  let stepNo = 0;
  card.innerHTML = `
    ${doc.image ? `<img class="cover" src="${esc(doc.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    <div class="inner">
      <h2>${esc(v.title)}</h2>
      ${v.description ? `<p class="desc">${esc(v.description)}</p>` : ''}
      <div class="src">
        ${doc.source?.url ? `<a href="${esc(doc.source.url)}" target="_blank" rel="noopener">${esc(plat[doc.source.platform] || 'Source')}${doc.source.author ? ' · ' + esc(doc.source.author) : ''}</a>` : `<span>${esc(plat[doc.source?.platform] || '')}</span>`}
        <span class="badge ${doc.ai ? 'ai' : ''}">${esc(methodLabel[doc.method] || doc.method || '')}</span>
        <span class="stars" aria-label="Rating">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" title="${n} star">${n <= (doc.rating || 0) ? '★' : '☆'}</button>`).join('')}</span>
      </div>
      ${(doc.warnings || []).map((w) => `<div class="warn">${esc(w)}</div>`).join('')}
      <div class="metas">
        ${times.map(([k, val]) => `<span><span class="k">${k}</span>${esc(val)}</span>`).join('')}
        <span class="stepper"><span class="k">Servings</span>
          <button data-sv="-1" aria-label="Fewer">−</button><b>${ui.servings ?? '—'}</b><button data-sv="1" aria-label="More">+</button>
        </span>
        <span class="seg" role="group" aria-label="Units">
          ${['original', 'us', 'metric'].map((s) => `<button data-sys="${s}" class="${ui.system === s ? 'on' : ''}">${s === 'original' ? 'Original' : s === 'us' ? 'US' : 'Metric'}</button>`).join('')}
        </span>
        <select id="langSel" aria-label="Translate">${LANGS.map(([c, n]) => `<option value="${c}" ${ui.lang === c ? 'selected' : ''}>${c ? n : '🌐 ' + n}</option>`).join('')}</select>
      </div>
      <div class="actions">
        <button class="primary" id="saveBtn">${saved ? '✓ Saved' : 'Save'}</button>
        <button id="editBtn">Edit</button>
        <span class="menu"><button data-menu="share">Share ▾</button>
          <div class="list" data-list="share" hidden>
            <button data-act="link">Copy share link</button>
            <button data-act="native">Share…</button>
            <button data-act="whatsapp">WhatsApp</button>
            <button data-act="email">Email</button>
          </div></span>
        <span class="menu"><button data-menu="export">Export ▾</button>
          <div class="list" data-list="export" hidden>
            <button data-act="print">Print / Save as PDF</button>
            <button data-act="txt">Plain text (.txt)</button>
            <button data-act="md">Markdown (.md)</button>
            <button data-act="json">JSON</button>
            <button data-act="copy">Copy text</button>
          </div></span>
        ${saved ? '<button id="delBtn">Delete</button>' : ''}
      </div>
      <div class="cols">
        <div>
          <h3>Ingredients</h3>
          <ul class="ings">${v.ingredients.map((l, i) => l.startsWith('## ')
            ? `<li class="head">${esc(l.slice(3))}</li>`
            : `<li class="${ui.checked.has(i) ? 'done' : ''}"><input type="checkbox" data-ing="${i}" ${ui.checked.has(i) ? 'checked' : ''} id="ing${i}"><label for="ing${i}"><span>${esc(l)}</span></label></li>`).join('') || '<li>No ingredients found — use Edit.</li>'}</ul>
          ${v.equipment.length ? `<h3>Equipment</h3><ul class="plain">${v.equipment.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        </div>
        <div>
          <h3>Directions</h3>
          <ol class="steps">${v.steps.map((s, i) => s.startsWith('## ')
            ? `<li class="head">${esc(s.slice(3))}</li>`
            : (stepNo++, `<li data-step="${i}" class="${ui.done.has(i) ? 'done' : ''}">${esc(s)}</li>`)).join('') || '<li class="head">No steps found — use Edit.</li>'}</ol>
          ${v.tips.length ? `<h3>Tips</h3><ul class="plain">${v.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <h3>Tags</h3>
          <div class="chips">${(doc.tags || []).map((t, i) => `<button class="chip x" data-untag="${i}" title="Remove tag">${esc(t)}</button>`).join('')}
            <input id="tagIn" placeholder="+ add tag" size="10" style="padding:.15rem .6rem;border-radius:99px"></div>
          ${doc.notes ? `<h3>Notes</h3><p>${esc(doc.notes)}</p>` : ''}
          ${doc.nutrition?.calories ? `<p class="desc">Calories: ${esc(doc.nutrition.calories)}</p>` : ''}
        </div>
      </div>
    </div>`;
}

$('#card').addEventListener('click', async (e) => {
  const doc = cur(); const t = e.target;
  const sv = t.closest('[data-sv]');
  if (sv) { const base = doc.servings || 1; ui.servings = Math.max(1, (ui.servings ?? base) + +sv.dataset.sv); if (!doc.servings) doc.servings = base; return renderCard(); }
  const sys = t.closest('[data-sys]');
  if (sys) { ui.system = prefs.system = sys.dataset.sys; store(PREF_KEY, prefs); return renderCard(); }
  const star = t.closest('[data-star]');
  if (star) { doc.rating = doc.rating === +star.dataset.star ? 0 : +star.dataset.star; persistIfSaved(doc); return renderCard(); }
  const step = t.closest('[data-step]');
  if (step) { const i = +step.dataset.step; ui.done.has(i) ? ui.done.delete(i) : ui.done.add(i); return renderCard(); }
  const un = t.closest('[data-untag]');
  if (un) { doc.tags.splice(+un.dataset.untag, 1); persistIfSaved(doc); return renderCard(); }
  const m = t.closest('[data-menu]');
  if (m) { const l = $(`[data-list="${m.dataset.menu}"]`); const open = l.hidden; document.querySelectorAll('.menu .list').forEach((x) => (x.hidden = true)); l.hidden = !open; return; }
  const act = t.closest('[data-act]');
  if (act) { document.querySelectorAll('.menu .list').forEach((x) => (x.hidden = true)); return doAction(act.dataset.act, doc); }
  if (t.id === 'saveBtn') return saveDoc(doc);
  if (t.id === 'editBtn') { ui.editing = true; return renderCard(); }
  if (t.id === 'delBtn') { if (confirm('Delete this recipe from your library?')) { library = library.filter((r) => r.id !== doc.id); delete doc.id; saveLib(); toast('Deleted'); renderCard(); } }
});
$('#card').addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.ing != null) { const i = +t.dataset.ing; t.checked ? ui.checked.add(i) : ui.checked.delete(i); return renderCard(); }
  if (t.id === 'langSel') return translate(t.value);
});
$('#card').addEventListener('keydown', (e) => {
  if (e.target.id === 'tagIn' && e.key === 'Enter') {
    const v = e.target.value.trim().toLowerCase(); const doc = cur();
    if (v && !doc.tags.includes(v)) { doc.tags.push(v); persistIfSaved(doc); }
    renderCard(); $('#tagIn')?.focus();
  }
});

function persistIfSaved(doc) {
  if (!doc.id) return;
  const i = library.findIndex((r) => r.id === doc.id);
  if (i >= 0) { library[i] = { ...doc }; saveLib(); }
}
function saveDoc(doc) {
  if (doc.id && library.some((r) => r.id === doc.id)) return toast('Already in your library');
  doc.id = uid(); doc.savedAt = Date.now();
  library.unshift({ ...doc }); saveLib(); toast('Saved to your library'); renderCard();
}

// ------------------------------------------------------------------ edit
function renderEditor(card, d) {
  card.innerHTML = `<div class="inner edit">
    <h2>Edit recipe</h2>
    <label>Title</label><input id="eTitle" value="${esc(d.title)}">
    <label>Description</label><textarea id="eDesc" rows="2">${esc(d.description)}</textarea>
    <div class="row">
      <div><label>Servings</label><input id="eServ" type="number" min="1" value="${d.servings ?? ''}"></div>
      <div><label>Prep time</label><input id="ePrep" value="${esc(d.prepTime)}"></div>
      <div><label>Cook time</label><input id="eCook" value="${esc(d.cookTime)}"></div>
      <div><label>Total time</label><input id="eTotal" value="${esc(d.totalTime)}"></div>
    </div>
    <label>Ingredients <small>(one per line · start a line with ## for a section)</small></label><textarea id="eIng" rows="10">${esc(d.ingredients.join('\n'))}</textarea>
    <label>Directions <small>(one step per line)</small></label><textarea id="eSteps" rows="10">${esc(d.steps.join('\n'))}</textarea>
    <label>Equipment</label><textarea id="eEq" rows="3">${esc(d.equipment.join('\n'))}</textarea>
    <label>Tips</label><textarea id="eTips" rows="3">${esc(d.tips.join('\n'))}</textarea>
    <label>Image URL</label><input id="eImg" value="${esc(d.image)}">
    <label>Personal notes</label><textarea id="eNotes" rows="3">${esc(d.notes)}</textarea>
    <div class="actions" style="margin-top:1rem"><button class="primary" id="eSave">Done</button><button id="eCancel">Cancel</button></div>
  </div>`;
  const lines = (id) => $(id).value.split('\n').map((s) => s.trim()).filter(Boolean);
  $('#eCancel').onclick = () => { ui.editing = false; renderCard(); };
  $('#eSave').onclick = () => {
    Object.assign(d, {
      title: $('#eTitle').value.trim() || 'Untitled recipe', description: $('#eDesc').value.trim(),
      servings: +$('#eServ').value || null, prepTime: $('#ePrep').value.trim(), cookTime: $('#eCook').value.trim(), totalTime: $('#eTotal').value.trim(),
      ingredients: lines('#eIng'), steps: lines('#eSteps'), equipment: lines('#eEq'), tips: lines('#eTips'),
      image: $('#eImg').value.trim(), notes: $('#eNotes').value.trim(),
    });
    ui = freshUI(d); persistIfSaved(d); renderDeck(); renderCard(); toast('Updated');
  };
}

// ------------------------------------------------------------------ translate
async function translate(lang) {
  const d = cur();
  ui.lang = lang;
  if (!lang) { ui.tr = null; return renderCard(); }
  const parts = [[d.title], [d.description], d.ingredients, d.steps, d.equipment, d.tips];
  const flat = parts.flat();
  toast('Translating with open-source M2M100…');
  try {
    const { lines } = await api('/api/translate', { lines: flat, target: lang });
    let k = 0; const take = (n) => lines.slice(k, (k += n));
    ui.tr = { ...d, title: take(1)[0], description: take(1)[0], ingredients: take(d.ingredients.length), steps: take(d.steps.length), equipment: take(d.equipment.length), tips: take(d.tips.length) };
  } catch (err) { ui.lang = ''; ui.tr = null; toast(err.message); }
  renderCard();
}

// ------------------------------------------------------------------ export / share
function asText(d, md = false) {
  const v = view(d);
  const h = (s, l = 2) => (md ? '#'.repeat(l) + ' ' + s : s.toUpperCase());
  const out = [md ? '# ' + v.title : v.title];
  if (v.description) out.push('', v.description);
  const m = [v.servings || ui.servings ? `Servings: ${ui.servings ?? v.servings}` : '', v.prepTime && `Prep: ${v.prepTime}`, v.cookTime && `Cook: ${v.cookTime}`, v.totalTime && `Total: ${v.totalTime}`].filter(Boolean);
  if (m.length) out.push('', m.join(' · '));
  out.push('', h('Ingredients'), ...v.ingredients.map((l) => (l.startsWith('## ') ? (md ? '\n**' + l.slice(3) + '**' : '\n' + l.slice(3) + ':') : (md ? '- ' : '• ') + l)));
  let n = 0;
  out.push('', h('Directions'), ...v.steps.map((s) => (s.startsWith('## ') ? '\n' + s.slice(3) : `${++n}. ${s}`)));
  if (v.equipment.length) out.push('', h('Equipment'), ...v.equipment.map((x) => (md ? '- ' : '• ') + x));
  if (v.tips.length) out.push('', h('Tips'), ...v.tips.map((x) => (md ? '- ' : '• ') + x));
  if (d.notes) out.push('', h('Notes'), d.notes);
  if (d.source?.url) out.push('', `Source: ${d.source.url}`);
  return out.join('\n');
}

async function shareLink(d) {
  const { id, savedAt, ...rest } = d;
  const bytes = new TextEncoder().encode(JSON.stringify(rest));
  let packed, prefix = 'z';
  try {
    const cs = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    packed = new Uint8Array(await new Response(cs).arrayBuffer());
  } catch { packed = bytes; prefix = 'p'; }
  let bin = ''; packed.forEach((b) => (bin += String.fromCharCode(b)));
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}/#r=${prefix}${b64}`;
}
async function readShare(code) {
  const prefix = code[0];
  const bin = atob(code.slice(1).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  let text;
  if (prefix === 'z') {
    const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    text = await new Response(ds).text();
  } else text = new TextDecoder().decode(bytes);
  return JSON.parse(text);
}

function printDocs(docs) {
  $('#printArea').innerHTML = docs.map((d) => {
    const v = d === cur() ? view(d) : d;
    let n = 0;
    return `<div class="pr"><h1>${esc(v.title)}</h1>
      <div class="m">${[v.servings && `Serves ${ui.servings && d === cur() ? ui.servings : v.servings}`, v.prepTime && `Prep ${v.prepTime}`, v.cookTime && `Cook ${v.cookTime}`, v.totalTime && `Total ${v.totalTime}`].filter(Boolean).join(' · ')}${d.source?.url ? ` · ${esc(d.source.url)}` : ''}</div>
      ${v.description ? `<p>${esc(v.description)}</p>` : ''}
      <h2>Ingredients</h2><ul>${v.ingredients.map((l) => (l.startsWith('## ') ? `</ul><b>${esc(l.slice(3))}</b><ul>` : `<li>${esc(l)}</li>`)).join('')}</ul>
      <h2>Directions</h2><ol>${v.steps.map((s) => (s.startsWith('## ') ? `</ol><b>${esc(s.slice(3))}</b><ol start="${n + 1}">` : (n++, `<li>${esc(s)}</li>`))).join('')}</ol>
      ${v.equipment?.length ? `<h2>Equipment</h2><p>${v.equipment.map(esc).join(', ')}</p>` : ''}
      ${v.tips?.length ? `<h2>Tips</h2><ul>${v.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${d.notes ? `<h2>Notes</h2><p>${esc(d.notes)}</p>` : ''}</div>`;
  }).join('');
  setTimeout(() => window.print(), 50);
}

async function doAction(act, d) {
  const name = slug(d.title);
  if (act === 'txt') return download(name + '.txt', asText(d));
  if (act === 'md') return download(name + '.md', asText(d, true), 'text/markdown');
  if (act === 'json') { const { id, ...r } = d; return download(name + '.json', JSON.stringify(r, null, 2), 'application/json'); }
  if (act === 'print') return printDocs([d]);
  if (act === 'copy') { await navigator.clipboard.writeText(asText(d)); return toast('Recipe copied'); }
  const link = await shareLink(d);
  if (act === 'link') { await navigator.clipboard.writeText(link); return toast('Share link copied — the whole recipe is inside it'); }
  if (act === 'native') {
    if (navigator.share) return navigator.share({ title: d.title, text: d.title, url: link }).catch(() => {});
    await navigator.clipboard.writeText(link); return toast('Link copied');
  }
  if (act === 'whatsapp') return window.open('https://wa.me/?text=' + encodeURIComponent(`${d.title}\n${link}`), '_blank');
  if (act === 'email') location.href = `mailto:?subject=${encodeURIComponent(d.title)}&body=${encodeURIComponent(asText(d) + '\n\nOpen in jasRecipe: ' + link)}`;
}

// ------------------------------------------------------------------ library
function updateCount() { $('#libCount').textContent = library.length || ''; }
function renderLibrary() {
  const q = $('#libSearch').value.trim().toLowerCase();
  const tag = $('#libTag').value;
  const tags = [...new Set(library.flatMap((r) => r.tags || []))].sort();
  $('#libTag').innerHTML = '<option value="">All tags</option>' + tags.map((t) => `<option ${t === tag ? 'selected' : ''}>${esc(t)}</option>`).join('');
  let list = library.filter((r) => (!tag || (r.tags || []).includes(tag)) && (!q || [r.title, r.description, ...(r.ingredients || []), ...(r.tags || [])].join(' ').toLowerCase().includes(q)));
  const sort = $('#libSort').value;
  if (sort === 'az') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  if (sort === 'rating') list = [...list].sort((a, b) => (b.rating || 0) - (a.rating || 0));
  $('#libEmpty').hidden = library.length > 0;
  $('#libGrid').innerHTML = list.map((r) => `<button class="tile" data-open="${r.id}">
    ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=ph>🍲</div>'">` : '<div class="ph">🍲</div>'}
    <div class="t"><b>${esc(r.title)}</b><small>${esc(plat[r.source?.platform] || '')}${r.rating ? ' · ' + '★'.repeat(r.rating) : ''}${r.totalTime ? ' · ' + esc(r.totalTime) : ''}</small></div></button>`).join('');
}
['#libSearch', '#libTag', '#libSort'].forEach((s) => $(s).addEventListener('input', renderLibrary));
$('#libGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-open]'); if (!b) return;
  const r = library.find((x) => x.id === b.dataset.open); if (!r) return;
  deck = [{ ...r }]; idx = 0; ui = freshUI(r); renderDeck(); renderCard(); show('recipe');
  history.pushState(null, '', '#recipe');
});
$('#expJson').onclick = () => download('jasrecipe-library.json', JSON.stringify(library, null, 2), 'application/json');
$('#expCsv').onclick = () => {
  const cols = ['title', 'servings', 'prepTime', 'cookTime', 'totalTime', 'ingredients', 'steps', 'equipment', 'tips', 'tags', 'rating', 'notes', 'source'];
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = library.map((r) => cols.map((c) => cell(Array.isArray(r[c]) ? r[c].join('\n') : c === 'source' ? r.source?.url : r[c])).join(','));
  download('jasrecipe-library.csv', '﻿' + [cols.join(','), ...rows].join('\r\n'), 'text/csv');
};
$('#expBook').onclick = () => (library.length ? printDocs(library) : toast('Library is empty'));
$('#impJson').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const arr = (Array.isArray(data) ? data : [data]).filter((r) => r && r.title && Array.isArray(r.ingredients));
    const ids = new Set(library.map((r) => r.id));
    arr.forEach((r) => { if (!r.id || ids.has(r.id)) r.id = uid(); r.savedAt ||= Date.now(); r.tags ||= []; r.steps ||= []; r.equipment ||= []; r.tips ||= []; });
    library = [...arr, ...library]; saveLib(); renderLibrary(); toast(`Imported ${arr.length} recipe(s)`);
  } catch { toast('That file is not a jasRecipe JSON export'); }
  e.target.value = '';
};

// ------------------------------------------------------------------ routing / boot
async function route() {
  const h = location.hash;
  if (h.startsWith('#r=')) {
    try { const d = await readShare(h.slice(3)); openDeck({ recipes: [d], source: d.source || {}, method: d.method, ai: d.ai, warnings: [] }); return; }
    catch { toast('That share link is broken'); }
  }
  if (h === '#library') return show('library');
  if (h === '#recipe' && deck.length) return show('recipe');
  show('home');
}
window.addEventListener('popstate', route);
updateCount();
route();
fetch('/api/health').then((r) => r.json()).then((j) => { $('#aiState').textContent = j.ai ? 'Open-source AI fallback: on' : 'AI fallback: off (rules only)'; }).catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Chrome/Android "share to" (PWA share target) lands here as ?url= / ?text=
const qp = new URLSearchParams(location.search);
const shared = qp.get('url') || (qp.get('text') || '').match(/https?:\/\/\S+/)?.[0];
if (shared) { $('#urlInput').value = shared; history.replaceState(null, '', '/'); runExtract({ url: shared }); }

// ------------------------------------------------------------------ demo
const DEMO = {
  source: { url: '', platform: 'text', title: 'Demo', author: 'jasRecipe' },
  method: 'caption', ai: false, warnings: [],
  recipes: [{
    title: 'Lemon Basil Pasta', description: 'Bright, 20-minute weeknight pasta.', image: '',
    servings: 4, prepTime: '5 min', cookTime: '15 min', totalTime: '20 min',
    ingredients: ['1 lb spaghetti', '3 tbsp olive oil', '4 cloves garlic, sliced', '1 lemon, zest and juice', '1/2 cup grated parmesan', '1 cup fresh basil leaves', '1/2 tsp chili flakes', 'Salt and pepper to taste'],
    steps: ['Bring a large pot of salted water to a boil and cook the spaghetti until al dente. Save 1 cup of pasta water.', 'Warm the olive oil in a large pan over medium heat and gently cook the garlic and chili flakes for 1–2 minutes.', 'Add the drained pasta, lemon zest, lemon juice and a splash of pasta water. Toss to coat.', 'Stir in the parmesan and basil, adding more pasta water until glossy. Season and serve.'],
    equipment: ['Large pot', 'Large frying pan', 'Microplane'],
    tips: ['Add the basil off the heat so it stays green.'],
    tags: ['pasta', 'vegetarian', 'quick'],
  }],
};
