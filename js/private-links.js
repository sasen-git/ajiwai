const panel = document.getElementById('private-links');
const form = panel.querySelector('form');
const { kind, url, label } = form.elements;
const status = panel.querySelector('[role=status]');
const list = document.getElementById('pl-list');
const refresh = panel.querySelector('.pl-bar button');
const names = new Map(Array.from(kind.options, o => [o.value, o.text]));
const drafts = new Map();
let previous = kind.value;

kind.onchange = () => {
  drafts.set(previous, url.value);
  previous = kind.value;
  url.value = drafts.get(previous) || '';
  url.disabled = url.parentElement.hidden = !['pitchdeck', 'go'].includes(previous);
};

async function api(body) {
  const res = await fetch('/api/private-links', body ? { method: 'POST', body } : { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function row(link) {
  const address = location.origin + '/' + link.kind + '/' + link.code;
  const item = element('div', '', 'pl-row');
  const info = element('div', '');
  info.append(element('strong', link.label), element('small', names.get(link.kind)),
    element('code', address));
  const stats = element('div', link.opens + (link.opens === 1 ? ' open' : ' opens'));
  stats.append(element('small', link.last_open ? 'Last opened ' + new Date(link.last_open).toLocaleString() : 'Never opened'));
  item.append(info, stats);
  if (link.revoked) {
    item.append(element('small', 'Revoked'));
    return item;
  }
  const copy = element('button', 'Copy link', 'ghost-btn');
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(address);
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy link'; }, 1800);
    } catch { status.textContent = 'Select the address to copy it manually.'; }
  };
  const revoke = element('button', 'Revoke', 'ghost-btn');
  revoke.onclick = () => {
    if (!confirm('Permanently disable this link for ' + link.label + '?')) return;
    const body = new FormData();
    body.set('revoke', link.code);
    update(body);
  };
  item.append(copy, revoke);
  return item;
}

async function update(body) {
  if (refresh.disabled) return;
  panel.querySelectorAll('button, input, select').forEach(el => { el.disabled = true; });
  status.textContent = body ? 'Saving…' : 'Loading…';
  let saved = false;
  try {
    if (body) {
      await api(body);
      saved = true;
      if (!body.has('revoke')) label.value = '';
    }
    const links = await api();
    const deck = links.find(link => link.kind === 'pitchdeck');
    if (deck && !drafts.has('pitchdeck') && !url.value && kind.value === 'pitchdeck') url.value = deck.target;
    list.replaceChildren(...links.map(row));
    status.textContent = !links.length ? 'No private links yet.' :
      saved && !body.has('revoke') ? 'Link created. Copy it below.' : links.length + ' saved';
  } catch (error) {
    status.textContent = saved ? 'Saved. Refresh to reload links.' : error.message;
  } finally {
    panel.querySelectorAll('button, input, select').forEach(el => { el.disabled = false; });
    url.disabled = url.parentElement.hidden;
  }
}

panel.ontoggle = () => { if (panel.open) update(); };
refresh.onclick = () => update();
form.onsubmit = event => {
  event.preventDefault();
  update(new FormData(form));
};
