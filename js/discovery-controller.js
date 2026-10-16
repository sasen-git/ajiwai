import { COMMUNITY_FILTERS, CAREER_FILTERS } from './discovery-filters.js?v=1';
import { COUNTRIES } from './art-taxonomy.js?v=2';

// One owner for public discovery controls and their cancellable result pages.
// Selections are deliberately transient: community affinities must not be
// copied to page URLs, analytics events, or persistent browser storage.
export function createDiscoveryController({ onChange, artworkElement, artistElement,
  rankArtworks = (rows) => rows, fetcher = (...args) => fetch(...args) }) {
  const byId = (id) => document.getElementById(id);
  const fields = ['community', 'stage', 'country'];
  let epoch = 0, request = null, rows = [], page = 0, busy = false, more = false;
  let current = null, list = null, status = null, button = null;
  const read = () => Object.fromEntries(fields.map((key) => [key, byId(`discovery-${key}`).value]));
  const active = () => Object.values(read()).some(Boolean);

  function paintChips() {
    const chips = byId('discovery-chips');
    chips.replaceChildren();
    let count = 0;
    for (const key of fields) {
      const select = byId(`discovery-${key}`);
      if (!select.value) continue;
      count++;
      const chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'discovery-chip';
      chip.setAttribute('data-t', 'remove-discovery-filter');
      const label = select.selectedOptions[0].textContent;
      chip.textContent = `${label} ×`;
      chip.setAttribute('aria-label', `Remove ${label} filter`);
      chip.onclick = () => { select.value = ''; change(); select.focus(); };
      chips.append(chip);
    }
    byId('discovery-clear').hidden = count < 2;
  }
  function change() { paintChips(); onChange(); }
  function mount() {
    for (const [key, options] of [
      ['community', COMMUNITY_FILTERS.map((item) => [item.key, item.label])],
      ['stage', CAREER_FILTERS.map((stage) => [stage, stage === 'Student' ? 'Students'
        : stage === 'Recent graduate' ? 'Recent graduates'
          : stage === 'Returning to practice' ? stage : `${stage} artists`])],
      ['country', COUNTRIES.map((country) => [country.code, country.name])],
    ]) {
      const select = byId(`discovery-${key}`);
      for (const [value, label] of options) select.add(new Option(label, value));
      select.value = '';
      select.addEventListener('change', change);
    }
    byId('discovery-clear').onclick = () => {
      fields.forEach((key) => { byId(`discovery-${key}`).value = ''; });
      change(); byId('discovery-community').focus();
    };
  }
  function cancel() {
    epoch++; request?.abort(); request = null; busy = false;
    byId('gallery-grid').classList.remove('discovery-mode');
    byId('gallery-grid').removeAttribute('aria-busy');
  }
  async function load() {
    if (busy) return;
    busy = true;
    const ticket = epoch, controller = new AbortController(); request = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    button.disabled = true;
    status.textContent = page ? 'Loading more…' : 'Finding artwork and artists…';
    byId('gallery-grid').setAttribute('aria-busy', 'true');
    try {
      const params = new URLSearchParams(current.params);
      params.set('discovery', '1'); params.set('page', String(page));
      const response = await fetcher(`/api/${current.artists ? 'artists' : 'artworks'}?${params}`, { signal: controller.signal });
      if (!response.ok) throw new Error('Unavailable');
      const data = await response.json(), next = data[current.artists ? 'artists' : 'artworks'];
      if (!Array.isArray(next) || typeof data.hasMore !== 'boolean') throw new Error('Invalid response');
      if (ticket !== epoch) return;
      const seen = new Set(rows.map((row) => row.id));
      rows.push(...next.filter((row) => !seen.has(row.id)));
      more = data.hasMore; page++;
      const visible = current.artists ? rows : rankArtworks(rows);
      list.replaceChildren(...visible.map(current.artists ? artistElement : artworkElement));
      const kind = (current.artists ? 'artist' : 'work') + (visible.length === 1 ? '' : 's');
      status.textContent = visible.length
        ? `${visible.length} ${kind} shown${more ? ' · more available below' : ''}`
        : 'No matches yet. Try a broader selection. Artists appear only when they have shared these details publicly.';
      button.textContent = 'show more'; button.hidden = !more;
    } catch {
      if (ticket !== epoch) return;
      status.textContent = rows.length ? 'Could not load more. Your results are still here.' : 'Could not load results. Your filters are still here.';
      button.textContent = 'try again'; button.hidden = false;
    } finally {
      clearTimeout(timer);
      if (ticket === epoch) {
        busy = false; button.disabled = false;
        byId('gallery-grid').setAttribute('aria-busy', 'false');
      }
    }
  }
  function render({ artists = false, params = new URLSearchParams() } = {}) {
    cancel(); current = { artists, params: new URLSearchParams(params) };
    for (const [key, value] of Object.entries(read())) if (value) current.params.set(key, value);
    rows = []; page = 0; more = false;
    const grid = byId('gallery-grid'); grid.classList.add('discovery-mode');
    status = document.createElement('p'); status.id = 'discovery-status'; status.setAttribute('role', 'status');
    list = document.createElement('div'); list.id = 'discovery-items';
    list.className = artists ? 'artist-grid' : 'discovery-artworks';
    button = document.createElement('button'); button.type = 'button'; button.className = 'ghost-btn discovery-more';
    button.hidden = true; button.onclick = load;
    grid.replaceChildren(status, list, button);
    void load();
  }
  return { mount, active, render, cancel };
}
