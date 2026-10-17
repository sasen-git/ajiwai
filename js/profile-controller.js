// Profile creation and editing: the onboarding wizard and the edit controls
// that open it.
//
// Extracted from the `// --- profile wizard` section of js/app.js. The steps,
// their validation, their payloads, the avatar crop and the terms gate are the
// code that was there; what changed is that the DOM helper, the shared form
// helpers and the account operations arrive as explicit dependencies instead of
// being read out of the module around it.
//
// Form helpers shared with the listing wizard (OPTS, chipRow, readChips,
// selectRow, wireChips) and the link/text helpers the public profile also uses
// (esc, splitList, normaliseLink, LINK_MAX) stay owned by js/app.js and are
// injected, so the listing workflow never has to reach into this controller for
// them. Only what is genuinely this domain's is imported directly.
//
// Nothing at module scope touches the DOM, and constructing the controller is
// inert: it reads no element, starts no timer, touches no storage and makes no
// request until startWizard, editButtons or wireAvatarClick is called.
import { TERMS_VERSION, TERMS_CLAUSES } from './terms-text.js?v=1';
import { locationHtml, wireLocation, readLocationParts } from './art-taxonomy.js?v=2';
import { onboardingRecord, birthDateError } from './onboarding.js?v=1';
import { recordOnboardingEvent } from './onboarding-events.js?v=1';
import { artistBasicsComplete } from './profile-setup.js?v=1';

export function createProfileController({
  // the DOM handle and the auth surface the wizard sits inside
  $, showAuthPop, closeAuthPop,
  // the account: read live through the getter, written only through setAccount
  getAccount, setAccount, renderAccount,
  // form helpers owned by js/app.js and shared with the listing wizard
  OPTS, chipRow, readChips, selectRow, wireChips,
  // text and link helpers the public profile also uses
  esc, splitList, normaliseLink, LINK_MAX,
  // the two views a finished edit may need to repaint
  renderProfile, renderStudio,
  // first-time account setup hands off to the welcome tour after this modal
  onOnboardingComplete = () => {},
} = {}) {

  // Setting up an account, these start on "show on my profile": someone filling
  // in where they are from and who they are is answering in order to be seen,
  // and a form that collects all of it and then displays none of it is not the
  // deal they thought they were making. They can still turn any of it down
  // before the step is saved, and each one is its own answer.
  //
  // ONLY while the account is being created. In the editor the same control
  // appears against a profile that already exists, where an unset field means
  // "I have never chosen" — a great many of them, from before this control had
  // a default — and preselecting `show` there would publish someone's ethnicity
  // because they opened their profile to fix a typo and pressed save. An
  // existing blank stays private; the choice is only ever offered, never made
  // on their behalf after the fact.
  const VIS_SELECT = (id, val) => {
    const fallback = wiz.edit ? 'private' : 'show';
    const on = val || fallback;
    return `
    <select class="vis-pick" id="${id}">
      <option value="show"${on === 'show' ? ' selected' : ''}>show on my profile</option>
      <option value="discover"${on === 'discover' ? ' selected' : ''}>discovery only, not displayed</option>
      <option value="private"${on === 'private' ? ' selected' : ''}>keep completely private</option>
    </select>`;
  };

  const linkFieldsRow = (id, values = []) => `
    <div class="link-fields" id="${id}">
      ${[...values, ''].slice(0, LINK_MAX).map((v) => `
        <div class="lf-row">
          <input class="lf-input" type="url" inputmode="url" maxlength="200"
            placeholder="instagram.com/you" value="${esc(v)}">
          <span class="lf-host"></span>
          <button type="button" class="lf-x" aria-label="remove link">\u00d7</button>
        </div>`).join('')}
    </div>`;

  const readLinkFields = (id) => [...document.querySelectorAll(`#${id} .lf-input`)]
    .map((i) => normaliseLink(i.value))
    .filter((r) => r.url).map((r) => r.url);

  // null when every box is empty or valid; the first complaint otherwise
  const validateLinkFields = (id) => {
    for (const i of document.querySelectorAll(`#${id} .lf-input`)) {
      const r = normaliseLink(i.value);
      if (r.error) return `${r.error}: ${i.value.trim().slice(0, 40)}`;
    }
    return null;
  };

  function wireLinkFields(id) {
    const box = document.getElementById(id);
    if (!box) return;
    const rows = () => [...box.querySelectorAll('.lf-row')];

    const paint = () => {
      rows().forEach((row) => {
        const input = row.querySelector('.lf-input');
        const host = row.querySelector('.lf-host');
        const r = normaliseLink(input.value);
        row.classList.toggle('lf-bad', !!r.error);
        // the host is the confirmation: you typed something and we understood
        // which site it points at, before you have saved anything
        host.textContent = r.host || '';
        row.querySelector('.lf-x').hidden = rows().length <= 1 && r.empty;
      });
      // one empty box waiting at the end, and never more than one
      const list = rows();
      const empties = list.filter((r) => !r.querySelector('.lf-input').value.trim());
      if (!empties.length && list.length < LINK_MAX) addRow();
      else empties.slice(0, -1).forEach((r) => { if (r !== document.activeElement?.closest('.lf-row')) r.remove(); });
    };

    const addRow = () => {
      const row = document.createElement('div');
      row.className = 'lf-row';
      row.innerHTML = `<input class="lf-input" type="url" inputmode="url" maxlength="200"
          placeholder="another link" value="">
        <span class="lf-host"></span>
        <button type="button" class="lf-x" aria-label="remove link">\u00d7</button>`;
      box.appendChild(row);
    };

    box.addEventListener('input', paint);
    box.addEventListener('click', (e) => {
      if (!e.target.closest('.lf-x')) return;
      if (rows().length > 1) e.target.closest('.lf-row').remove();
      else e.target.closest('.lf-row').querySelector('.lf-input').value = '';
      paint();
    });
    paint();
  }

  // A row of things you add one at a time: pick from a list (or type your own),
  // and each one becomes a removable pill. Used for languages, where a single
  // free-text box meant "English, french,Spanish " arrived as one string nobody
  // could search, filter or translate.
  //
  // The value lives in the DOM as pills rather than in a variable, so re-rendering
  // a wizard step cannot lose what was already added.
  const multiAddRow = (id, options, selected = [], placeholder = 'add another…') => `
    <div class="multi-add" id="${id}">
      <div class="ma-pills">${selected.map((v) => `
        <span class="ma-pill" data-v="${esc(v)}">${esc(v)}<button type="button"
          class="ma-x" aria-label="remove ${esc(v)}">\u00d7</button></span>`).join('')}</div>
      <div class="ma-add">
        <select class="ma-pick">
          <option value="">${esc(placeholder)}</option>
          ${options.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}
          <option value="__other">something else…</option>
        </select>
        <input class="ma-other" type="text" maxlength="40" placeholder="type it" hidden>
      </div>
    </div>`;

  // Reads what is in the pills, in the order they were added.
  const readMultiAdd = (id) => [...document.querySelectorAll(`#${id} .ma-pill`)]
    .map((p) => p.dataset.v).filter(Boolean);

  function wireMultiAdd(id) {
    const box = document.getElementById(id);
    if (!box) return;
    const pills = box.querySelector('.ma-pills');
    const pick = box.querySelector('.ma-pick');
    const other = box.querySelector('.ma-other');

    const add = (raw) => {
      const v = String(raw || '').trim().slice(0, 40);
      if (!v) return;
      // case-insensitive, so "french" cannot join "French" in the same list
      const have = readMultiAdd(id).map((x) => x.toLowerCase());
      if (have.includes(v.toLowerCase())) return;
      const pill = document.createElement('span');
      pill.className = 'ma-pill';
      pill.dataset.v = v;
      pill.innerHTML = `${esc(v)}<button type="button" class="ma-x" aria-label="remove">\u00d7</button>`;
      pills.appendChild(pill);
    };

    pick.addEventListener('change', () => {
      if (pick.value === '__other') {
        other.hidden = false;
        other.focus();
      } else if (pick.value) {
        add(pick.value);
      }
      if (pick.value !== '__other') pick.value = '';
    });
    const commitOther = () => {
      add(other.value);
      other.value = '';
      other.hidden = true;
      pick.value = '';
    };
    other.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitOther(); }
      if (e.key === 'Escape') { other.value = ''; other.hidden = true; pick.value = ''; }
    });
    other.addEventListener('blur', commitOther);
    // delegated, so pills added after wiring still remove themselves
    pills.addEventListener('click', (e) => {
      const x = e.target.closest('.ma-x');
      if (x) x.closest('.ma-pill').remove();
    });
  }

  const wiz = { steps: [], idx: 0, role: null, edit: false, mode: '' };

  // The house rules, agreed once, before anything else.
  //
  // It is the first step of onboarding and it is NOT in editButtons, so it never
  // reappears as a settings panel. Three of the four are conditions of being
  // here; the fourth is a real choice and defaults to no, because an opt-in that
  // starts ticked is not one.
  //
  // The wording lives in js/terms-text.js, which the Worker also imports and
  // hashes. Rendering from that data rather than from a copy here is what makes
  // the stored digest a record of what was actually on screen.
  function termsStep() {
    return {
      key: 'terms',
      title: 'Before you start',
      sub: 'The short version of how this place works. All three are needed to continue.',
      html: `
        <div class="wz-terms">
          ${TERMS_CLAUSES.map((c) => `
          <label class="tm-row${c.required ? '' : ' tm-optional'}">
            <input type="checkbox" id="tm-${esc(c.key)}">
            <span><b>${esc(c.title)}</b>${esc(c.body)}</span></label>`).join('')}
          <p class="tm-out">Not for you? <button type="button" id="tm-signout">sign out</button></p>
        </div>`,
      mount() {
        const need = TERMS_CLAUSES.filter((c) => c.required).map((c) => `tm-${c.key}`);
        const sync = () => {
          const ok = need.every((id) => $(id).checked);
          const btn = $('wz-next');
          if (btn) btn.disabled = !ok;
        };
        need.forEach((id) => $(id).addEventListener('change', sync));
        $('tm-signout')?.addEventListener('click', async () => {
          await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
          location.href = '/';
        });
        sync();
      },
      validate() {
        const missing = TERMS_CLAUSES.filter((c) => c.required && !$(`tm-${c.key}`).checked);
        if (missing.length) return 'all three are needed to continue';
        return null;
      },
      collect: () => ({
        section: 'terms',
        version: TERMS_VERSION,
        // keyed by clause, so adding a clause to terms-text.js needs no change here
        clauses: Object.fromEntries(TERMS_CLAUSES.map((c) => [c.key, $(`tm-${c.key}`).checked])),
      }),
      skippable: false,
    };
  }

  function wizardSteps(role) {
    const a = getAccount() ?? {};
    // asked once, ever
    const isArtist = role !== 'buyer';
    // Someone who chose BOTH is a buyer too, and used to get no preferences step
    // at all: role was 'both', isArtist was true, and the step was gated on the
    // artist branch's else. The "preferences" button then opened a wizard with
    // zero steps and closed itself, which is what made it look like a fake button.
    const isBuyer = role !== 'artist';
    const steps = [];
    if (!a.termsAt) steps.push(termsStep());

    steps.push({
      key: 'basics',
      title: 'Basics',
      sub: 'Just enough to say hello. Anything marked * is needed to finish.',
      html: `
        <div class="wz-photo">
          <canvas id="wz-avatar-cv" width="120" height="120"></canvas>
          <div class="wz-photo-side">
            <label class="btn small" for="wz-avatar">${a.avatar ? 'change photo' : 'add a profile photo *'}</label>
            <input type="file" id="wz-avatar" accept="image/*" hidden>
            <p class="wz-hint" id="wz-avatar-hint">${a.avatar ? 'drag the photo to reposition' : ''}</p>
          </div>
        </div>
        <div class="fld"><label>${isArtist ? 'display name *' : 'name *'}</label>
          <input id="wz-name" maxlength="80" value="${esc(isArtist ? (a.artistDisplay || a.name) : a.name)}"></div>
        ${isArtist ? `
        <div class="fld"><label>full legal name <span class="opt">kept private unless shown</span></label>
          <div class="fld-row"><input id="wz-fullname" maxlength="120" value="${esc(a.fullName)}">
          <label class="mini-toggle"><input type="checkbox" id="wz-showfull"${a.showFullName ? ' checked' : ''}> show</label></div></div>` : ''}
        <div class="fld"><label>pronouns <span class="opt">optional</span></label>
          ${selectRow('wz-pronouns', OPTS.pronouns,
      OPTS.pronouns.includes(a.pronouns) ? a.pronouns : (a.pronouns ? 'Custom' : ''))}
          <input id="wz-pronouns-custom" maxlength="40" placeholder="your pronouns"
            value="${esc(OPTS.pronouns.includes(a.pronouns) ? '' : a.pronouns)}"
            ${OPTS.pronouns.includes(a.pronouns) || !a.pronouns ? 'hidden' : ''}></div>
        ${isArtist ? `
        <div class="fld"><label>date of birth * <span class="opt">for age verification, never shown as a date</span></label>
          <div class="fld-row"><input type="date" id="wz-dob" value="${esc(a.dob)}">
          <select id="wz-showage">
            <option value="private"${a.showAge === 'private' || !a.showAge ? ' selected' : ''}>keep private</option>
            <option value="range"${a.showAge === 'range' || a.showAge === 'decade' ? ' selected' : ''}>show the decade</option>
            <option value="year"${a.showAge === 'year' ? ' selected' : ''}>show the year</option>
          </select></div>
          <p class="wz-hint" id="wz-age-eg"></p></div>` : ''}
        <div class="fld"><label>location * <span class="opt">city and country</span></label>
          ${locationHtml({ id: 'wz-loc', value: [a.city, a.country].filter(Boolean).join(', ') })}</div>
        <div class="fld"><label>short bio <span class="opt">up to 500 characters</span></label>
          <textarea id="wz-bio" rows="3" maxlength="500">${esc(a.bio)}</textarea></div>
        <div class="fld"><label>website &amp; social links <span class="opt">one per box</span></label>
          ${linkFieldsRow('wz-links', splitList(a.links))}
          <p class="wz-hint">these appear on your storefront under your name; each one becomes a link.</p></div>
        <div class="fld"><label>languages spoken <span class="opt">add as many as you like</span></label>
          ${multiAddRow('wz-langs', OPTS.languages, splitList(a.languages), 'add a language…')}</div>
        ${!isArtist ? `<label class="mini-toggle"><input type="checkbox" id="wz-public"${a.publicProfile !== false ? ' checked' : ''}> show my profile publicly</label>` : ''}`,
      mount() {
        wireLocation('wz-loc');
        wireMultiAdd('wz-langs');
        wireLinkFields('wz-links');
        wiz.avatar = a.avatar || '';
        const cv = $('wz-avatar-cv');
        const cx = cv.getContext('2d');
        const S = 120;
        let img = null;
        let off = { x: 0, y: 0 };
        let scale = 1;
        const paint = () => {
          cx.clearRect(0, 0, S, S);
          cx.save();
          cx.beginPath();
          cx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
          cx.clip();
          if (img) cx.drawImage(img, off.x, off.y, img.width * scale, img.height * scale);
          else { cx.fillStyle = '#e1e1e1'; cx.fillRect(0, 0, S, S); }
          cx.restore();
        };
        const clampOff = () => {
          off.x = Math.min(0, Math.max(S - img.width * scale, off.x));
          off.y = Math.min(0, Math.max(S - img.height * scale, off.y));
        };
        const bake = () => {
          if (!img) return;
          const O = 512;
          const k = O / S;
          const c = document.createElement('canvas');
          c.width = c.height = O;
          c.getContext('2d').drawImage(img, off.x * k, off.y * k,
            img.width * scale * k, img.height * scale * k);
          wiz.avatar = c.toDataURL('image/jpeg', 0.86);
        };
        const setImg = (image) => {
          img = image;
          scale = Math.max(S / img.width, S / img.height);
          off = { x: (S - img.width * scale) / 2, y: (S - img.height * scale) / 2 };
          paint();
          bake();
          $('wz-avatar-hint').textContent = 'drag the photo to reposition';
        };
        paint();
        if (a.avatar) {
          const im = new Image();
          im.onload = () => { img = im; scale = Math.max(S / im.width, S / im.height); off = { x: (S - im.width * scale) / 2, y: (S - im.height * scale) / 2 }; paint(); };
          im.src = a.avatar;
        }
        $('wz-avatar').addEventListener('change', (e) => {
          const file = e.target.files[0];
          if (!file) return;
          const im = new Image();
          im.onload = () => setImg(im);
          im.src = URL.createObjectURL(file);
        });
        let dragging = null;
        cv.addEventListener('pointerdown', (e) => {
          if (!img) return;
          dragging = { x: e.clientX, y: e.clientY };
          cv.setPointerCapture(e.pointerId);
        });
        cv.addEventListener('pointermove', (e) => {
          if (!dragging || !img) return;
          off.x += e.clientX - dragging.x;
          off.y += e.clientY - dragging.y;
          dragging = { x: e.clientX, y: e.clientY };
          clampOff();
          paint();
        });
        cv.addEventListener('pointerup', () => { dragging = null; bake(); });
        // Say what the choice will actually read as. "show age range" gave no clue
        // whether that meant 30-40, "thirties", or something else.
        const ageEg = () => {
          const el = $('wz-age-eg');
          if (!el) return;
          const y = Number(String($('wz-dob').value).slice(0, 4));
          const mode = $('wz-showage').value;
          if (!y || mode === 'private') { el.textContent = mode === 'private' ? 'nothing about your age appears' : ''; return; }
          el.textContent = mode === 'year'
            ? `your page will say "Born in ${y}"`
            : `your page will say "Born in the ${Math.floor(y / 10) * 10}s"`;
        };
        $('wz-dob')?.addEventListener('input', ageEg);
        $('wz-showage')?.addEventListener('change', ageEg);
        ageEg();
        $('wz-pronouns').addEventListener('change', () => {
          $('wz-pronouns-custom').hidden = $('wz-pronouns').value !== 'Custom';
          if (!$('wz-pronouns-custom').hidden) $('wz-pronouns-custom').focus();
        });
      },
      validate() {
        if (!$('wz-name').value.trim()) return 'a display name is required';
        if (!wiz.avatar) return 'a profile photo is required';
        // Place is asked of everyone. The date of birth is asked of artists, and
        // the markup renders that field only for them — so reading it here
        // without the same condition threw on a buyer, and a buyer-only account
        // could not get past this step at all. The date is never shown as a
        // date (the storefront shows a range, a year, or nothing, by their own
        // choice), and the city can be hidden while still being known.
        if (isArtist) {
          if (!$('wz-dob').value) return 'a date of birth is required';
          const age = Math.floor((Date.now() - new Date($('wz-dob').value)) / 31557600000);
          if (!(age >= 13)) return 'you must be at least 13 to use ajiwai';
          if (age > 120) return 'please check that date of birth';
        }
        const loc = readLocationParts('wz-loc');
        if (!loc.country) return 'country is required';
        if (!loc.city) return 'city is required (you can hide it below)';
        return validateLinkFields('wz-links');
      },
      collect() {
        return {
          section: 'basics',
          avatar: wiz.avatar,
          displayName: $('wz-name').value,
          fullName: isArtist ? $('wz-fullname').value : '',
          showFullName: isArtist ? $('wz-showfull').checked : false,
          pronouns: $('wz-pronouns').value === 'Custom'
            ? $('wz-pronouns-custom').value.trim()
            : $('wz-pronouns').value,
          dob: isArtist ? $('wz-dob').value : '',
          showAge: isArtist ? $('wz-showage').value : 'private',
          city: readLocationParts('wz-loc').city,
          showCity: true,
          country: readLocationParts('wz-loc').country,
          bio: $('wz-bio').value,
          links: readLinkFields('wz-links').join(', '),
          languages: readMultiAdd('wz-langs').join(', '),
          publicProfile: isArtist ? true : $('wz-public').checked,
        };
      },
      skippable: false,
    });

    if (isArtist) {
      const p = a.practice ?? {};
      steps.push({
        key: 'practice',
        title: 'About your practice',
        sub: 'This is what a visitor reads before they look at anything. Anything marked * is needed to finish.',
        html: `
          <div class="fld"><label>how long have you been making art?</label>
            ${selectRow('wz-years', OPTS.years, p.years)}</div>
          <div class="fld"><label>which types of art do you create? *</label>
            ${chipRow('wz-types', OPTS.types, p.types ?? [])}</div>
          <div class="fld"><label>materials or techniques *</label>
            <input id="wz-materials" maxlength="240"
              placeholder="oil, film photography, linocut…" value="${esc(p.materials)}"></div>
          <div class="fld"><label>how would you describe your work? *</label>
            ${chipRow('wz-styles', OPTS.styles, p.styles ?? [])}</div>
          <div class="fld"><label>themes you explore *
            <span class="opt">this becomes the statement on your storefront</span></label>
            <textarea id="wz-themes" class="wz-sentence" rows="3" maxlength="240">${esc(p.themes)}</textarea></div>
          <div class="fld"><label>where do you find inspiration?</label>
            <textarea id="wz-inspo" class="wz-sentence" rows="2" maxlength="240">${esc(p.inspiration)}</textarea></div>
          <div class="fld-row">
            <div class="fld"><label>training *</label>${selectRow('wz-training', OPTS.training, p.training)}</div>
            <div class="fld"><label>where you are * <span class="opt">in your practice</span></label>${selectRow('wz-stage', OPTS.stage, p.stage)}</div>
            <div class="fld"><label>typical price range</label>${selectRow('wz-price', OPTS.price, p.priceRange)}</div>
          </div>
          <label class="mini-toggle ai-confirm"><input type="checkbox" id="wz-ai"${p.aiConfirm ? ' checked' : ''}>
            I confirm the artwork I upload is my original work and is not primarily generated using generative AI.</label>`,
        mount() { wireChips('wz-types'); wireChips('wz-styles'); },
        validate() {
          // The storefront's whole first impression is built from these, and an
          // empty one reads as an abandoned page rather than a quiet one. The
          // freeform boxes ask for a real answer rather than a character: two
          // words is a themes field filled in, "x" is a themes field escaped.
          if (!readChips('wz-types').values.length) return 'pick at least one type of art';
          if ($('wz-materials').value.trim().length < 3) return 'what do you work in? a word or two is plenty';
          if (!readChips('wz-styles').values.length) return 'pick at least one way to describe your work';
          if ($('wz-themes').value.trim().length < 3) return 'what do you keep coming back to?';
          if (!$('wz-training').value) return 'how did you learn?';
          if (!$('wz-stage').value) return 'where are you in your practice?';
          return null;
        },
        collect() {
          return {
            section: 'practice',
            years: $('wz-years').value,
            types: readChips('wz-types').values,
            materials: $('wz-materials').value,
            styles: readChips('wz-styles').values,
            themes: $('wz-themes').value,
            inspiration: $('wz-inspo').value,
            training: $('wz-training').value,
            stage: $('wz-stage').value,
            priceRange: $('wz-price').value,
            aiConfirm: $('wz-ai').checked,
          };
        },
        skippable: false,
      });

      const idn = a.identity ?? {};
      steps.push({
        key: 'identity',
        title: 'Identity & background',
        sub: 'Share only what feels meaningful to you. These answers are optional, and you control what appears publicly.',
        html: `
          <div class="fld"><label>ethnicity or cultural background</label>
            ${chipRow('wz-eth', OPTS.ethnicity, idn.ethnicity?.values ?? [], idn.ethnicity?.custom ?? '')}
            <p class="wz-hint">the box above welcomes something more specific: Eritrean, Métis, Korean Canadian…</p>
            ${VIS_SELECT('wz-eth-vis', idn.ethnicity?.vis)}</div>
          <div class="fld"><label>gender</label>
            ${chipRow('wz-gen', OPTS.gender, idn.gender?.values ?? [], idn.gender?.custom ?? '')}
            ${VIS_SELECT('wz-gen-vis', idn.gender?.vis)}</div>
          <div class="fld"><label>communities you'd like represented on your profile</label>
            ${chipRow('wz-com', OPTS.communities, idn.communities?.values ?? [], idn.communities?.custom ?? '')}
            ${VIS_SELECT('wz-com-vis', idn.communities?.vis)}</div>`,
        mount() { wireChips('wz-eth'); wireChips('wz-gen'); wireChips('wz-com'); },
        validate: () => null,
        collect() {
          return {
            section: 'identity',
            ethnicity: { ...readChips('wz-eth'), vis: $('wz-eth-vis').value },
            gender: { ...readChips('wz-gen'), vis: $('wz-gen-vis').value },
            communities: { ...readChips('wz-com'), vis: $('wz-com-vis').value },
          };
        },
        skippable: true,
      });

      steps.push({
        key: 'tags',
        title: 'Featured tags',
        sub: 'Up to five, shown right under your name. Pick a few, add up to two of your own.',
        html: `
          ${chipRow('wz-tags', OPTS.tagIdeas, (a.tags ?? []).filter((t) => OPTS.tagIdeas.includes(t)))}
          <input id="wz-tag-custom2" class="wz-extra-tag" maxlength="40" placeholder="one more custom tag…"
            value="${esc((a.tags ?? []).filter((t) => !OPTS.tagIdeas.includes(t))[1] ?? '')}">
          <p class="wz-hint" id="wz-tag-count"></p>`,
        mount() {
          const custom1 = (a.tags ?? []).filter((t) => !OPTS.tagIdeas.includes(t))[0] ?? '';
          document.querySelector('#wz-tags .wchip-custom').value = custom1;
          wireChips('wz-tags', () => countTags());
          const countTags = () => {
            const n = collectTags().length;
            $('wz-tag-count').textContent = `${n} / 5 selected`;
          };
          const collectTags = () => {
            const c = readChips('wz-tags');
            return [...c.values, c.custom, $('wz-tag-custom2').value.trim()]
              .filter(Boolean).slice(0, 5);
          };
          wiz.collectTags = collectTags;
          countTags();
          document.querySelector('#wz-tags .wchip-custom').addEventListener('input', countTags);
          $('wz-tag-custom2').addEventListener('input', countTags);
        },
        validate: () => null,
        collect: () => ({ section: 'tags', tags: wiz.collectTags() }),
        skippable: true,
      });
    }

    if (isBuyer) {
      const pf = a.prefs ?? {};
      steps.push({
        key: 'prefs',
        title: 'Your taste',
        sub: 'Optional, never shown publicly. It quietly improves your matches.',
        html: `
          <div class="fld"><label>types of art you're drawn to</label>
            ${chipRow('wz-ptypes', OPTS.types, pf.types ?? [])}</div>
          <div class="fld"><label>styles you gravitate toward</label>
            ${chipRow('wz-pstyles', OPTS.styles, pf.styles ?? [])}</div>
          <div class="fld"><label>colors you tend to like</label>
            <input id="wz-pcolors" maxlength="160" value="${esc(pf.colors)}"></div>
          <div class="fld"><label>price range</label>${selectRow('wz-pprice', OPTS.price, pf.priceRange)}</div>
          <label class="mini-toggle"><input type="checkbox" id="wz-pcomm"${pf.commissions ? ' checked' : ''}> open to commissioning work</label>
          <div class="fld"><label>artist communities you'd especially like to support</label>
            <input id="wz-psupport" maxlength="240" value="${esc(pf.support)}"></div>`,
        mount() { wireChips('wz-ptypes'); wireChips('wz-pstyles'); },
        validate: () => null,
        collect() {
          return {
            section: 'prefs',
            types: readChips('wz-ptypes').values,
            styles: readChips('wz-pstyles').values,
            colors: $('wz-pcolors').value,
            priceRange: $('wz-pprice').value,
            commissions: $('wz-pcomm').checked,
            support: $('wz-psupport').value,
          };
        },
        skippable: true,
      });
    }
    return steps;
  }

  // mode: 'onboard' (role question first, then all chunks) or a single step key
  // for edits from the profile page.
  // The same edit controls wherever a person is looking at their own profile.
  // They used to exist only on the Profile tab, so an artist working in the
  // Studio had to leave it to change their own name, bio or photo.
  function editButtons(a) {
    const edits = [['basics', 'edit basics']];
    if (a.roles.includes('artist')) {
      edits.push(['practice', 'your practice'], ['identity', 'identity & background'], ['tags', 'tags']);
    }
    if (a.roles.includes('buyer')) edits.push(['prefs', 'preferences']);
    return edits.map(([key, label]) => {
      const b = document.createElement('button');
      b.className = 'ghost-btn';
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => startWizard(key));
      return b;
    });
  }

  // Your own photo is always a way to change it. The Basics step opens with the
  // photo control at the top, so this lands exactly where you meant to go.
  function wireAvatarClick(el) {
    if (!el || getAccount()?.demo) return;
    el.classList.add('avatar-editable');
    el.title = 'Change your photo';
    el.addEventListener('click', () => startWizard('basics'));
  }

  function startWizard(mode) {
    showAuthPop();
    $('auth-pop')?.classList.toggle('join-flow', mode === 'join');
    $('auth-signin').hidden = true;
    $('wizard').hidden = false;
    wiz.edit = !['join', 'onboard', 'finish-profile'].includes(mode);
    wiz.mode = mode;
    if (mode === 'join') {
      wiz.quickDraft = {};
      const a = getAccount();
      if (!a.roles.length) renderRoleStep();
      else startQuickSteps();
    } else if (mode === 'onboard') {
      renderRoleStep();
    } else {
      // 'both' matters here: collapsing it to 'artist' hides the buyer steps from
      // exactly the people who chose to be both.
      const signedIn = getAccount();
      wiz.role = signedIn.roles.includes('artist')
        ? (signedIn.roles.includes('buyer') ? 'both' : 'artist')
        : 'buyer';
      const needsBasics = !artistBasicsComplete({ ...signedIn, artist_display: signedIn.artistDisplay });
      wiz.steps = mode === 'finish-profile'
        ? wizardSteps(wiz.role).filter((step) => step.key !== 'terms' && (step.key !== 'basics' || needsBasics))
        : wizardSteps(wiz.role).filter((s) => s.key === mode);
      wiz.idx = 0;
      renderWizardStep();
    }
  }

  function renderRoleStep() {
    const quick = wiz.mode === 'join';
    if (quick) {
      $('auth-close').hidden = true;
      $('auth-pop').toggleAttribute('data-nodismiss', true);
    }
    $('wizard').innerHTML = `
      ${quick ? '<p class="join-kicker">Your invitation to ajiwai</p>' : ''}
      <p class="auth-title">how will you use ajiwai?</p>
      ${quick ? '<p class="wz-sub">A few essentials, then a space for your work.</p>' : ''}
      <div class="role-cards">
        <button type="button" data-role="buyer"><b>buyer</b><span>find art that fits your space</span></button>
        <button type="button" data-role="artist"><b>artist</b><span>show and sell your work</span></button>
        <button type="button" data-role="both"><b>both</b><span>collect and create</span></button>
      </div><p class="wz-error" id="wz-error" role="alert"></p>
      ${quick ? '<button type="button" class="ghost-btn" id="join-signout">use a different account</button>' : ''}`;
    wireJoinSignout();
    document.querySelectorAll('.role-cards button').forEach((btn) =>
      btn.addEventListener('click', async (e) => {
        if (wiz.saving) return;
        wiz.saving = true;
        const buttons = [...document.querySelectorAll('.role-cards button')];
        buttons.forEach((b) => { b.disabled = true; });
        const role = e.currentTarget.dataset.role;
        const roles = role === 'both' ? ['buyer', 'artist'] : [role];
        try {
        const r = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ section: 'roles', roles }),
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data.message || data.error || 'Could not save your choice. Try again.');
        setAccount(data.user);
        renderAccount();
        wiz.role = role;
        if (quick) { startQuickSteps(); return; }
        wiz.steps = wizardSteps(role);
        wiz.idx = 0;
        renderWizardStep();
        } catch (error) {
          $('wz-error').textContent = error.message || 'Check your connection and try again.';
        } finally {
          wiz.saving = false;
          buttons.forEach((b) => { b.disabled = false; });
        }
      }));
  }

  function wireJoinSignout() {
    $('join-signout')?.addEventListener('click', async () => {
      if (wiz.saving) return;
      wiz.saving = true;
      $('join-signout').disabled = true;
      try {
        const r = await fetch('/api/auth/logout', { method: 'POST' });
        if (!r.ok) throw new Error('Could not sign out. Try again.');
        location.href = '/';
      } catch (error) {
        $('wz-error').textContent = error.message || 'Check your connection and try again.';
        $('join-signout').disabled = false;
        wiz.saving = false;
      }
    });
  }

  function quickSteps() {
    const a = getAccount();
    const artist = a.roles.includes('artist');
    const draft = wiz.quickDraft;
    // Defaults are suggestions for a fresh invitation, never replacements for
    // saved answers or an intentionally cleared field while going Back.
    const freshLocation = !draft.artist && !a.city && !a.country;
    const city = draft.artist?.city ?? (freshLocation ? 'New York, NY' : a.city);
    const country = draft.artist?.country ?? (freshLocation ? 'United States' : a.country);
    const steps = [{
      key: 'name', title: 'What should we call you?',
      sub: artist ? 'The name visitors will see beside your work. You can change it later.' : 'The name you would like to use here.',
      html: `<div class="fld"><label for="join-name">${artist ? 'Artist or display name' : 'Your name'}</label>
        <input id="join-name" autocomplete="name" maxlength="80" value="${esc(draft.name?.displayName ?? (a.artistDisplay || a.name))}" required></div>
        <p class="join-aside">Your photo, bio and other details can come later.</p>`,
      collect: () => ({ section: 'onboarding', step: 'name', displayName: $('join-name').value }),
    }];
    if (artist) steps.push({
      key: 'artist', title: 'A few essentials',
      sub: 'Where you make your work, and your date of birth for age verification.',
      html: `<div class="fld"><label for="join-country">Where you make your work</label>
        ${locationHtml({ id: 'join', compact: true, value: [city, country].filter(Boolean).join(', ') })}</div>
        <div class="fld"><label for="join-dob">Date of birth</label><input id="join-dob" type="date" autocomplete="bday" value="${esc(draft.artist?.dob ?? a.dob)}" required aria-describedby="join-age-note">
        <p class="wz-hint" id="join-age-note">Kept private. You must be at least 13 to use ajiwai.</p></div>`,
      mount: () => wireLocation('join'),
      collect: () => ({ section: 'onboarding', step: 'artist', ...readLocationParts('join'), dob: $('join-dob').value }),
    });
    // The same wording, version, explicit unticked choices and evidence API as
    // the full wizard. Keep the agreement in the visible sequence on Back.
    if (wiz.quickNeedsTerms) steps.push(termsStep());
    return steps;
  }

  function startQuickSteps() {
    const a = getAccount(), record = onboardingRecord(a);
    wiz.quickNeedsTerms = !a.termsAt;
    wiz.steps = quickSteps();
    wiz.idx = !record.nameSaved ? 0
      : a.roles.includes('artist') && !record.artistSaved ? 1 : wiz.steps.length - 1;
    renderQuickStep();
  }

  function renderQuickStep() {
    wiz.steps = quickSteps();
    const step = wiz.steps[wiz.idx];
    const last = wiz.idx === wiz.steps.length - 1;
    $('auth-close').hidden = true;
    $('auth-pop').toggleAttribute('data-nodismiss', true);
    $('wizard').innerHTML = `<p class="join-kicker">Your account · ${wiz.idx + 1} of ${wiz.steps.length}</p>
      <h2 class="auth-title" id="join-title" tabindex="-1">${step.title}</h2>
      <p class="wz-sub">${step.sub}</p>
      <form id="join-form" novalidate><div class="wz-body">${step.html}</div>
        <p class="wz-error" id="wz-error" role="alert"></p>
        <div class="wz-nav">
          <button type="button" class="ghost-btn" id="join-back">← back</button>
          <button type="submit" class="btn solid" id="wz-next">${last ? 'create my space' : 'continue →'}</button>
        </div><p class="join-save-note">Each step is saved as you continue.</p>
        ${step.key !== 'terms' ? '<button type="button" class="ghost-btn" id="join-signout">use a different account</button>' : ''}</form>`;
    step.mount?.();
    wireJoinSignout();
    $('join-title').focus();
    const errorFor = (message, field) => {
      $('wz-error').textContent = message;
      const el = field && $(field);
      if (el) { el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', 'wz-error'); el.focus(); }
    };
    $('join-back').addEventListener('click', () => {
      if (wiz.saving) return;
      if (step.key !== 'terms') wiz.quickDraft[step.key] = step.collect();
      if (!wiz.idx) { renderRoleStep(); return; }
      wiz.idx--;
      renderQuickStep();
    });
    $('join-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (wiz.saving) return;
      const payload = step.collect();
      if (step.key === 'name' && !payload.displayName.trim()) return errorFor('Enter the name you would like people to see.', 'join-name');
      if (step.key === 'artist') {
        if (!payload.city.trim()) return errorFor('Add your city.', 'join-city');
        if (!payload.country.trim()) return errorFor('Add your country.', 'join-country');
        const error = birthDateError(payload.dob);
        if (error) return errorFor(error, 'join-dob');
      }
      const error = step.validate?.();
      if (error) return errorFor(error);
      if (step.key !== 'terms') wiz.quickDraft[step.key] = payload;
      wiz.saving = true;
      const controls = [...$('join-form').querySelectorAll('input, select, button')];
      controls.forEach((el) => { el.disabled = true; });
      $('join-form').setAttribute('aria-busy', 'true');
      $('wz-error').textContent = '';
      const send = async (body) => {
        const r = await fetch('/api/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const data = await r.json();
        if (!r.ok) throw Object.assign(new Error(data.error || 'Could not save. Try again.'), { field: data.field });
        setAccount(data.user);
        renderAccount();
      };
      try {
        if (step.key !== 'terms' || !getAccount().termsAt) await send(payload);
        if (last) {
          await send({ section: 'onboarding', step: 'complete' });
          recordOnboardingEvent('Account setup completed');
          closeAuthPop();
          onOnboardingComplete();
        } else { wiz.idx++; renderQuickStep(); }
      } catch (err) {
        recordOnboardingEvent('Account save needs retry');
        controls.forEach((el) => { el.disabled = false; });
        errorFor(err.message || 'Check your connection and try again.', err.field);
      } finally {
        wiz.saving = false;
        controls.forEach((el) => { el.disabled = false; });
        $('join-form')?.removeAttribute('aria-busy');
      }
    });
  }

  function renderWizardStep() {
    const step = wiz.steps[wiz.idx];
    if (!step) {
      const completedSetup = wiz.mode === 'onboard' || wiz.mode === 'terms';
      closeAuthPop();
      // Refresh whatever is on screen. Editing basics from the Studio used to
      // leave the storefront showing the old name and photo until you navigated
      // away and back, which reads as the save not having worked.
      if (!$('profile-view').hidden) renderProfile();
      if (!$('studio-view').hidden) renderStudio();
      if (completedSetup) onOnboardingComplete();
      return;
    }
    const dots = wiz.steps.length > 1
      ? `<div class="wz-dots">${wiz.steps.map((_, i) =>
        `<span class="${i === wiz.idx ? 'on' : i < wiz.idx ? 'done' : ''}"></span>`).join('')}</div>`
      : '';
    const canDeferArtistSetup = !wiz.edit && wiz.role !== 'buyer'
      && !['terms', 'basics'].includes(step.key);
    $('wizard').innerHTML = `
      ${dots}
      <p class="auth-title">${step.title}</p>
      <p class="wz-sub">${step.sub}</p>
      <div class="wz-body">${step.html}</div>
      <p class="wz-error" id="wz-error"></p>
      <div class="wz-nav">
        <div class="wz-nav-left">
          ${wiz.idx > 0 && !wiz.edit ? '<button type="button" class="ghost-btn" id="wz-back">\u2190 back</button>' : ''}
          ${step.skippable && !wiz.edit && !canDeferArtistSetup ? '<button type="button" class="ghost-btn" id="wz-skip">skip for now</button>' : ''}
          ${canDeferArtistSetup ? '<button type="button" class="ghost-btn" id="wz-defer">skip the rest for now</button>' : ''}
        </div>
        <button type="button" class="btn small solid go" id="wz-next">
          ${wiz.edit || wiz.idx === wiz.steps.length - 1 ? 'done ✓' : 'continue'}</button>
      </div>`;
    // The rules are a gate, so the X comes off: dismissing it would mean using
    // the site without agreeing. A new account's Basics page is the other small
    // gate: it is the minimum usable artist profile the rest of the app relies
    // on. Everything after it can be deferred explicitly.
    // ONE expression governs both doors. Hiding the X alone left Escape working,
    // so the step that exists to be unskippable was skippable by one keypress —
    // and b7981e6's own note said a modal that must not close on Escape "has to
    // say so". This is it saying so, declaratively, next to the other half:
    // separate statements in separate places is how the two drift apart, which is
    // the shape we have now found five times in a day. (ajiwai-ea's catch.)
    const locked = step.key === 'terms' || (wiz.mode === 'onboard' && step.key === 'basics');
    const closeX = $('auth-close');
    if (closeX) closeX.hidden = locked;
    $('auth-pop')?.toggleAttribute('data-nodismiss', locked);
    step.mount?.();
    $('wz-next').addEventListener('click', async () => {
      const err = step.validate();
      if (err) { $('wz-error').textContent = err; return; }
      const payload = step.collect();
      const r = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!r.ok) {
        $('wz-error').textContent = (await r.json().catch(() => ({}))).error ?? 'something went wrong';
        return;
      }
      setAccount((await r.json()).user);
      renderAccount();
      // The moment the minimum artist profile exists, remember that the richer
      // profile is still unfinished. This makes the reminder robust even if the
      // modal is later closed with its X instead of the explicit defer button.
      if (wiz.mode === 'onboard' && wiz.role !== 'buyer' && step.key === 'basics') {
        const deferred = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ section: 'profileSetup', state: 'deferred' }),
        }).catch(() => null);
        if (!deferred?.ok) {
          $('wz-error').textContent = deferred
            ? ((await deferred.json().catch(() => ({}))).error
              ?? 'your basics saved, but the remaining setup could not be deferred')
            : 'your basics saved, but the remaining setup could not be deferred; check your connection';
          return;
        }
        setAccount((await deferred.json()).user);
        renderAccount();
      }
      const finishingArtistSetup = ['onboard', 'finish-profile'].includes(wiz.mode)
        && wiz.role !== 'buyer' && wiz.idx === wiz.steps.length - 1;
      if (finishingArtistSetup) {
        const completed = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ section: 'profileSetup', state: 'complete' }),
        }).catch(() => null);
        if (!completed?.ok) {
          $('wz-error').textContent = completed
            ? ((await completed.json().catch(() => ({}))).error
              ?? 'your profile details saved, but setup could not be marked complete')
            : 'your profile details saved, but setup could not be marked complete; check your connection';
          return;
        }
        setAccount((await completed.json()).user);
        renderAccount();
      }
      wiz.idx += 1;
      renderWizardStep();
    });
    $('wz-skip')?.addEventListener('click', () => {
      wiz.idx += 1;
      renderWizardStep();
    });
    $('wz-defer')?.addEventListener('click', () => {
      // The durable reminder was written as Basics completed, before this page
      // appeared. Leaving now therefore needs no second request and still works
      // if the connection drops between the two screens.
      closeAuthPop();
      if (wiz.mode === 'onboard') onOnboardingComplete();
    });
    // Back SAVES FIRST, then goes back.
    //
    // Completed steps were already saved when you pressed continue, so those came
    // back filled in. The step you are standing on was not, so anything typed on
    // it since arriving was thrown away by the trip backwards, which is the one
    // moment a person is most likely to have typed something they care about.
    //
    // It saves without validating on purpose: back is not "finish this", so a
    // half-answered step must still be allowed to keep its half. The server takes
    // partial sections happily (every field is clipped and defaulted), and
    // validation still runs on the way forward. If the save fails we go back
    // anyway rather than trapping someone behind a network error.
    $('wz-back')?.addEventListener('click', async () => {
      const back = $('wz-back');
      back.disabled = true;
      try {
        const r = await fetch('/api/profile', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(step.collect()),
        });
        if (r.ok) { setAccount((await r.json()).user); renderAccount(); }
      } catch { /* offline: the trip back still has to work */ }
      back.disabled = false;
      wiz.idx = Math.max(0, wiz.idx - 1);
      wiz.steps = wizardSteps(wiz.role);      // rebuild against the saved account
      renderWizardStep();
    });
    $('wizard').scrollTop = 0;
  }

  return { startWizard, editButtons, wireAvatarClick };
}
