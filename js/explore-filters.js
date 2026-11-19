import { MEDIUM_GROUPS, COUNTRIES } from './art-taxonomy.js?v=2';
import { COMMUNITY_FILTERS, CAREER_FILTERS } from './discovery-filters.js?v=1';

// The one Explore filter: a single disclosure holding every facet as a
// checklist. Everything starts ticked; a fully ticked section restricts
// nothing, so the server and the grid see exactly what they saw before a
// person touched it. Unticking narrows. Whole sections (and medium headings)
// tick and untick as one, and "deselect all" clears the lot so a person can
// build up from nothing.
//
// Community, career stage and country selections are deliberately transient:
// they are never written to the URL, analytics or browser storage. Medium is
// remembered by the caller in its existing { groups, items } shape.

export const PRICE_RANGES = [
  ['0-100', 'Under $100'], ['100-500', '$100–500'], ['500-2000', '$500–2,000'], ['2000-999999', '$2,000+'],
];
const stageLabel = (stage) => stage === 'Student' ? 'Students'
  : stage === 'Recent graduate' ? 'Recent graduates'
    : stage === 'Returning to practice' ? stage : `${stage} artists`;

// `account`: only meaningful on the signed-in artwork grid. Signed out, the
// grid never filters by medium or shows prices; artist search ignores both.
const SECTIONS = [
  { key: 'medium', label: 'Medium', account: true,
    groups: MEDIUM_GROUPS.map((g) => ({ key: g.label, label: g.label, items: g.items.map((i) => [i, i]) })) },
  { key: 'price', label: 'Price', account: true, items: PRICE_RANGES },
  { key: 'community', label: 'Community', items: COMMUNITY_FILTERS.map((f) => [f.key, f.label]) },
  { key: 'stage', label: 'Career stage', items: CAREER_FILTERS.map((s) => [s, stageLabel(s)]) },
  { key: 'country', label: 'Based in', items: COUNTRIES.map((c) => [c.code, c.name]), search: 'find a country…' },
];
for (const s of SECTIONS) s.leaves = s.groups ? s.groups.flatMap((g) => g.items.map(([v]) => v)) : s.items.map(([v]) => v);
const DISCOVERY = ['community', 'stage', 'country'];

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const chevron = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';

export function createExploreFilters({ root, onChange = () => {} }) {
  const sel = new Map(SECTIONS.map((s) => [s.key, new Set(s.leaves)]));
  let context = { signedIn: false, artistScope: false };
  const section = (key) => SECTIONS.find((s) => s.key === key);
  const visible = (s) => !s.account || (context.signedIn && !context.artistScope);
  const restricted = (key) => visible(section(key)) && sel.get(key).size < section(key).leaves.length;

  const btn = root.querySelector('#ef-btn');
  const reset = root.querySelector('#ef-reset');
  const pop = root.querySelector('#ef-pop');

  function checkbox(attrs, label, extra = '') {
    return `<input type="checkbox" ${attrs} ${extra}>${label ? ` <span>${esc(label)}</span>` : ''}`;
  }
  function head(id, sectionKey, label, groupKey = '') {
    const data = groupKey ? `data-group="${esc(groupKey)}" data-sec="${sectionKey}"` : `data-all="${sectionKey}"`;
    return `<div class="ef-head">
        <input type="checkbox" ${data} aria-label="All of ${esc(label)}">
        <button type="button" class="ef-x" aria-expanded="false" aria-controls="${id}">
          <span class="ef-name">${esc(label)}</span><span class="ef-sum"></span>${chevron}</button>
      </div>`;
  }
  function items(sectionKey, list) {
    return list.map(([value, label]) =>
      `<label class="ef-item">${checkbox(`data-sec="${sectionKey}" value="${esc(value)}"`, label)}</label>`).join('');
  }

  pop.innerHTML = `
    <div class="ef-top"><span class="ef-title">Filter Explore</span>
      <span class="ef-bulk"><button type="button" data-bulk="1">select all</button><span aria-hidden="true">·</span><button type="button" data-bulk="0">deselect all</button></span></div>
    ${SECTIONS.map((s) => `
      <section class="ef-sec" id="ef-${s.key}" data-key="${s.key}">
        ${head(`ef-${s.key}-list`, s.key, s.label)}
        <div class="ef-list" id="ef-${s.key}-list" hidden>
          ${s.search ? `<input type="search" class="ef-find" placeholder="${esc(s.search)}" aria-label="${esc(s.search.replace('…', ''))}" autocomplete="off">` : ''}
          ${s.groups ? s.groups.map((g, i) => `
            <div class="ef-group" data-group-box="${esc(g.key)}">
              ${head(`ef-${s.key}-${i}`, s.key, g.label, g.key)}
              <div class="ef-list ef-sub" id="ef-${s.key}-${i}" hidden>${items(s.key, g.items)}</div>
            </div>`).join('') : `<div class="ef-items">${items(s.key, s.items)}</div>`}
        </div>
      </section>`).join('')}
    <p class="ef-note" id="ef-note">Only details artists choose to make public. Country means where they are based.</p>`;

  function summary(set, total) {
    if (set.size === total) return 'all';
    if (!set.size) return 'none';
    return `${set.size} of ${total}`;
  }

  function paint() {
    for (const s of SECTIONS) {
      const box = pop.querySelector(`#ef-${s.key}`);
      box.hidden = !visible(s);
      const set = sel.get(s.key);
      const all = box.querySelector(`[data-all="${s.key}"]`);
      all.checked = set.size === s.leaves.length;
      all.indeterminate = set.size > 0 && set.size < s.leaves.length;
      const sum = box.querySelector(':scope > .ef-head .ef-sum');
      sum.textContent = summary(set, s.leaves.length);
      box.classList.toggle('narrowed', set.size < s.leaves.length);
      for (const g of s.groups ?? []) {
        const gBox = box.querySelector(`[data-group-box="${CSS.escape(g.key)}"]`);
        const n = g.items.filter(([v]) => set.has(v)).length;
        const cb = gBox.querySelector('[data-group]');
        cb.checked = n === g.items.length;
        cb.indeterminate = n > 0 && n < g.items.length;
        gBox.querySelector('.ef-sum').textContent = n === g.items.length ? '' : `${n} of ${g.items.length}`;
      }
      box.querySelectorAll('input[value]').forEach((cb) => { cb.checked = set.has(cb.value); });
    }
    const n = SECTIONS.filter((s) => restricted(s.key)).length;
    btn.innerHTML = `filters${n ? ` <b>${n}</b>` : ''} <i aria-hidden="true">▾</i>`;
    btn.setAttribute('aria-label', n ? `Filters, ${n} narrowed` : 'Filters');
    btn.classList.toggle('on', n > 0);
    reset.hidden = n === 0;
  }

  function changed(key) { paint(); onChange({ section: key }); }
  // Unticking a whole section or heading is usually the start of "only these",
  // so unfold it to show the options being chosen from.
  function unfold(cb) {
    const x = cb.closest('.ef-head')?.querySelector('.ef-x');
    if (x && x.getAttribute('aria-expanded') !== 'true') {
      x.setAttribute('aria-expanded', 'true');
      pop.querySelector(`#${x.getAttribute('aria-controls')}`).hidden = false;
    }
  }

  pop.addEventListener('change', (event) => {
    const cb = event.target;
    if (cb.type !== 'checkbox') return;
    if (cb.dataset.all) {
      const s = section(cb.dataset.all);
      sel.set(s.key, new Set(cb.checked ? s.leaves : []));
      if (!cb.checked) unfold(cb);
      return changed(s.key);
    }
    const s = section(cb.dataset.sec);
    const set = sel.get(s.key);
    if (cb.dataset.group) {
      const g = s.groups.find((x) => x.key === cb.dataset.group);
      for (const [v] of g.items) cb.checked ? set.add(v) : set.delete(v);
      if (!cb.checked) unfold(cb);
    } else {
      cb.checked ? set.add(cb.value) : set.delete(cb.value);
    }
    changed(s.key);
  });
  pop.addEventListener('click', (event) => {
    const x = event.target.closest('.ef-x');
    if (x) {
      const open = x.getAttribute('aria-expanded') !== 'true';
      x.setAttribute('aria-expanded', String(open));
      pop.querySelector(`#${x.getAttribute('aria-controls')}`).hidden = !open;
      return;
    }
    const bulk = event.target.closest('[data-bulk]');
    if (bulk) {
      for (const s of SECTIONS) if (visible(s)) sel.set(s.key, new Set(bulk.dataset.bulk === '1' ? s.leaves : []));
      changed(null);
    }
  });
  pop.addEventListener('input', (event) => {
    if (!event.target.classList.contains('ef-find')) return;
    const q = event.target.value.trim().toLowerCase();
    event.target.closest('.ef-list').querySelectorAll('.ef-item').forEach((item) => {
      item.hidden = !!q && !item.textContent.toLowerCase().includes(q);
    });
  });

  function setOpen(open) {
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  }
  btn.addEventListener('click', () => setOpen(pop.hidden));
  reset.addEventListener('click', () => {
    for (const s of SECTIONS) if (visible(s)) sel.set(s.key, new Set(s.leaves));
    changed(null); btn.focus();
  });
  // pointerdown, not click: a control elsewhere (the invitation guide) may open
  // the panel from its own click, which then bubbles here.
  document.addEventListener('pointerdown', (event) => {
    if (!pop.hidden && !root.contains(event.target)) setOpen(false);
  });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !pop.hidden) { event.stopPropagation(); setOpen(false); btn.focus(); }
  });

  // Open the panel on one section, expanded, and focus its first control.
  function reveal(key, { focus = true } = {}) {
    setOpen(true);
    const box = pop.querySelector(`#ef-${key}`);
    const x = box.querySelector(':scope > .ef-head .ef-x');
    if (x.getAttribute('aria-expanded') !== 'true') x.click();
    if (focus) box.querySelector('.ef-list input[type="checkbox"]')?.focus({ preventScroll: true });
    return box;
  }

  paint();
  return {
    paint,
    reveal,
    close: () => setOpen(false),
    setContext(next) { context = { ...context, ...next }; paint(); },
    restricted,
    // [] when the section restricts nothing; check emptySection() for "none".
    values: (key) => restricted(key) ? [...sel.get(key)] : [],
    // Medium in the vocabulary mediumMatches and the API already speak: a whole
    // heading as 'g:Painting', a partial heading as its ticked mediums.
    mediumValues() {
      if (!restricted('medium')) return [];
      const set = sel.get('medium');
      return section('medium').groups.flatMap((g) => g.items.every(([v]) => set.has(v))
        ? [`g:${g.key}`] : g.items.filter(([v]) => set.has(v)).map(([v]) => v));
    },
    discoveryActive: () => DISCOVERY.some(restricted),
    emptySection() {
      const s = SECTIONS.find((x) => visible(x) && sel.get(x.key).size === 0);
      return s ? { key: s.key, label: s.label } : null;
    },
    selectAll(key) { sel.set(key, new Set(section(key).leaves)); changed(key); },
    reset(key, { silent = false } = {}) {
      sel.set(key, new Set(section(key).leaves));
      paint(); if (!silent) onChange({ section: key });
    },
    // Medium persistence keeps its original { groups, items } shape, where
    // empty means "any". Nothing ticked is not worth remembering, so it saves
    // as "any" too.
    mediumSaved() {
      const set = sel.get('medium');
      const s = section('medium');
      if (set.size === s.leaves.length || !set.size) return { groups: [], items: [] };
      const groups = s.groups.filter((g) => g.items.every(([v]) => set.has(v))).map((g) => g.key);
      const items = s.groups.filter((g) => !groups.includes(g.key)).flatMap((g) => g.items.map(([v]) => v).filter((v) => set.has(v)));
      return { groups, items };
    },
    adoptMedium(data) {
      const s = section('medium');
      const groups = (Array.isArray(data?.groups) ? data.groups : []).map((k) => s.groups.find((g) => g.key === k)).filter(Boolean);
      const items = (Array.isArray(data?.items) ? data.items : []).filter((v) => s.leaves.includes(v));
      const next = new Set([...groups.flatMap((g) => g.items.map(([v]) => v)), ...items]);
      sel.set('medium', next.size ? next : new Set(s.leaves));
      paint();
    },
  };
}
