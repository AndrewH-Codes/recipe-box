/* Recipe box: a no-account recipe app. Recipes are stored in this browser (IndexedDB). */

/* ---------- reading recipe text from a photo ---------- */
// Turns the raw text from a photo into recipe fields. Pure function, so it can be tested on its own.
function parseRecipeText(raw) {
  const out = { name: '', serves: '', prep: '', cook: '', ingredients: [], steps: [], notes: '' };
  let lines = String(raw || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(l => l.replace(/[|_~]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(l => l.length > 1 || /\d/.test(l));

  const QTY = /^(?:[-*•·o]\s*)?(?:\d+(?:[.,/]\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞]|one|two|three|four|five|six|a|an|half|pinch|dash|handful)\b|^(?:[-*•·]\s*)?\d/i;
  const UNIT = /\b(cups?|c\.|tbsps?|tablespoons?|tsps?|teaspoons?|oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|liters?|litres?|cloves?|cans?|pinch|dash|sticks?|slices?|pieces?|packages?|pkgs?|quarts?|pints?|whole|large|medium|small)\b/i;
  const H_ING = /^(ingredients?|you will need|what you need)\b[:\s]*$/i;
  const H_STEP = /^(directions?|instructions?|method|steps?|preparation|how to make( it)?|to make)\b[:\s]*$/i;
  const H_NOTE = /^(notes?|tips?|cook'?s notes?|variations?)\b[:\s]*$/i;
  const SERVES = /\b(?:serves|servings?|yield|yields|makes)\s*[:\-]?\s*(\d[^\n,;]{0,25})/i;
  const PREP = /\bprep(?:aration)?(?:\s*time\s*[:\-]?|\s*:)\s*(\d[^\n,;|]{0,24})/i;
  const COOK = /\b(?:cook|cooking|bake|baking)(?:\s*time\s*[:\-]?|\s*:)\s*(\d[^\n,;|]{0,24})/i;

  // Times and servings can sit anywhere, often on one line together.
  const all = lines.join('\n');
  const tidy = s => s.replace(/\b(prep|cook|bake|total|serves|servings?)\b.*$/i, '').replace(/[.\s]+$/, '').trim();
  let m;
  if ((m = all.match(SERVES))) out.serves = tidy(m[1]);
  if ((m = all.match(PREP))) out.prep = tidy(m[1]);
  if ((m = all.match(COOK))) out.cook = tidy(m[1]);
  const isMetaLine = l => (SERVES.test(l) || PREP.test(l) || COOK.test(l) || /\btotal\s*time\b/i.test(l)) && l.length < 80;

  // Title: first real line that isn't a heading or a details line.
  const titleIdx = lines.findIndex(l => !H_ING.test(l) && !H_STEP.test(l) && !isMetaLine(l) && /[a-z]/i.test(l) && !QTY.test(l));
  if (titleIdx >= 0) {
    out.name = lines[titleIdx].replace(/[:.]+$/, '');
    out.name = out.name.length > 2 && out.name === out.name.toUpperCase()
      ? out.name.toLowerCase().replace(/(^|[\s-])\w/g, c => c.toUpperCase())
      : out.name;
    lines = lines.slice(titleIdx + 1);
  }
  lines = lines.filter(l => !isMetaLine(l));

  const stripNum = l => l.replace(/^(?:step\s*)?\d{1,2}\s*[.)]\s+/i, '').replace(/^[-*•·o]\s+/, '').trim();
  const hasHeadings = lines.some(l => H_ING.test(l) || H_STEP.test(l));
  const ing = [], steps = [], notes = [];

  if (hasHeadings) {
    let sec = 'intro';
    const intro = [];
    for (const l of lines) {
      if (H_ING.test(l)) { sec = 'ing'; continue; }
      if (H_STEP.test(l)) { sec = 'step'; continue; }
      if (H_NOTE.test(l)) { sec = 'note'; continue; }
      ({ intro, ing, step: steps, note: notes })[sec].push(l);
    }
    if (intro.length) notes.unshift(...intro);
  } else {
    // No headings: short lines starting with an amount are ingredients, sentences are steps.
    for (const l of lines) {
      const looksIng = (QTY.test(l) || UNIT.test(l.split(' ').slice(0, 3).join(' '))) && l.length < 70 && !/[.!]$/.test(l);
      if (looksIng && !steps.length) ing.push(l);
      else if (/^\d{1,2}\s*[.)]\s/.test(l) || l.length >= 40 || steps.length) steps.push(l);
      else if (looksIng) ing.push(l);
      else notes.push(l);
    }
  }

  // Join lines that the photo wrapped onto two lines.
  const joinWrapped = (arr, isStep) => {
    const res = [];
    for (const raw of arr) {
      const startsNew = isStep
        ? /^(?:step\s*)?\d{1,2}\s*[.)]\s/i.test(raw) || /^[-*•]/.test(raw) || (res.length && /[.!)]$/.test(res[res.length - 1]) && /^[A-Z]/.test(raw))
        : QTY.test(raw) || /^[-*•]/.test(raw) || /^[A-Z]/.test(raw);
      const l = stripNum(raw);
      if (!l) continue;
      if (res.length && !startsNew) res[res.length - 1] += ' ' + l;
      else res.push(l);
    }
    return res;
  };
  out.ingredients = joinWrapped(ing, false);
  out.steps = joinWrapped(steps, true);
  out.notes = notes.join(' ').trim();
  return out;
}
if (typeof module !== 'undefined') module.exports = { parseRecipeText };

if (typeof document !== 'undefined') {
/* ---------- storage (IndexedDB, with an in-memory fallback) ---------- */
const store = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('recipe-box', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('recipes', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('recipes', mode);
      const out = fn(t.objectStore('recipes'));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    all: () => tx('readonly', s => s.getAll()),
    put: r => tx('readwrite', s => s.put(r)),
    del: id => tx('readwrite', s => s.delete(id)),
    clear: () => tx('readwrite', s => s.clear()),
    replace: list => tx('readwrite', s => { s.clear(); for (const r of list) s.put(r); })
  };
})();

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lines = s => String(s || '').split('\n').map(x => x.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now() + Math.random().toString(36).slice(2));

let recipes = [], memoryOnly = false;
let current = null, editingId = null, pendingDelete = null, photos = [];

async function load() {
  try { recipes = await store.all(); }
  catch { memoryOnly = true; showStatus('This browser won’t let the app save recipes (private browsing can do this). Anything you add will disappear when you close it.'); }
  render();
  try { if (navigator.storage?.persist && !(await navigator.storage.persisted())) navigator.storage.persist(); } catch {}
}
async function save(r) {
  recipes = recipes.filter(x => x.id !== r.id).concat(r);
  if (!memoryOnly) await store.put(r);
  window.RecipeSync?.put(r);
  render();
}
async function remove(id) {
  recipes = recipes.filter(x => x.id !== id);
  if (!memoryOnly) await store.del(id);
  window.RecipeSync?.del(id);
  render();
}
function showStatus(t) { $('status').hidden = !t; $('status').textContent = t || ''; }

/* ---------- list ---------- */
const terms = () => $('q').value.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const mode = () => ($('mName').checked ? 'name' : 'ing');

function render() {
  const tq = terms(), m = mode(), sort = $('sort').value;
  let list = recipes.map(r => {
    let hits = [];
    if (tq.length) {
      if (m === 'ing') {
        for (const t of tq) {
          const found = (r.ingredients || []).filter(i => i.toLowerCase().includes(t));
          if (!found.length) return null;
          hits.push(...found);
        }
        hits = [...new Set(hits)];
      } else if (!tq.every(t => (r.name || '').toLowerCase().includes(t))) return null;
    }
    return { r, hits };
  }).filter(Boolean);

  const nm = x => (x.r.name || '').toLowerCase();
  if (sort === 'az') list.sort((a, b) => nm(a).localeCompare(nm(b)));
  if (sort === 'za') list.sort((a, b) => nm(b).localeCompare(nm(a)));
  if (sort === 'new') list.sort((a, b) => (b.r.created || 0) - (a.r.created || 0));

  const g = $('grid');
  if (!recipes.length) {
    g.innerHTML = `<div class="empty"><h2>Your recipe box is empty</h2><p>Add your first recipe by typing it in, or scan a photo of a recipe and the app will fill in what it can read.</p><div class="acts"><button class="b-main" type="button" data-act="add">+ Add recipe</button><button class="b-ghost" type="button" data-act="scan">Scan a photo</button></div></div>`;
    $('count').textContent = 'No recipes yet';
    $('hint').textContent = '';
    return;
  }
  $('count').textContent = tq.length
    ? `${list.length} of ${recipes.length} recipe${recipes.length === 1 ? '' : 's'} match`
    : `${recipes.length} recipe${recipes.length === 1 ? '' : 's'}`;
  $('hint').textContent = tq.length && m === 'ing' && tq.length > 1 ? 'Showing recipes with all of these ingredients'
    : (m === 'ing' && !tq.length ? 'Tip: separate ingredients with commas' : '');

  if (!list.length) {
    g.innerHTML = `<div class="empty"><h2>Nothing found</h2><p>No recipe has ${m === 'ing' ? 'an ingredient' : 'a name'} matching “${esc($('q').value)}”.</p></div>`;
    return;
  }
  let html = '', last = '';
  for (const { r, hits } of list) {
    if ((sort === 'az' || sort === 'za') && !tq.length) {
      const L = ((r.name || '?').trim()[0] || '?').toUpperCase();
      if (L !== last) { html += `<div class="letter">${esc(L)}</div>`; last = L; }
    }
    const sub = [(r.ingredients || []).length + ' ingredients', r.prep && 'prep ' + r.prep, r.cook && 'cook ' + r.cook].filter(Boolean).join(' · ');
    html += `<button class="card" type="button" data-id="${esc(r.id)}"><h3>${esc(r.name)}</h3><span class="sub">${esc(sub)}</span>${hits.length ? `<div class="hits">${hits.slice(0, 4).map(x => `<span class="hit">${esc(x)}</span>`).join('')}${hits.length > 4 ? `<span class="hit">+${hits.length - 4}</span>` : ''}</div>` : ''}</button>`;
  }
  g.innerHTML = html;
}

$('grid').addEventListener('click', e => {
  const a = e.target.closest('[data-act]');
  if (a) { a.dataset.act === 'add' ? openEdit() : openScan(); return; }
  const c = e.target.closest('.card');
  if (c) openView(c.dataset.id);
});
$('q').addEventListener('input', render);
$('sort').addEventListener('change', () => { try { localStorage.setItem('rb-sort', $('sort').value); } catch {} render(); });
for (const r of document.querySelectorAll('input[name=mode]')) r.addEventListener('change', () => {
  $('q').placeholder = mode() === 'ing' ? 'e.g. chicken, garlic' : 'Search recipe names';
  render();
});
try { const s = localStorage.getItem('rb-sort'); if (s) $('sort').value = s; } catch {}

/* ---------- recipe view ---------- */
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

function openView(id) {
  const r = recipes.find(x => x.id === id); if (!r) return;
  current = r;
  $('vTitle').textContent = r.name;
  $('vFacts').innerHTML = [r.serves && 'Serves ' + r.serves, r.prep && 'Prep ' + r.prep, r.cook && 'Cook ' + r.cook].filter(Boolean).map(f => `<span class="fact">${esc(f)}</span>`).join('');
  const tq = mode() === 'ing' ? terms() : [];
  $('vIng').innerHTML = (r.ingredients || []).map((i, k) => {
    let t = esc(i);
    if (tq.some(q => i.toLowerCase().includes(q))) t = `<mark>${t}</mark>`;
    return `<li><input type="checkbox" id="ck${k}" aria-label="Got it"><span>${t}</span></li>`;
  }).join('') || '<li>No ingredients listed</li>';
  $('vSteps').innerHTML = (r.steps || []).map(s => `<li>${esc(s)}</li>`).join('') || '<li>No steps listed</li>';
  $('vNotesWrap').hidden = !r.notes;
  $('vNotes').textContent = r.notes || '';
  if (!$('view').open) $('view').showModal();
}
$('vIng').addEventListener('change', e => e.target.closest('li')?.classList.toggle('on', e.target.checked));
$('vEdit').addEventListener('click', () => { $('view').close(); openEdit(current); });
$('vDel').addEventListener('click', () => {
  pendingDelete = current;
  $('cText').textContent = `“${current.name}” will be removed from your recipe box.`;
  $('view').close(); $('confirm').showModal();
});
$('cYes').addEventListener('click', async () => {
  $('confirm').close();
  if (pendingDelete) try { await remove(pendingDelete.id); } catch { showStatus('Could not delete that recipe.'); }
});

/* ---------- add / edit ---------- */
function openEdit(r, banner, rawText) {
  editingId = r?.id || null;
  $('eTitle').textContent = r?.id ? 'Edit recipe' : 'New recipe';
  $('fName').value = r?.name || '';
  $('fServes').value = r?.serves || '';
  $('fPrep').value = r?.prep || '';
  $('fCook').value = r?.cook || '';
  $('fIng').value = (r?.ingredients || []).join('\n');
  $('fSteps').value = (r?.steps || []).join('\n');
  $('fNotes').value = r?.notes || '';
  $('eBanner').hidden = !banner; $('eBanner').textContent = banner || '';
  $('rawWrap').hidden = !rawText; $('rawWrap').open = false; $('rawText').textContent = rawText || '';
  $('eErr').hidden = true;
  $('edit').showModal();
  $('fName').focus();
}
$('addBtn').addEventListener('click', () => openEdit());

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('fName').value.trim(), ingredients = lines($('fIng').value);
  if (!name || !ingredients.length) { $('eErr').hidden = false; $('eErr').textContent = 'A recipe needs a name and at least one ingredient.'; return; }
  const old = recipes.find(x => x.id === editingId);
  const r = {
    id: editingId || newId(), name, ingredients,
    steps: lines($('fSteps').value),
    serves: $('fServes').value.trim(), prep: $('fPrep').value.trim(), cook: $('fCook').value.trim(),
    notes: $('fNotes').value.trim(),
    created: old?.created || Date.now(), updated: Date.now()
  };
  try { await save(r); $('edit').close(); $('form').reset(); }
  catch { $('eErr').hidden = false; $('eErr').textContent = 'Could not save this recipe. Your device may be out of space.'; }
});

/* ---------- scanning ---------- */
function openScan() {
  photos = []; $('thumbs').innerHTML = ''; $('readBtn').disabled = true;
  $('sErr').hidden = true; $('busy').hidden = true; $('file').value = '';
  $('dropText').textContent = 'Choose a clear, straight-on photo of a printed recipe, cookbook page or screenshot. Up to 3 photos if it runs over several pages.';
  $('scan').showModal();
}
$('scanBtn').addEventListener('click', openScan);

function addPhotos(files) {
  photos = photos.concat([...files].filter(f => f.type.startsWith('image/'))).slice(0, 3);
  $('thumbs').innerHTML = '';
  for (const p of photos) { const im = document.createElement('img'); im.alt = 'Recipe photo'; im.src = URL.createObjectURL(p); $('thumbs').append(im); }
  $('readBtn').disabled = !photos.length;
  $('dropText').textContent = photos.length ? `${photos.length} photo${photos.length > 1 ? 's' : ''} ready.` : 'Choose a photo of a recipe.';
}
$('file').addEventListener('change', e => addPhotos(e.target.files));
const drop = $('drop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addPhotos(e.dataTransfer.files); });

// Grayscale and resize so the text reader does a better job.
async function prepare(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const x = c.getContext('2d');
    x.filter = 'grayscale(1) contrast(1.25)';
    x.drawImage(bmp, 0, 0, c.width, c.height);
    return c;
  } catch { return file; }
}

let workerP = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
}
let progressCb = () => {};
function getWorker() {
  return workerP || (workerP = (async () => {
    if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js');
    return Tesseract.createWorker('eng', 1, { logger: m => progressCb(m) });
  })().catch(err => { workerP = null; throw err; }));
}

$('readBtn').addEventListener('click', async () => {
  if (!photos.length) return;
  $('readBtn').disabled = true; $('busy').hidden = false; $('sErr').hidden = true;
  const setBar = (p, text) => { $('bar').style.width = Math.round(p * 100) + '%'; if (text) $('busyText').textContent = text; };
  try {
    let page = 0;
    progressCb = m => {
      if (m.status === 'recognizing text') setBar((page + m.progress) / photos.length, `Reading photo ${page + 1} of ${photos.length}…`);
      else if (/load|initializ/i.test(m.status || '')) setBar(m.progress || 0, 'Getting the reader ready…');
    };
    setBar(0, 'Getting the reader ready…');
    const worker = await getWorker();
    let text = '';
    for (; page < photos.length; page++) {
      const { data } = await worker.recognize(await prepare(photos[page]));
      text += (text ? '\n' : '') + (data?.text || '');
    }
    if (text.replace(/\W/g, '').length < 15) throw new Error('Couldn’t find readable text in that photo. Try a closer, brighter, straight-on shot.');
    const r = parseRecipeText(text);
    $('scan').close();
    openEdit(r, 'Filled in from your photo. The reader can mix things up, so check each field and fix anything before saving.', text.trim());
  } catch (err) {
    $('sErr').hidden = false;
    $('sErr').textContent = err?.message && !/script|network|fetch/i.test(err.message) ? err.message
      : 'The photo reader couldn’t load. Check your internet connection for the first scan, then try again.';
    $('readBtn').disabled = false;
  } finally { $('busy').hidden = true; }
});

/* ---------- backup and restore ---------- */
$('exportBtn').addEventListener('click', () => {
  const data = JSON.stringify({ app: 'recipe-box', version: 1, exported: new Date().toISOString(), recipes }, null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const d = new Date();
  a.download = `recipe-box-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const list = Array.isArray(data) ? data : data.recipes;
    if (!Array.isArray(list)) throw 0;
    let added = 0, updated = 0;
    for (const x of list) {
      if (!x || typeof x.name !== 'string') continue;
      const r = {
        id: typeof x.id === 'string' ? x.id : newId(), name: x.name.slice(0, 200),
        ingredients: (Array.isArray(x.ingredients) ? x.ingredients : []).map(String),
        steps: (Array.isArray(x.steps) ? x.steps : []).map(String),
        serves: String(x.serves || ''), prep: String(x.prep || ''), cook: String(x.cook || ''), notes: String(x.notes || ''),
        created: Number(x.created) || Date.now(), updated: Number(x.updated) || Date.now()
      };
      const old = recipes.find(y => y.id === r.id);
      if (old && (old.updated || 0) >= r.updated) continue; // keep the newer copy
      old ? updated++ : added++;
      await save(r);
    }
    showStatus(`Restored from backup: ${added} new recipe${added === 1 ? '' : 's'}${updated ? `, ${updated} updated` : ''}.`);
  } catch { showStatus('That file isn’t a Recipe box backup.'); }
});

/* ---------- install ---------- */
let deferredPrompt = null;
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isiOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isSafariMac = /^((?!chrome|android|edg).)*safari/i.test(navigator.userAgent) && !isiOS;
if (!standalone && (isiOS || isSafariMac)) $('installBtn').hidden = false;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('installBtn').hidden = false; });
addEventListener('appinstalled', () => { $('installBtn').hidden = true; deferredPrompt = null; });
$('installBtn').addEventListener('click', async () => {
  if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; return; }
  $('iBody').innerHTML = isiOS
    ? '<p>On iPhone or iPad: tap the <b>Share</b> button in Safari, then <b>Add to Home Screen</b>.</p>'
    : '<p>In Safari on a Mac: open the <b>File</b> menu and choose <b>Add to Dock</b>.</p>';
  $('install').showModal();
});

/* ---------- accounts and sync (see sync.js) ---------- */
let signedIn = null, authMode = 'in';
const STATUS = { synced: 'Synced', saving: 'Syncing…', offline: 'Offline: changes will sync when you’re back online', error: 'Sync problem' };
function accountLabel() {
  const b = $('accountBtn');
  if (!signedIn) { b.textContent = 'Sign in to sync'; return; }
  const first = (signedIn.name || signedIn.email || 'Account').split(/[\s@]/)[0];
  b.textContent = first + ' · ' + (STATUS[syncState] || 'Synced').split(':')[0];
}
let syncState = 'synced';
function footerText() {
  $('footText').textContent = signedIn
    ? 'Your recipes are saved to your account and sync across every device you sign in on.'
    : 'Recipes are saved in this browser only. Sign in to sync them across devices, or back them up now and then.';
}
window.RecipeApp = {
  getLocal: () => recipes.slice(),
  async replaceAll(list) {
    recipes = list;
    if (!memoryOnly) try { await store.replace(list); } catch {}
    render();
    if (current && $('view').open) { const r = recipes.find(x => x.id === current.id); r ? openView(r.id) : $('view').close(); }
  },
  async clearLocal() { recipes = []; if (!memoryOnly) try { await store.clear(); } catch {} render(); },
  async restoreLocal(list) { recipes = list; if (!memoryOnly) try { await store.replace(list); } catch {} render(); },
  setUser(u) {
    signedIn = u;
    accountLabel(); footerText();
    if ($('account').open) showAccount();
    if (u && $('account').open && authBusy) { authBusy = false; }
  },
  setSyncStatus(s, text) {
    syncState = s; accountLabel();
    if ($('account').open && signedIn) showAccount();
    if (s === 'error' && text) showStatus(text);
  },
  syncReady() { syncLoadError = ''; $('accountBtn').hidden = false; accountLabel(); if ($('account').open) { authErr(''); showAccount(); } },
  syncUnavailable(text) { syncLoadError = text; $('accountBtn').hidden = false; if ($('account').open) authErr(text); },
  authError(text) { if ($('account').open) authErr(text); else showStatus(text); },
  restart(text) { try { sessionStorage.setItem('rb-msg', text); } catch {} location.reload(); }
};
function getLocalMirror() { try { return localStorage.getItem('rb-sync-uid'); } catch { return null; } }

let authBusy = false, syncLoadError = '';
function authErr(t) { $('aErr').hidden = !t; $('aErr').textContent = t || ''; }
function showAccount() {
  $('aOut').hidden = !!signedIn; $('aIn').hidden = !signedIn;
  $('aTitle').textContent = signedIn ? 'Your account' : (authMode === 'up' ? 'Create an account' : 'Sign in');
  if (signedIn) {
    $('aWho').textContent = signedIn.name ? `${signedIn.name} (${signedIn.email})` : signedIn.email;
    $('aHow').textContent = signedIn.google ? 'Signed in with Google' : 'Signed in with email and password';
    $('aSync').textContent = STATUS[syncState] || 'Synced';
  } else {
    $('aPw').autocomplete = authMode === 'up' ? 'new-password' : 'current-password';
    $('aSubmit').textContent = authMode === 'up' ? 'Create account' : 'Sign in';
    $('aSwitch').textContent = authMode === 'up' ? 'Already have an account? Sign in' : 'New here? Create an account';
    $('aForgot').hidden = authMode === 'up';
    $('aPwHint').hidden = authMode !== 'up';
  }
}
function busy(on) { authBusy = on; for (const b of $('account').querySelectorAll('button:not([data-close])')) b.disabled = on; }
$('accountBtn').addEventListener('click', () => {
  authErr(window.RecipeSync ? '' : (syncLoadError || 'Sign-in is still loading. Give it a few seconds.'));
  $('aNote').hidden = true; showAccount(); $('account').showModal();
});
$('aSwitch').addEventListener('click', () => { authMode = authMode === 'up' ? 'in' : 'up'; authErr(''); showAccount(); });
$('aGoogle').addEventListener('click', async () => {
  authErr(''); busy(true);
  try { if (!window.RecipeSync) throw new Error(syncLoadError || 'Sign-in is still loading. Give it a few seconds.'); await window.RecipeSync.signInGoogle(); } catch (e) { authErr(e.message); } finally { busy(false); }
});
$('aForm').addEventListener('submit', async e => {
  e.preventDefault(); authErr(''); busy(true);
  const email = $('aEmail').value.trim(), pw = $('aPw').value;
  try {
    if (!window.RecipeSync) throw new Error(syncLoadError || 'Sign-in is still loading. Give it a few seconds.');
    if (authMode === 'up') await window.RecipeSync.signUpEmail(email, pw);
    else await window.RecipeSync.signInEmail(email, pw);
    $('aPw').value = '';
  } catch (err) { authErr(err.message); } finally { busy(false); }
});
$('aForgot').addEventListener('click', async () => {
  const email = $('aEmail').value.trim();
  if (!email) { authErr('Type your email address above first, then click “Forgot password?” again.'); return; }
  busy(true); authErr('');
  try { await window.RecipeSync.resetPassword(email); $('aNote').hidden = false; $('aNote').textContent = `If an account uses ${email}, a link to reset the password is on its way. Check your spam folder too.`; }
  catch (err) { authErr(err.message); } finally { busy(false); }
});
$('aSignOut').addEventListener('click', async () => {
  busy(true);
  try { await window.RecipeSync.signOut(); } catch (err) { authErr(err.message); busy(false); }
});
$('aDelete').addEventListener('click', () => {
  $('account').close();
  $('dPwWrap').hidden = !!signedIn?.google; $('dPw').value = ''; $('dKeep').checked = true;
  $('dErr').hidden = true;
  $('dHow').textContent = signedIn?.google ? 'Google will ask you to confirm it’s you.' : 'Enter your password to confirm it’s you.';
  $('delAcct').showModal();
});
$('dYes').addEventListener('click', async () => {
  $('dErr').hidden = true; $('dYes').disabled = true; $('dYes').textContent = 'Deleting…';
  try { await window.RecipeSync.deleteAccount({ password: $('dPw').value, keepCopy: $('dKeep').checked }); }
  catch (err) { $('dErr').hidden = false; $('dErr').textContent = err.message; }
  finally { $('dYes').disabled = false; $('dYes').textContent = 'Delete my account'; }
});
try { const m = sessionStorage.getItem('rb-msg'); if (m) { sessionStorage.removeItem('rb-msg'); showStatus(m); } } catch {}
footerText();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

load().then(() => {
  if (window.RECIPE_BOX_FIREBASE) {
    $('accountBtn').hidden = false; accountLabel();
    const s = document.createElement('script'); s.type = 'module'; s.src = 'sync.js?v=3';
    s.onerror = () => window.RecipeApp.syncUnavailable('Sign-in couldn’t load (sync.js didn’t download). Check your internet connection and reload.');
    document.body.append(s);
  }
});
}
