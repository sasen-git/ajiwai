import { MODERATION_FEEDBACK_ITEMS as FEEDBACK_LABEL } from './listing-rules.js?v=1';
import {
  ORNATE_FRAMES, ORNATE_BY_ID, WOOD_POOL,
  woodAtlas, getAtlas, frameThumb,
} from './ornate-frames.js?v=4';
import { loadImage as loadImageFile, variant, putMedia } from './upload-studio.js?v=2';
import { checkComment } from './contact-filter.js?v=1';
import {
  DEMO_VANGOGH_BANNER, demoFrameDefaults, ROOM_NARROW, ROOM_WALLS, ROOM_CHROMES, ROOM_LOGOS,
  ROOM_HANGS, ROOM_HANG_ART, WALL_INK,
  activeCrop, bannerSource, normaliseCrop, clampCrop, applyCrop, tintChrome, applyLogoColor,
  unusableLogoColors, logoColorUsable,
} from './storefront-room.js?v=1';

export const SHARE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="6" cy="12" r="2.6"/><circle cx="17.5" cy="5.5" r="2.6"/><circle cx="17.5" cy="18.5" r="2.6"/>'
  + '<path d="M8.4 10.8 15.1 6.9M8.4 13.2l6.7 3.9"/></svg>';

export function artistShareUrl(origin, artistId, artworkId = '') {
  const url = new URL('/app', origin);
  url.searchParams.set('tab', 'artist');
  url.searchParams.set('artist', artistId);
  if (artworkId) url.searchParams.set('art', artworkId);
  return url.toString();
}

export async function copyShareLink(url, btn, showFlash = () => {}) {
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; }
  catch { /* clipboard refused: fall through */ }
  if (!ok) {
    const field = document.createElement('textarea');
    field.value = url;
    field.setAttribute('readonly', '');
    field.setAttribute('aria-hidden', 'true');
    field.style.cssText = 'position:fixed;inset:0 auto auto -9999px;opacity:0';
    document.body.appendChild(field);
    field.select();
    try { ok = document.execCommand('copy'); } catch { /* unsupported */ }
    field.remove();
  }
  if (!ok) showFlash('could not copy the link — copy it from the address bar');
  if (ok && btn) {
    btn.classList.add('copied');
    // The storefront's control carries a word to change; the one on a piece is
    // the arrow alone, so its confirmation lives in the label a pointer or a
    // screen reader would reach instead.
    const label = btn.querySelector('.share-label');
    const prevText = label ? label.textContent : '';
    const prevTitle = btn.getAttribute('title');
    const prevAria = btn.getAttribute('aria-label');
    if (label) label.textContent = 'link copied';
    else {
      btn.setAttribute('title', 'link copied');
      btn.setAttribute('aria-label', 'link copied');
    }
    setTimeout(() => {
      btn.classList.remove('copied');
      if (label) label.textContent = prevText;
      else {
        if (prevTitle === null) btn.removeAttribute('title'); else btn.setAttribute('title', prevTitle);
        if (prevAria === null) btn.removeAttribute('aria-label'); else btn.setAttribute('aria-label', prevAria);
      }
    }, 1600);
  }
  return ok;
}

// Layout, viewing mode, and authority are deliberately separate. A real artist
// opens their own quiet management view; everyone else opens the dressed room.
// The signed-in demo is the one deliberate exception to the default: it starts
// in visitor view so the tour cannot land in a half-owner/half-visitor hybrid,
// but an explicit exit still reveals the same plain Studio layout contract.
export function storefrontPresentation({
  isDemoArtist = false,
  accountIsDemo = false,
  ownsArtist = false,
  asVisitor = null,
} = {}) {
  const visitorView = asVisitor ?? (isDemoArtist || !ownsArtist);
  const ownerView = ownsArtist && !visitorView;
  const studioLayout = !visitorView
    && (ownerView || (isDemoArtist && accountIsDemo));
  return { ownerView, studioLayout, visitorView };
}

// Storefront dressing belongs to the visitor-facing room, not to the artist's
// working view. Keep the saved object untouched (the editor still needs every
// choice), but give the renderer one canonical neutral presentation whenever it
// is showing Studio. The room editor opts back into the dressed presentation so
// its live preview continues to show exactly what a visitor will see.
export function storefrontDressing(studio = {}, dressed = true) {
  if (dressed) return studio;
  return {
    ...studio,
    wall: 'gesso',
    hang: 'gallery',
    featured: '',
    featuredList: [],
    frames: {},
    note: '',
    listening: '',
    listeningUrl: '',
    banner: '',
    chrome: 'auto',
    logoColor: 'auto',
    reveal: false,
    goldCord: false,
  };
}

export function createStorefrontController(runtime) {
  const {
    $, accountReady, artImgTag, artPrice, catalogReady, demoAccount,
    detailsPanel, esc, listingItem, loadLiveArtworks, loadVanGogh,
    metItem, openArtPop, openAuthPop, openDemoWork, requireReal,
    revealArtImgs, setAccount, showFlash, state, switchTab,
    wireStorefrontVisibility,
  } = runtime;
  let demoImagesObserver = null;

  function roomShareUrl(artistId) {
    return artistShareUrl(location.origin, artistId);
  }

  async function copyRoomLink(artistId, btn) {
    return copyShareLink(roomShareUrl(artistId), btn, showFlash);
  }

  function blobDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('could not read image'));
      reader.readAsDataURL(blob);
    });
  }

  // Hang an ornate frame on a DOM image, the same way the Match workspace does
  // (border-image from the atlas the canvas renderer builds). The border width
  // scales with the rendered piece and the atlas arrives async, so both sides
  // are wired: cached atlas applies now, a fresh build applies on ready.
  const frameName = (id) => ORNATE_BY_ID[id]?.name
    || WOOD_POOL.find((w) => w.id === id)?.name || 'no frame';

  function ornateBorder(img, frameId, { minPx = 16, maxPx = 44, onReady = null,
    decodeFrame = false, isCurrent = () => true } = {}) {
    // Existing callers wait for the border assignment. A coordinated demo
    // reveal also decodes the atlas, so its data URL cannot pop in mid-fade.
    let told = false;
    const ready = () => { if (!told) { told = true; onReady?.(); } };
    const painted = (atlas) => {
      if (!decodeFrame) { ready(); return; }
      atlas.decoded ??= new Promise((resolve) => {
        const image = new Image();
        image.onload = () => (image.decode ? image.decode().catch(() => {}) : Promise.resolve()).then(resolve);
        image.onerror = resolve;
        image.src = atlas.url;
      });
      atlas.decoded.then(() => { if (isCurrent()) ready(); });
    };
    // wood mouldings render synchronously; the golds build an atlas per aspect
    if (frameId && frameId.startsWith('wood-')) {
      const atlas = woodAtlas(frameId);
      if (!atlas) { img.style.border = ''; img.style.borderImage = ''; ready(); return; }
      const paint = () => {
        if (!isCurrent()) return;
        const w = img.getBoundingClientRect().width || img.naturalWidth || 600;
        const px = Math.round(Math.min(maxPx, Math.max(minPx, w * 0.045)));
        img.style.border = `${px}px solid transparent`;
        img.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
        img.style.borderRadius = '0';
        painted(atlas);
      };
      if (img.complete && img.naturalWidth) paint();
      else img.addEventListener('load', paint, { once: true });
      return;
    }
    const cfg = ORNATE_BY_ID[frameId];
    if (!cfg) { img.style.border = ''; img.style.borderImage = ''; ready(); return; }
    const apply = (atlas) => {
      if (!atlas || !isCurrent()) return;
      atlas.url ??= atlas.canvas.toDataURL('image/png');
      const w = img.getBoundingClientRect().width || img.naturalWidth || 600;
      const px = Math.round(Math.min(maxPx, Math.max(minPx, w * 0.055)));
      img.style.border = `${px}px solid transparent`;
      img.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
      img.style.borderRadius = '0';
      painted(atlas);
    };
    const go = () => {
      const aspect = (img.naturalWidth || 3) / (img.naturalHeight || 4);
      apply(getAtlas(frameId, cfg.defaultTone, aspect, apply));
    };
    if (img.complete && img.naturalWidth) go();
    else img.addEventListener('load', go, { once: true });
  }

  function warmDemoFrame(img, frame) {
    const cfg = ORNATE_BY_ID[frame];
    if (!cfg) return;
    const [w, h] = img.style.aspectRatio.split('/').map(Number);
    const width = Number(img.getAttribute('width')) || w;
    const height = Number(img.getAttribute('height')) || h;
    // Demo pixel dimensions are known. Start the cached atlas alongside the
    // photo request, not after its download + decode. Deep lazy tiles only call
    // this when they enter the existing near-viewport loading boundary.
    if (width > 0 && height > 0) getAtlas(frame, cfg.defaultTone, width / height);
  }

  // One opacity reveal for each complete object, rather than separate image,
  // frame and caption transitions. Lazy images do not start work until their
  // load event; a slow image never times out into a bare, unframed painting.
  function revealDemoObject(element, img = null, frame = '') {
    element.classList.add('av-soft-reveal');
    element.dataset.reveal = 'waiting';
    if (img?.getAttribute('src') && frame) warmDemoFrame(img, frame);
    const current = () => element.isConnected && element.dataset.reveal === 'waiting';
    const show = () => { if (current()) element.dataset.reveal = 'ready'; };
    const loaded = async () => {
      if (img?.naturalWidth && img.decode) await img.decode().catch(() => {});
      if (!current()) return;
      if (!img?.naturalWidth || !frame) { show(); return; }
      // Start this bound AFTER artwork decode, not at mount (which would expire
      // before a lazy image even loads). Failed frames cannot hide the artwork;
      // late atlas callbacks are invalidated so they cannot jump onto it later.
      const timer = setTimeout(() => {
        if (!current()) return;
        img.style.borderImage = '';
        show();
      }, 5000);
      ornateBorder(img, frame, { decodeFrame: true, isCurrent: current,
        onReady: () => { clearTimeout(timer); show(); } });
    };
    if (!img || (img.getAttribute('src') && img.complete)) void loaded();
    else {
      img.addEventListener('load', loaded, { once: true });
      img.addEventListener('error', show, { once: true });
    }
  }

  // The compact onboarding preview uses the saved room palette and the same
  // drape/frame renderers as the visitor storefront, not a pretend mock image.
  function renderFirstStorefrontPreview(container, listing, studio = {}) {
    const frame = studio.featuredList?.find((f) => f.id === listing.id)?.frame || studio.frames?.[listing.id] || '';
    container.className = 'storefront-scene';
    container.dataset.wall = studio.wall || 'gesso';
    container.dataset.goldCord = studio.goldCord === false ? 'off' : 'on';
    container.style.setProperty('--wall', WALL_INK[studio.wall] || WALL_INK.gesso);
    container.innerHTML = `<figure class="av-entrance">
      <img src="${esc(listing.photos?.[0]?.url || listing.media?.[0] || '')}" alt="${esc(listing.title)}">
      <figcaption><strong>${esc(listing.title)}</strong><span>${esc(artPrice({ priceCents: listing.price_cents }))}</span></figcaption>
    </figure>`;
    const img = container.querySelector('img');
    if (frame) ornateBorder(img, frame, { minPx: 12, maxPx: 28 });
  }

  // Three explicit viewers, per the seam map: the DEMO (Vincent — no follow, no
  // report, museum captions), the OWNER (manage/view-as-visitor, no follow or
  // report on their own page), and the VISITOR (everyone else, and the owner when
  // they ask to see the page as one). Visitor mode renders the owner as a visitor;
  // arrive:false keeps the curtain from replaying on such re-renders.

  // A practising artist can carry a dozen tags, and on a phone a tag row became a
  // column: eight chips, eight lines, and the work itself pushed below the fold.
  // Collapsed to a single row, with the count sharing that row so the whole thing
  // costs one line rather than two.
  //
  // Takes the row rather than looking it up, because the same chips are rendered
  // twice under different names: the Studio's storefront header uses .ac-tags and
  // the public storefront uses #pf-tags. One behaviour, both callers. The toggle
  // is created here, so neither template carries markup for it.
  //
  // Chips are HIDDEN rather than the row being clipped. A max-height clip has to
  // guess where a row ends, and these pills are rem-sized, so the guess is wrong
  // at some font sizes; hiding the chips that wrapped asks the layout where the
  // row ended instead of telling it.
  function collapseTagRow(row) {
    if (!row || row.dataset.clipWired) return;
    row.dataset.clipWired = '1';
    const chips = [...row.children];
    if (chips.length < 2) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pf-tags-more';
    btn.hidden = true;
    row.appendChild(btn);          // inside the row, so the count shares the line

    const showAll = () => chips.forEach((c) => c.style.removeProperty('display'));

    const collapse = () => {
      showAll();
      if (window.innerWidth > 820) { btn.hidden = true; return; }   // desktop wraps freely
      const top = chips[0].offsetTop;
      let keep = chips.filter((c) => c.offsetTop === top).length;
      if (keep === chips.length) { btn.hidden = true; return; }     // already one row
      btn.hidden = false;
      // The count is itself a flex item, so adding it can push the last chip onto
      // a second row. Give back chips until everything, count included, fits on
      // one line. At least one chip always survives: a bare "+8 more" would say
      // nothing about what the tags are.
      // "on the first row" is a BAND, not an exact offsetTop: the count is
      // centred against chips that are taller than it, so an equality test says
      // it wrapped when it is sitting right there.
      const onFirstRow = () => btn.offsetTop < chips[0].offsetTop + chips[0].offsetHeight;
      for (;;) {
        chips.forEach((c, i) => { c.style.display = i < keep ? '' : 'none'; });
        btn.textContent = `+${chips.length - keep} more`;
        if (keep <= 1 || onFirstRow()) break;
        keep -= 1;
      }
      btn.setAttribute('aria-expanded', 'false');
    };

    const expand = () => {
      showAll();
      btn.hidden = false;
      btn.textContent = 'fewer';
      btn.setAttribute('aria-expanded', 'true');
    };

    btn.addEventListener('click', () => {
      if (btn.getAttribute('aria-expanded') === 'true') collapse();
      else expand();
    });
    // a rotation changes how many chips fit, so the row has to be recomputed
    window.addEventListener('resize', () => {
      if (btn.getAttribute('aria-expanded') !== 'true') collapse();
    });
    collapse();
  }

  async function openArtistView(artistId, { asVisitor = null, arrive = true,
    dressed: forceDressed = false, studioOverride = null, artworkId = '',
    invitation = false, isCurrent = () => true } = {}) {
    // Vincent's room is the demo: same renderer, different sources. Works come
    // from the static dataset, the dressing from demoStudio(), and pieces open
    // through openDemoWork so no buy button ever appears on a museum classic.
    const isDemo = artistId === 'demo-vangogh';
    // Who is looking must be settled before deciding what they see. On a cold
    // share-link load, boot fires this before /api/me lands; computing `own`
    // against a still-null account gave the owner a half-and-half page — prices
    // (workMeta reads account live, later, in the template) but no owner strip.
    await accountReady;
    const account = runtime.account;
    const own = !!account && !account.demo && account.id === artistId && !isDemo;
    const { ownerView, studioLayout, visitorView } = storefrontPresentation({
      isDemoArtist: isDemo,
      accountIsDemo: !!account?.demo,
      ownsArtist: own,
      asVisitor,
    });
    let card = null;
    let sections = {};
    let studio = {};
    let works = [];
    let vgById = null;
    let reviews = { count: 0, average: 0, reviews: [] };
    if (isDemo) {
      const vg = await loadVanGogh();
      const da = demoAccount();
      card = {
        name: da.artistDisplay, fullName: '', avatar: da.avatar, pronouns: da.pronouns,
        age: '', location: 'Arles, France', bio: da.bio, identity: [], tags: da.tags,
        practice: da.practice, links: '', languages: '',
      };
      studio = await demoStudio();
      vgById = Object.fromEntries(vg.works.map((w) => [w.id, w]));
      works = vg.works.map((w) => ({
        id: w.id, title: w.title, priceCents: w.priceCents, medium: w.medium,
        pxW: w.pxW, pxH: w.pxH,
        media: [w.image], likeCount: 0, commentCount: 0,
        status: w.sold ? 'sold' : 'live', soldAt: w.soldAt ?? null,
      }));
      // The demo's collector notes are part of the same fiction as its listings —
      // period-voiced and plainly Vincent's world, never mistakable for real
      // social proof. The pair also shows both states of the name checkbox:
      // Theo signed his, the Brussels buyer (Anna Boch, in life) stayed
      // "a collector", which is the default.
      reviews = {
        count: 2,
        average: 5,
        reviews: [
          { artworkId: 'vg-almond-blossom', stars: 5, by: 'Theo van Gogh',
            body: 'Hung above the little one\u2019s cradle. Jo and I look up at the branches every morning; it feels like a promise kept.' },
          { artworkId: 'vg-red-vineyard', stars: 5, by: 'a collector, Brussels',
            body: 'Four hundred francs at Les Vingt, and worth every one. The vines burn like nothing else in the hall.' },
        ],
      };
    } else {
      try {
        const d = await (await fetch(`/api/artists?id=${encodeURIComponent(artistId)}`)).json();
        card = d.artist ?? null;
        sections = d.sections ?? {};
        studio = d.studio ?? {};
      } catch { /* offline */ }
      if (!card) return;
      // The API blanks whatever you have hidden, which is right for every other
      // reader and wrong for you: a hidden section would simply not be on the
      // page, and a section that is not on the page cannot be brought back. Your
      // own copy is restored from `account`, which already holds all of it.
      // visitorView is excluded on purpose, since that view exists to answer "what
      // does someone else see" and restoring here would make it lie.
      if (own && !visitorView && account) {
        if (account.bio) card.bio = account.bio;
        if (account.links) card.links = account.links;
        if (account.languages) card.languages = account.languages;
        if ((account.tags ?? []).length) card.tags = account.tags;
        if (Object.keys(account.practice ?? {}).length) card.practice = account.practice;
      }
      try {
        works = (await (await fetch(`/api/artworks?artist=${encodeURIComponent(artistId)}`)).json()).artworks ?? [];
      } catch { /* none */ }
      try {
        reviews = await (await fetch(`/api/reviews?of=${encodeURIComponent(artistId)}`)).json();
      } catch { /* the stars line simply stays absent */ }
    }
    // Demo has no liked-pieces section. Do not fetch the unrelated catalogue
    // merely to show its real visitor page during the invitation.
    if (!isDemo) await catalogReady;
    if (!isCurrent()) return;
    const p = card.practice ?? {};
    // Generation belongs in the fact rail; the introduction stays to place and
    // pronouns, matching the artist-details handoff without repeating a fact.
    const profileMeta = [
      card.location ? `<span>${esc(card.location)}</span>` : '',
      card.pronouns ? `<i>${esc(card.pronouns)}</i>` : '',
    ].filter(Boolean).join('<span class="av-meta-dot" aria-hidden="true"></span>');
    const profileDetails = detailsPanel(card, p, { owner: ownerView });
    const chips = [...card.identity, ...card.tags].slice(0, 6);
    // The room this storefront hangs in. Validated again here because the page
    // renders whatever the API sends, and an unknown wall must fall back to the
    // default rather than to an unstyled section.
    // A room is dressed FOR VISITORS. Opening your own storefront is the one
    // arrival that is not a visit: you are on your way to the studio or the
    // editor, and the dressing costs a banner image fetch and an arrival
    // animation to show you what you already know your room looks like. So your
    // own page opens plain, and "view as visitor" is what puts the room back.
    // That is also the honest split, since view-as-visitor is exactly the
    // question "what does someone else see".
    // forceDressed is the room editor: it previews onto the live room BEHIND it,
    // so the one place that needs your own page dressed is the one place you are
    // there to change how it looks. It is separate from visitor mode because
    // the artist should keep their own controls while dressing; borrowing the
    // visitor view would take the customize button away mid-task.
    const dressed = !studioLayout || forceDressed;
    // The room editor previews unsaved settings through this: what is on screen
    // has to be what is in the editor, not what was last written to the database.
    if (studioOverride) studio = { ...studio, ...studioOverride };
    studio = storefrontDressing(studio, dressed);
    const wall = ROOM_WALLS.some(([k]) => k === studio.wall) ? studio.wall : 'gesso';
    const hang = ROOM_HANGS.some(([k]) => k === studio.hang) ? studio.hang : 'gallery';
    // Up to three pieces hang large, in the artist's order, each optionally in
    // an ornate frame. The old single `featured` string is the fallback, so
    // rooms saved before this (and the demo canon) keep their entrance.
    // A stale saved room (one intermediate build wrote duplicate ids) must not
    // hang the same piece twice, so the list is deduped here where it is read.
    const featSeen = new Set();
    const featuredList = (Array.isArray(studio.featuredList) && studio.featuredList.length
      ? studio.featuredList : (studio.featured ? [{ id: studio.featured, frame: '' }] : []))
      .map((f) => ({ frame: f.frame || '', w: works.find((w) => w.id === f.id) }))
      .filter((f) => f.w && !featSeen.has(f.w.id) && featSeen.add(f.w.id))
      .slice(0, 3);
    // The demo's shared frame defaults also dress the tour. If no entrance was
    // chosen, feature the first work without overriding an explicit bare frame.
    if (invitation && isDemo && !featuredList.length && works.length) {
      featuredList.push({ w: works[0], frame: studio.frames?.[works[0].id] || 'u_15' });
    }
    const entrance = featuredList[0]?.w ?? null;   // the demo branch still reads this
    const featuredIds = new Set(featuredList.map((f) => f.w.id));
    const gridWorks = works.map((w, i) => ({ w, i })).filter(({ w }) => !featuredIds.has(w.id));
    // Signed out, a room shows the work but not the price: title, medium, and how
    // the piece is received (likes, notes). Membership is the way to the rest.
    const soldAll = works.filter((w) => w.status === 'sold');
    // Two ledgers, because a person on this site is both things. SOLD is what
    // they sold and what buyers said about them; COLLECTED is what they bought
    // and what sellers said about them. The collected list arrives only when
    // pub_sections.purchases is on, so its absence means "kept private", never
    // "bought nothing", and nothing below may render it as the latter.
    const asSeller = reviews.asSeller ?? { count: 0, average: 0, reviews: [] };
    const asBuyer = reviews.asBuyer ?? { count: 0, average: 0, reviews: [] };
    const collected = sections.collected ?? null;
    const revByWork = Object.fromEntries((asSeller.reviews || []).map((r) => [r.artworkId, r]));
    const revByOrder = Object.fromEntries((asBuyer.reviews || []).map((r) => [r.orderId, r]));
    const starRow = (n) => '\u2605\u2605\u2605\u2605\u2605'.slice(0, n)
      + '\u2606\u2606\u2606\u2606\u2606'.slice(0, 5 - n);
    const soldDate = (ms) => new Date(ms)
      .toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    // A section's own average, shown beside its heading. Absent rather than "0.0"
    // when nobody has rated yet: a zero here would read as a bad score, and the
    // truth is that there is no score.
    const avgTag = (side) => (side.count
      ? ` <i class="av-sect-avg"><span class="stars" aria-hidden="true">${starRow(Math.round(side.average))}</span> ${side.average.toFixed(1)} · ${side.count} rated</i>`
      : '');
    // One row shape for both ledgers. Sold and collected differ only in what the
    // picture is, what the date means, and who owed the note, so they differ in
    // arguments rather than in markup.
    const saleRow = ({ cover, title, when, review, empty }) => `<div class="av-sale-row">
          ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<div class="lc-blank"></div>'}
          <div class="av-sale-body">
            <strong>${esc(title || 'untitled')}</strong>
            <span class="av-sale-when">${esc(when)}</span>
            ${review ? `<span class="av-sale-stars" title="${review.stars} of 5">${starRow(review.stars)}</span>
            <span class="av-sale-by">${esc(review.by)}</span>
            ${review.body ? `<p class="av-sale-note">${esc(review.body)}</p>` : ''}`
      : `<span class="av-sale-none">${esc(empty)}</span>`}
          </div>
        </div>`;
    const workMeta = (w) => (account
      ? artPrice({ priceCents: w.priceCents })
      : [w.medium,
        w.likeCount ? `\u2661 ${w.likeCount}` : '',
        w.commentCount ? `${w.commentCount} note${w.commentCount === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(' \u00b7 '));
    const av = $('artist-view');
    const gentleDemo = isDemo && dressed && studio.reveal !== false;
    const deferDemoImages = isDemo && typeof IntersectionObserver === 'function';
    demoImagesObserver?.disconnect();
    demoImagesObserver = deferDemoImages ? new IntersectionObserver((entries, observer) => {
      for (const { target: img, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(img);
        if (!av.contains(img)) continue;
        const src = img.dataset.tourSrc;
        if (src) {
          img.src = src; delete img.dataset.tourSrc;
          if (gentleDemo) warmDemoFrame(img, img.closest('.gallery-item')?.dataset.frame);
        }
      }
    }, { rootMargin: '600px 0px' }) : null;
    av.classList.toggle('owner-view', studioLayout);
    av.dataset.layout = studioLayout ? 'studio' : 'visitor';
    av.dataset.wall = wall;
    // The gold cord is part of the drape, but it is the artist's ornament rather
    // than part of the wall itself. Rooms saved before this switch existed keep
    // it, while an explicit false removes it in both preview and public views.
    av.dataset.goldCord = studio.goldCord === false ? 'off' : 'on';
    // The wall goes with it, so a wordmark colour that has become illegible
    // (the wall was changed later, or the pair predates the rule) falls back to
    // auto here rather than rendering a name nobody can read.
    applyLogoColor(studio.logoColor, { wall, hasBanner: !!studio.banner });
    // The header is not inside the room, so it cannot read --wall-ink. It reads
    // body[data-chrome] instead, which tintChrome resolves to light or dark.
    tintChrome(wall, null, studio.chrome, activeCrop(studio));   // the wall's answer, until the banner has one
    // The page below the room (the footer's band) has to be the same colour as
    // the wall, and the wall's eight tones are defined once, on #artist-view.
    // Read the resolved value rather than restating them: --wall is the tone
    // itself, unaffected by the arrival animation painting --bg over it.
    document.body.style.setProperty('--room-bg',
      getComputedStyle(av).getPropertyValue('--wall').trim() || '');
    av.classList.remove('room-arrive');
    const playerSrc = musicPlayersOff() ? '' : spotifyEmbed(studio.listeningUrl);
    // The liked pieces, resolved ONCE. data-l on the figure and the entry the
    // click opens are indices into this array, so the two must be the same array:
    // derived twice, a changed slice or an added filter in one of them silently
    // opens the wrong painting, with no error to notice.
    const likedShown = (sections.likedIds ?? [])
      .map((lid) => state.catalog.find((e) => String(e.meta.id) === lid))
      .filter(Boolean).slice(0, 12);

    // ---- the two grids -------------------------------------------------------
    // Every piece can wear a frame, not only the three at the entrance: studio
    // .frames maps a work id to a frame id, and an id we do not know hangs the
    // piece bare rather than erroring.
    const frameFor = (id) => (studio.frames ?? {})[id] || '';
    const figHtml = ({ w, i }) => `
            <figure class="gallery-item" data-i="${i}"${frameFor(w.id) ? ` data-frame="${esc(frameFor(w.id))}"` : ''}>
              ${artImgTag(w.media[0] ?? '', w.title, w, isDemo ? null : i, deferDemoImages)}
              ${w.status === 'sold'
      ? `<span class="sold-veil"><b>sold</b>${w.soldAt ? `<i>${soldDate(w.soldAt)}</i>` : ''}</span>`
      : '<span class="orig-badge">original</span>'}
              <figcaption><strong>${esc(w.title)}</strong>
                <span>${esc(workMeta(w))}</span></figcaption>
            </figure>`;
    const sellingW = gridWorks.filter(({ w }) => w.status !== 'sold');
    const soldGrid = gridWorks.filter(({ w }) => w.status === 'sold');
    // A page is sized to the hang, not to one number: gallery runs four columns,
    // salon five and tighter, and eyeline is one work per wall meant to be walked
    // slowly. Twelve is the house figure (the Studio's tabs page at twelve); the
    // others are the same idea at their own density.
    const perPage = { gallery: 12, salon: 15, eyeline: 6 }[hang] ?? 12;
    const gridBlock = (items, id, extraClass) => {
      const pages = Math.ceil(items.length / perPage);
      return `<div class="av-works ${extraClass} hang-${hang}" id="${id}" data-page="0">
          ${items.slice(0, perPage).map(figHtml).join('')}</div>
        ${pages > 1 ? `<div class="av-pager" data-for="${id}">
          <button type="button" class="ghost-btn av-prev" disabled>&larr;</button>
          <span class="av-pageno">1 of ${pages}</span>
          <button type="button" class="ghost-btn av-next">&rarr;</button></div>` : ''}`;
    };

    av.innerHTML = `
      ${dressed && studio.banner ? `<div class="av-banner-frame"><img class="av-banner" src="${esc(bannerSource(studio.banner))}" alt="" loading="lazy"
        style="opacity:${(Math.min(100, Math.max(5, Number(studio.bannerAlpha) || 50)) / 100).toFixed(2)}"></div>` : ''}`
      + `
      <div id="profile-head"${studioLayout ? ' class="av-owner-head"' : ''}>
        ${card.avatar ? `<img id="pf-avatar" src="${esc(card.avatar)}" alt="">` : '<div class="ac-blank pf-avatar-blank"></div>'}
        <div id="pf-id">
          <div${studioLayout ? ' class="av-owner-top"' : ''}>
            <div${studioLayout ? ' class="av-owner-identity"' : ''}>
              <div class="av-name-row">
                <h2>${esc(card.name)}</h2>
                ${profileMeta ? `<p id="pf-line">${profileMeta}</p>` : ''}
              </div>
              ${card.fullName ? `<p class="ac-full">${esc(card.fullName)}</p>` : ''}
              ${soldAll.length || collected?.length ? `<p class="av-stars"><button type="button" id="av-sales-link"
                title="the pieces that found homes, and the ones they took in">${asSeller.count
      ? `<span class="stars" aria-hidden="true">${starRow(Math.round(asSeller.average))}</span> ${asSeller.average.toFixed(1)} · `
      : ''}${[
      soldAll.length ? `${soldAll.length} sale${soldAll.length === 1 ? '' : 's'}` : '',
      collected?.length ? `${collected.length} collected` : '',
    ].filter(Boolean).join(' · ')}</button></p>` : ''}
              <p id="pf-tags" data-vis="tags">${chips.map((t) => `<i>${esc(t)}</i>`).join('')}</p>
              ${card.bio ? `<p id="pf-bio" data-vis="bio">${esc(card.bio)}</p>` : ''}
              ${studio.listening || playerSrc ? `<p class="av-listening">\u266a ${studio.listeningUrl
      ? `<a href="${esc(studio.listeningUrl)}" target="_blank" rel="noopener noreferrer nofollow">${esc(studio.listening || 'in the studio')}</a>`
      : `<em>${esc(studio.listening || 'in the studio')}</em>`}${playerSrc
      ? ' <button type="button" id="av-play" title="play it here">\u25b8 play</button>' : ''}</p>
              <div id="av-player-slot"></div>` : ''}
              ${profileDetails.intro}
              ${isDemo ? '<p class="av-demo">a demonstration room · museum classics, not for sale · dress it yourself from the studio</p>' : ''}
            </div>
            ${ownerView ? `<div class="av-owner-tools">
              <button type="button" class="btn small storefront-customize" id="av-customize">\u2726 customize storefront</button>
              <button type="button" class="btn small" id="av-manage">manage in studio</button>
            </div>` : ''}
          </div>
          <div class="av-controls${own && !visitorView ? ' is-owner' : ''}${profileDetails.disclosure ? ' has-details' : ''}">
            <div class="av-actions-row">
              <div class="av-primary-actions">
                ${isDemo || ownerView ? '' : '<button type="button" class="btn small" id="av-follow">follow</button>'}
              </div>
              <p class="av-counts"><b>${Number(card.followers ?? 0)}</b> followers · <b>${Number(card.following ?? 0)}</b> following</p>
              <span class="av-action-divider" aria-hidden="true"></span>
              <button type="button" class="share-btn" id="av-share" title="Copy a link to this page">
                ${SHARE_SVG}<span class="share-label">${own && !visitorView ? 'share your page' : 'share'}</span></button>
              ${studioLayout ? `<span class="av-action-divider av-owner-divider" aria-hidden="true"></span>
                <button type="button" class="ghost-btn" id="av-asvisitor">view as visitor</button>` : ''}
            </div>
            ${profileDetails.disclosure}
          </div>
        </div>
      </div>
      ${featuredList.map((f, k) => `
      <figure class="av-entrance" id="av-feat-${k}" data-k="${k}">
        <img src="${esc(f.w.media[0] ?? '')}" alt="${esc(f.w.title)}" decoding="async"${f.w.pxW && f.w.pxH ? ` width="${f.w.pxW}" height="${f.w.pxH}" style="height:auto"` : ''}${f.frame ? ` data-frame="${esc(f.frame)}"` : ''}>
        <figcaption><strong>${esc(f.w.title)}</strong>
          <span>${esc(workMeta(f.w))}</span>
          ${k === 0 && studio.note ? `<em class="av-walltext">${esc(studio.note)}</em>` : ''}
        </figcaption>
      </figure>`).join('')}
      ${sections.following?.length ? `<div class="pf-section"><h3>following</h3>
        <p class="pf-empty">${sections.following.map(esc).join(' · ')}</p></div>` : ''}
      ${sections.likedIds ? `<div class="pf-section"><h3>liked pieces</h3>
        <div class="pf-likes-grid">${likedShown
      .map((e, _i) => `<figure class="gallery-item av-liked" data-l="${_i}">${artImgTag(e.meta.image, e.meta.title, e.meta, _i)}</figure>`)
      .join('') || '<p class="pf-empty">nothing public yet</p>'}</div></div>` : ''}
      <div class="pf-section av-rest">
        ${sellingW.length ? `<div class="av-rule"></div>${gridBlock(sellingW, 'av-grid-selling', '')}` : ''}
        ${soldGrid.length ? `<h3 class="av-sect">sold</h3>${gridBlock(soldGrid, 'av-grid-sold', 'av-sold')}` : ''}
        ${!works.length ? '<p class="pf-empty">no live works yet</p>' : ''}
      </div>
      ${soldAll.length || collected?.length ? `<div class="pf-section av-sales" id="av-sales" hidden>
        ${soldAll.length ? `<h3 class="av-sect">sold${avgTag(asSeller)}</h3>
        ${soldAll.map((w) => saleRow({
      cover: w.media[0] ?? '',
      title: w.title,
      when: w.soldAt ? `sold ${soldDate(w.soldAt)}` : 'sold',
      review: revByWork[w.id],
      empty: 'no note from its collector yet',
    })).join('')}` : ''}
        ${collected?.length ? `<h3 class="av-sect">collected${avgTag(asBuyer)}</h3>
        ${collected.map((c) => saleRow({
      cover: c.cover ? `/api/media/${encodeURIComponent(c.cover)}` : '',
      title: c.title,
      when: `${c.seller ? `from ${c.seller} · ` : ''}${soldDate(c.at)}`,
      review: revByOrder[c.orderId],
      empty: 'no note from its seller yet',
    })).join('')}` : ''}
      </div>` : ''}
      ${isDemo || own ? '' : '<p class="av-report"><button type="button" id="av-report">report this seller</button></p>'}
      ${visitorView && (own || (isDemo && account?.demo))
      ? '<button type="button" id="av-exit-visitor">← exit visitor view</button>' : ''}`;
    // Your own page shows what a visitor would not, so a hidden section can be
    // brought back. visitorView deliberately does NOT do this: that view is the
    // answer to "what does someone else see", and restoring here would make it lie.
    if (own && !visitorView) wireStorefrontVisibility(av, card);
    collapseTagRow(av.querySelector('#pf-tags'));
    $('av-customize')?.addEventListener('click', () => openRoomEditor());
    $('av-manage')?.addEventListener('click', () => switchTab('studio'));
    $('av-asvisitor')?.addEventListener('click', () =>
      openArtistView(artistId, { asVisitor: true, arrive: false }));
    $('av-exit-visitor')?.addEventListener('click', () =>
      openArtistView(artistId, { asVisitor: false, arrive: false }));
    $('av-follow')?.addEventListener('click', async (e) => {
      if (!account) { openAuthPop(); return; }
      if (account.id === artistId) { showFlash('this is your own page'); return; }
      const r = await fetch('/api/follows', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ artistId }),
      });
      if (!r.ok) return;
      const { following } = await r.json();
      e.target.textContent = following ? 'following ✓' : 'follow';
      e.target.classList.toggle('solid', following);
    });
    $('av-share')?.addEventListener('click', () => copyRoomLink(artistId, $('av-share')));
    $('av-sales-link')?.addEventListener('click', () => {
      const box = $('av-sales');
      if (!box) return;
      box.hidden = !box.hidden;
      if (!box.hidden) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    av.querySelectorAll('.av-liked').forEach((fig) => fig.addEventListener('click', () => {
      const e = likedShown[Number(fig.dataset.l)];
      if (e) openArtPop(metItem(e));
    }));

    // Each tile is wired the same way whichever page it is on, so paging just
    // re-renders and calls this again. Frames arrive with their piece, matching
    // the entrance: the figure waits until the image has pixels AND the border is
    // painted, with the same 2s floor so a hung atlas cannot leave a hole.
    const openStorefrontWork = (work) => {
      const url = new URL(location.href);
      url.searchParams.set('art', work.id);
      history.replaceState({}, '', url);
      if (isDemo) openDemoWork(vgById[work.id]);
      else openArtPop(listingItem(work));
    };
    const wireGrid = (grid, items) => {
      grid.querySelectorAll('.gallery-item').forEach((fig) => {
        const at = Number(fig.dataset.i);
        fig.addEventListener('click', () => openStorefrontWork(works[at]));
        const frame = fig.dataset.frame;
        const img = fig.querySelector('img');
        if (img?.dataset.tourSrc) demoImagesObserver?.observe(img);
        if (gentleDemo && img) { revealDemoObject(fig, img, frame); return; }
        if (!frame || !img) return;
        fig.classList.add('av-wait');
        let framed = false;
        let drawn = img.complete && img.naturalWidth > 0;
        const show = () => { if (framed && drawn) fig.classList.remove('av-wait'); };
        ornateBorder(img, frame, { onReady: () => { framed = true; show(); } });
        if (!drawn) {
          const done = () => { drawn = true; show(); };
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
        }
        setTimeout(() => { framed = true; drawn = true; show(); }, 2000);
        show();
      });
      revealArtImgs(grid);
    };

    for (const [id, items] of [['av-grid-selling', sellingW], ['av-grid-sold', soldGrid]]) {
      const grid = $(id);
      if (!grid) continue;
      wireGrid(grid, items);
      const pager = av.querySelector(`.av-pager[data-for="${id}"]`);
      if (!pager) continue;
      const pages = Math.ceil(items.length / perPage);
      const go = (n) => {
        const page = Math.min(pages - 1, Math.max(0, n));
        grid.dataset.page = String(page);
        grid.querySelectorAll('img[data-tour-src]').forEach(img => demoImagesObserver?.unobserve(img));
        grid.innerHTML = items.slice(page * perPage, (page + 1) * perPage).map(figHtml).join('');
        wireGrid(grid, items);
        pager.querySelector('.av-pageno').textContent = `${page + 1} of ${pages}`;
        pager.querySelector('.av-prev').disabled = page === 0;
        pager.querySelector('.av-next').disabled = page === pages - 1;
        // a new page starts at its own top, not wherever the last one ended
        grid.scrollIntoView({ block: 'start', behavior: 'smooth' });
      };
      pager.querySelector('.av-prev').addEventListener('click', () => go(Number(grid.dataset.page) - 1));
      pager.querySelector('.av-next').addEventListener('click', () => go(Number(grid.dataset.page) + 1));
    }

    featuredList.forEach((f, k) => {
      const fig = $(`av-feat-${k}`);
      fig?.addEventListener('click', () => openStorefrontWork(f.w));
      const img = fig?.querySelector('img');
      if (!fig || !img) return;
      if (gentleDemo) { revealDemoObject(fig, img, f.frame); return; }
      // The piece and its frame arrive as one thing: the figure stays invisible
      // until the image has pixels AND the frame (if any) is painted, then fades
      // in. Without this the bare image landed first and jumped outward when the
      // gold atlas finished a beat later. The 2s floor is the failure mode: a
      // broken image or a hung atlas build must never leave a hole in the room.
      fig.classList.add('av-wait');
      let framed = !f.frame;
      let drawn = img.complete && img.naturalWidth > 0;
      const show = () => { if (framed && drawn) fig.classList.remove('av-wait'); };
      if (f.frame) ornateBorder(img, f.frame, { onReady: () => { framed = true; show(); } });
      if (!drawn) {
        const done = () => { drawn = true; show(); };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }
      setTimeout(() => { framed = true; drawn = true; show(); }, 2000);
      show();
    });
    $('av-play')?.addEventListener('click', () => {
      const slot = $('av-player-slot');
      if (!slot || slot.firstChild) return;
      const f = document.createElement('iframe');
      f.className = 'av-player';
      f.src = playerSrc;
      f.title = 'in the studio';
      f.setAttribute('allow', 'encrypted-media');
      slot.appendChild(f);
      $('av-play').remove();
    });
    $('av-report')?.addEventListener('click', () => openReportPop(artistId, card.name));
    // A room has an address: ?tab=artist&artist=<id> survives refresh and can be
    // shared like a gallery hands out its own. switchTab writes the tab param;
    // the artist param is ours to keep alongside it.
    const share = new URL(location.href);
    share.searchParams.set('tab', 'artist');
    share.searchParams.set('artist', artistId);
    if (artworkId) share.searchParams.set('art', artworkId);
    else share.searchParams.delete('art');
    history.replaceState({}, '', share);
    // The wall bleeds in top to bottom as you arrive — the artist's default, and
    // theirs to turn off. Gesso needs no drama and reduced-motion asks for none.
    const bannerImg = av.querySelector('.av-banner');
    if (gentleDemo) {
      revealDemoObject(av.querySelector('#profile-head'));
      const avatar = av.querySelector('#pf-avatar');
      if (avatar) revealDemoObject(avatar, avatar);
      if (bannerImg) revealDemoObject(bannerImg.parentElement, bannerImg);
    }
    if (bannerImg) {
      // The crop is applied before the ink is resolved, and re-applied when the
      // viewport crosses into the narrow shape, because the ink has to come from
      // the framing the visitor is actually looking at rather than the other one.
      const dress = () => {
        if (!document.body.contains(bannerImg)) return;
        const crop = activeCrop(studio);
        applyCrop(bannerImg, crop);
        if (bannerImg.naturalWidth) tintChrome(wall, bannerImg, studio.chrome, crop);
      };
      dress();
      // openArtistView builds while its route is still hidden, so the frame has
      // no measurable aspect on that first call. switchTab below reveals it;
      // the next animation frame is the first honest geometry for cover/pan.
      requestAnimationFrame(dress);
      if (!bannerImg.complete || !bannerImg.naturalWidth) {
        bannerImg.addEventListener('load', dress, { once: true });
      }
      const mq = window.matchMedia(ROOM_NARROW);
      const onFlip = () => { if (document.body.contains(bannerImg)) dress(); };
      if (mq.addEventListener) mq.addEventListener('change', onFlip);
      else mq.addListener(onFlip);
    }

    if (!gentleDemo && arrive && studio.reveal !== false && wall !== 'gesso'
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      void av.offsetWidth;   // restart the animation on every arrival
      av.classList.add('room-arrive');
    }
    switchTab('artist');
    const requestedWork = artworkId && works.find((work) => String(work.id) === String(artworkId));
    if (requestedWork) openStorefrontWork(requestedWork);
  }

  // --- artist studio ------------------------------------------------------------------

  function feedbackList(l) {
    let flags = [];
    try { flags = JSON.parse(l.feedback_flags || '[]'); } catch { /* pre-v13 row */ }
    flags = flags.filter((k) => FEEDBACK_LABEL[k]);
    if (!flags.length && !l.moderation_note) return '';
    return `<div class="lc-feedback">
        <span class="lcf-head">still needed</span>
        ${flags.length ? `<ul>${flags.map((k) => `<li>${esc(FEEDBACK_LABEL[k])}</li>`).join('')}</ul>` : ''}
        ${l.moderation_note ? `<span class="lcf-note">${esc(l.moderation_note)}</span>` : ''}
      </div>`;
  }

  // What the piece has collected in public. The artist could previously only
  // find this by hunting their own work down in Explore, which is a strange way
  // to learn that someone left them a note.
  const ICON_HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.2s-7.3-4.5-7.3-9.6a4 4 0 0 1 7.3-2.3 4 4 0 0 1 7.3 2.3c0 5.1-7.3 9.6-7.3 9.6Z"/></svg>';
  const ICON_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4.8H4a1 1 0 0 0-1 1v9.4a1 1 0 0 0 1 1h3v3.4l3.9-3.4H20a1 1 0 0 0 1-1V5.8a1 1 0 0 0-1-1Z"/></svg>';

  function engagementLine(l) {
    const likes = Number(l.like_count ?? 0);
    const notes = Number(l.comment_count ?? 0);
    // Zero is worth showing here, unlike in the public grid: an artist checking
    // their own work wants to know it has no notes yet, not be left guessing
    // whether the number is missing or the count is nought.
    return `<span class="lc-engage">
      <i class="lc-stat${likes ? ' on' : ''}" title="${likes} like${likes === 1 ? '' : 's'}">${ICON_HEART}${likes}</i>
      <i class="lc-stat${notes ? ' on' : ''}" title="${notes} note${notes === 1 ? '' : 's'}">${ICON_NOTE}${notes}</i>
    </span>`;
  }

  // Counts first, names on demand. The panel is only fetched when opened, and an
  // empty list says so rather than opening blank.
  let followCache = null;
  async function loadFollowCounts() {
    const account = runtime.account;
    try {
      const r = await fetch('/api/follows');
      if (!r.ok) return;
      followCache = await r.json();
    } catch { return; }   // leave the dashes; a failed count must not read as zero
    for (const b of document.querySelectorAll('.sf-count')) {
      const n = b.dataset.list === 'followers'
        ? followCache.followersCount : followCache.followingCount;
      b.querySelector('b').textContent = Number(n ?? 0).toLocaleString('en-US');
      b.addEventListener('click', () => openFollowList(b.dataset.list));
    }
  }

  function openFollowList(which) {
    if (!followCache) return;
    const people = which === 'followers' ? followCache.followers : followCache.following;
    const title = which === 'followers' ? 'Followers' : 'Following';
    const body = $('follow-list');
    body.innerHTML = people.length
      ? people.map((a) => `<button type="button" class="fl-row" data-id="${esc(a.id)}">
          ${a.avatar ? `<img src="${esc(a.avatar)}" alt="">` : `<span class="fl-blank">${esc((a.name || '?').charAt(0).toUpperCase())}</span>`}
          <span class="fl-name">${esc(a.name || 'Someone')}</span>
        </button>`).join('')
      : `<p class="fl-empty">${which === 'followers'
        ? 'No followers yet. They appear here as people follow you.'
        : 'You are not following anyone yet. Follow an artist from their page.'}</p>`;
    body.querySelectorAll('.fl-row').forEach((r) => r.addEventListener('click', () => {
      closeFollowPop();
      openArtistView(r.dataset.id);
    }));
    $('follow-title').textContent = title;
    $('follow-pop').hidden = false;
  }

  function closeFollowPop() { $('follow-pop').hidden = true; }

  // A spotify link becomes a compact embedded player on the storefront. Only
  // spotify's own embed, only over https, and only when the visitor has not
  // switched players off — never autoplay, which the browser would block anyway.
  function spotifyEmbed(url) {
    const m = String(url ?? '').match(/^https:\/\/open\.spotify\.com\/(track|playlist|album|episode)\/([A-Za-z0-9]+)/);
    return m ? `https://open.spotify.com/embed/${m[1]}/${m[2]}` : '';
  }
  function musicPlayersOff() {
    try { return localStorage.getItem('aj_nomusic') === '1'; } catch { return false; }
  }

  // --- report a seller ---------------------------------------------------------
  // Signed-out visitors can report on purpose: the likeliest reporter of a stolen
  // portfolio is the artist it was stolen from, who has no account here. The
  // server records a moderation case and mails the house address.
  function closeReportPop() {
    $('report-pop').hidden = true;
    document.body.classList.remove('modal-open');
  }

  function openReportPop(artistId, name) {
    const REASONS = [
      ['not_their_work', 'selling work that is not theirs'],
      ['scam', 'scam or a fraudulent listing'],
      ['off_platform', 'pushing sales outside the site'],
      ['other', 'something else'],
    ];
    $('report-body').innerHTML = `
      <p class="auth-title">Report ${esc(name)}</p>
      <p class="auth-note">This goes straight to ajiwai's moderators. The seller is never told
        who reported them.</p>
      ${REASONS.map(([k, label]) => `
        <label class="rp-reason"><input type="radio" name="rp-reason" value="${k}"> ${label}</label>`).join('')}
      <textarea id="rp-note" rows="3" maxlength="600"
        placeholder="anything that helps us look into it (optional)"></textarea>
      <p class="us-error" id="rp-error" role="alert"></p>
      <div class="rw-foot"><span></span>
        <button type="button" class="btn small solid" id="rp-send">send report</button></div>`;
    $('rp-send').addEventListener('click', async () => {
      const reason = $('report-body').querySelector('input[name="rp-reason"]:checked')?.value;
      if (!reason) { $('rp-error').textContent = 'pick a reason first'; return; }
      $('rp-send').disabled = true;
      const r = await fetch('/api/report', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ artistId, reason, note: $('rp-note').value.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { $('rp-error').textContent = d.error || 'could not send'; $('rp-send').disabled = false; return; }
      $('report-body').innerHTML = `
        <p class="auth-title">Thank you</p>
        <p class="auth-note">Your report is with the moderators. If it needs action, it will get it.</p>`;
      setTimeout(closeReportPop, 1800);
    });
    $('report-close').onclick = closeReportPop;
    $('report-pop').hidden = false;
    document.body.classList.add('modal-open');
  }

  // --- your room ---------------------------------------------------------------
  // The storefront customization a gallery would recognise. Curators control a
  // small vocabulary — the wall, the hang, what greets you at the entrance, the
  // atmosphere — and that is exactly what an artist gets here. Never raw markup
  // and never a free colour picker: the room stays ajiwai's architecture with
  // the artist's choices inside it.
  // The demo room's dressing. Canon lives in site_config (admin-written via
  // /api/demo-studio); a visitor's redecoration lives in sessionStorage and dies
  // with the tab, which is the whole reset mechanism. `featured` names an id from
  // data/vangogh.json — if the rebuild script ever renames those ids the entrance
  // falls back to none rather than breaking, but canon should still be re-set
  // after a rebuild. Canon must never embed asset paths the rebuild owns.
  const DEMO_STUDIO_DEFAULT = {
    wall: 'prussian', hang: 'eyeline', featured: 'vg-starry-night',
    note: 'I am seeking, I am striving, I am in it with all my heart.',
    listening: '', listeningUrl: '', banner: DEMO_VANGOGH_BANNER,
    bannerAlpha: 50, bannerCrop: { d: { x: 0, y: 0, z: 1 }, m: null },
    reveal: true, goldCord: true,
    chrome: 'auto', logoColor: 'auto', frames: {},
  };
  const DEMO_STUDIO_SESSION_VERSION = 1;
  let demoCanon = null;
  async function demoStudio() {
    if (!demoCanon) {
      let fetched = {};
      try { fetched = (await (await fetch('/api/demo-studio')).json()).studio ?? {}; } catch { /* default */ }
      // Older canon rows predate the bundled header. Preserve every saved room
      // choice, but seed the Van Gogh landscape whenever no banner was stored.
      demoCanon = {
        ...DEMO_STUDIO_DEFAULT,
        ...fetched,
        banner: fetched.banner || DEMO_STUDIO_DEFAULT.banner,
      };
    }
    let session = null;
    try { session = JSON.parse(sessionStorage.getItem('ajw_demo_studio') || 'null'); } catch { /* none */ }
    // Tabs saved before the bundled header existed contain `banner: ''` and
    // would otherwise suppress the new default forever. Migrate those once;
    // sessions saved by this build carry a version so an intentional removal
    // remains removed on reload.
    if (session && session._demoStudioVersion !== DEMO_STUDIO_SESSION_VERSION) {
      session = {
        ...session,
        banner: session.banner || DEMO_STUDIO_DEFAULT.banner,
        _demoStudioVersion: DEMO_STUDIO_SESSION_VERSION,
      };
    }
    return demoFrameDefaults({ ...demoCanon, ...(session ?? {}) });
  }

  // The way back from a preview. Fixed, above the room, and it is the only thing
  // on screen that belongs to the editor while previewing, so it says so.
  function showRoomPreviewBar() {
    let bar = document.getElementById('rw-preview-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'rw-preview-bar';
      bar.innerHTML = `<span>previewing your room</span>
        <button type="button" class="btn small solid" id="rw-preview-back">\u2190 back to customize</button>`;
      document.body.appendChild(bar);
      bar.querySelector('#rw-preview-back').addEventListener('click', returnToRoomEditor);
    }
    bar.hidden = false;
  }

  // TWO functions, because leaving a preview has two meanings and one of them
  // must not reopen anything. Going BACK means "I have looked, return me to the
  // editor"; navigating away means "I am done, the preview is over". Merging
  // them, which is how this shipped, made switchTab unable to dismiss the bar
  // without popping the room editor open over Explore. (ajiwai-ea's catch.)
  function dismissRoomPreview() {
    const bar = document.getElementById('rw-preview-bar');
    if (bar) bar.hidden = true;
  }

  function returnToRoomEditor() {
    dismissRoomPreview();
    // the editor was only hidden, never torn down, so every unsaved choice is
    // still sitting in it
    if (document.getElementById('room-pop')) {
      showRoomEditor();
    }
  }

  let roomModalCleanup = null;
  let roomReturnFocus = null;
  let requestRoomClose = () => closeRoomEditor();
  function suspendRoomEditor() {
    roomModalCleanup?.();
    roomModalCleanup = null;
    $('room-pop').hidden = true;
    document.body.classList.remove('modal-open');
  }
  function showRoomEditor() {
    roomModalCleanup?.();
    const pop = $('room-pop');
    pop.hidden = false;
    document.body.classList.add('modal-open');
    const background = [...document.body.children].filter((el) => el !== pop && !el.contains(pop)
      && !['SCRIPT', 'STYLE'].includes(el.tagName)).map((el) => [el, el.inert]);
    background.forEach(([el]) => { el.inert = true; });
    const keydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); requestRoomClose(); }
      if (e.key !== 'Tab') return;
      const items = [...pop.querySelectorAll('button, input, summary, [tabindex="0"]')]
        .filter((el) => !el.disabled && el.getClientRects().length);
      const at = items.indexOf(document.activeElement);
      if (!items.length) return;
      if (e.shiftKey && at <= 0) { e.preventDefault(); items.at(-1).focus(); }
      else if (!e.shiftKey && (at < 0 || at === items.length - 1)) { e.preventDefault(); items[0].focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    roomModalCleanup = () => {
      background.forEach(([el, inert]) => { el.inert = inert; });
      document.removeEventListener('keydown', keydown, true);
    };
    $('rw-title')?.focus();
  }
  function closeRoomEditor() {
    dismissRoomPreview();
    suspendRoomEditor();
    if (roomReturnFocus?.isConnected) roomReturnFocus.focus();
  }

  async function openRoomEditor(opts = {}) {
    roomReturnFocus = document.activeElement;
    const account = runtime.account;
    // Two ways into Vincent's room: a demo visitor playing (their changes live in
    // the tab and reset), or an admin dressing it from their own studio, whose
    // "set as the default" writes the canon everyone resets to. Signing in ends
    // demo mode by design, so those are different people by construction.
    const isDemo = opts?.demo === true || !!account?.demo;
    const realAdmin = !!account?.isAdmin;
    // Dress the room before the editor opens over it. Your own storefront renders
    // plain (see `dressed` in openArtistView), which is right for walking past
    // your own page and wrong for this: the crop editor's live preview reads
    // .av-banner, and without it a drag moves the small preview while the room
    // behind it sits still. That failure is silent, through a null check that
    // reads as defensive, which is why it is closed here rather than there.
    const dress = account?.studio ?? {};
    if (!isDemo && account && !$('artist-view').hidden
      && new URL(location.href).searchParams.get('artist') === account.id
      && (dress.banner || (dress.wall && dress.wall !== 'gesso'))
      && !document.querySelector('.av-banner')) {
      await openArtistView(account.id, { dressed: true, arrive: false });
    }
    let baseStudio;
    if (isDemo) baseStudio = await demoStudio();
    else if (!requireReal()) return;
    const sel = {
      wall: 'gesso', hang: 'gallery', featured: '', note: '', listening: '', listeningUrl: '',
      banner: '', bannerAlpha: 50, reveal: true, goldCord: true,
      chrome: 'auto', logoColor: 'auto', frames: {},
      ...(isDemo ? baseStudio : (account.studio ?? {})),
    };
    sel.bannerAlpha = Math.min(100, Math.max(5, Number(sel.bannerAlpha) || 50));
    // Where the banner is looking. `d` is the wide framing and `m` an optional
    // second one for narrow screens; null means a phone inherits the wide one,
    // which is what every banner saved before this feature existed does.
    {
      const raw = (sel.bannerCrop && typeof sel.bannerCrop === 'object') ? sel.bannerCrop : {};
      sel.bannerCrop = {
        // Normalise but do not frame-clamp before the photograph has loaded:
        // an off-centre 100% crop can be valid because cover itself overflows.
        d: normaliseCrop(raw.d),
        m: raw.m ? normaliseCrop(raw.m) : null,
      };
    }
    let cropTab = 'd';
    // up to three, ordered; the legacy single `featured` seeds slot one
    sel.frames = (sel.frames && typeof sel.frames === 'object') ? { ...sel.frames } : {};
    sel.featuredList = (Array.isArray(sel.featuredList) && sel.featuredList.length
      ? sel.featuredList : (sel.featured ? [{ id: sel.featured, frame: '' }] : []))
      .slice(0, 3).map((f) => ({ id: f.id, frame: f.frame || '' }));
    let works = [];
    if (isDemo) {
      const vg = await loadVanGogh();
      works = vg.works.filter((w) => !w.sold)
        .map((w) => ({ id: w.id, title: w.title, status: 'live', media: [w.image] }));
    } else {
      try {
        works = ((await (await fetch('/api/listings')).json()).listings ?? [])
          .filter((l) => l.status === 'live');
      } catch { /* offline: everything but the entrance strip still works */ }
    }

    $('room-body').innerHTML = `
      <header class="rw-heading">
        <p class="rw-eyebrow">${isDemo ? 'Vincent’s gallery, your imagination' : 'Make yourself at home'}</p>
        <h2 id="rw-title" tabindex="-1">${isDemo ? 'Dress the demo' : 'Your room'}</h2>
        <p id="rw-intro">A little gallery, entirely yours. Try a colour, find a frame, set the mood.</p>
      </header>
      <div class="rw-workbench">
        <aside class="rw-preview-panel" aria-label="Wall and frame preview">
          <div id="rw-room-scene"></div>
          <p class="rw-preview-caption">Your wall &amp; frames, in miniature</p>
          <p class="rw-preview-note">${isDemo ? 'Play with Vincent’s room. Your saved version stays in this tab only.' : 'Only your visitor-facing gallery changes. Your artwork stays exactly as you listed it.'}</p>
        </aside>
        <div class="rw-tools">
      <details class="rw-section" open><summary><span>The wall<small>Find your colour</small></span><span class="rw-section-mark" aria-hidden="true">+</span></summary>
      <div class="rw-field rw-wall-field">
        <div class="rw-wall-swatches" role="group" aria-label="Wall colour">${ROOM_WALLS.map(([k, label]) => `
          <button type="button" class="rw-swatch${sel.wall === k ? ' on' : ''}" data-wall="${k}"
            title="${label}" aria-pressed="${sel.wall === k}"><span class="rw-paint-chip" aria-hidden="true"></span><span>${label}</span></button>`).join('')}</div>
        <em class="rw-walllabel" id="rw-walllabel"></em>
        <label class="mini-toggle rw-wall-toggle rw-reveal"><input type="checkbox" id="rw-reveal"${sel.reveal !== false ? ' checked' : ''}>
          reveal the wall as visitors arrive</label>
        <label class="mini-toggle rw-wall-toggle"><input type="checkbox" id="rw-gold-cord"${sel.goldCord !== false ? ' checked' : ''}>
          show the gold cord on dressed walls</label>
        </div></details>
      <details class="rw-section rw-finishing"><summary><span>The finishing touches<small>A banner, a wordmark, a soundtrack</small></span><span class="rw-section-mark" aria-hidden="true">+</span></summary>
        <div class="rw-appearance">
          <div class="rw-appearance-group">
            <span class="rw-appearance-label">Header text</span>
            <em class="rw-appearance-note">Auto finds a readable colour. None leaves your banner unshaded and follows your logo.</em>
            <div class="rw-chrome" id="rw-chrome" role="group" aria-label="Header text colour">
              ${ROOM_CHROMES.map(([k, label, hint]) => `
                <button type="button" class="rw-chip${(sel.chrome || 'auto') === k ? ' on' : ''}"
                  data-chrome="${k}" title="${hint}" aria-pressed="${(sel.chrome || 'auto') === k}">${label}</button>`).join('')}
            </div>
          </div>
          <div class="rw-appearance-group">
            <span class="rw-appearance-label">Ajiwai logo</span>
            <em class="rw-appearance-note">Choose the wordmark colour. Auto follows the header text above.</em>
            <div class="rw-logo-options" id="rw-logo-options" role="group" aria-label="Ajiwai logo colour">
              ${ROOM_LOGOS.map(([k, label, hint]) => {
    // A colour that would vanish into the wall is offered as unavailable
    // rather than quietly left to produce an invisible header.
    const clash = unusableLogoColors(sel.wall, { hasBanner: !!sel.banner }).includes(k);
    return `
                <button type="button" class="rw-logo-choice${(sel.logoColor || 'auto') === k ? ' on' : ''}${clash ? ' clash' : ''}"
                  data-logo-color="${k}"${clash ? ' disabled aria-disabled="true"' : ''}
                  title="${clash ? 'too close to your wall colour to read' : hint}"
                  aria-pressed="${(sel.logoColor || 'auto') === k}">
                  <span class="rw-logo-dot" aria-hidden="true"></span><span>${label}</span></button>`;
  }).join('')}
            </div>
            <em class="rw-appearance-note rw-logo-clash" id="rw-logo-clash" hidden></em>
          </div>
        </div>
      <div class="rw-field rw-banner-field"><span>Storefront banner <i class="opt">optional</i></span>
        <p class="rw-field-note">A wide studio photograph behind the Ajiwai header at the top of your storefront. After uploading, you can soften it and choose the framing for wide screens and phones.</p>
        <div class="rw-banner${sel.banner ? ' has-img' : ''}" id="rw-banner-box">
          ${sel.banner ? `<img id="rw-banner-img" src="${esc(bannerSource(sel.banner))}" alt="">` : ''}
          <button type="button" class="rw-drop" id="rw-banner-add">
            <span class="rw-drop-ico" aria-hidden="true">\u2b06</span>
            <span class="rw-drop-main">${sel.banner ? 'replace this banner' : 'upload a banner photograph'}</span>
            <span class="rw-drop-sub">or drop one here \u00b7 JPG, PNG or WebP</span>
          </button>
          <button type="button" class="ghost-btn" id="rw-banner-clear"${sel.banner ? '' : ' hidden'}>remove banner</button>
          <input type="file" id="rw-banner-file" accept="image/jpeg,image/png,image/webp" hidden>
          <em class="rw-banner-note" id="rw-banner-note" role="status" aria-live="polite"></em>
        </div>
        <label class="rw-alpha" id="rw-alpha-row"${sel.banner ? '' : ' hidden'}>
          <span>banner presence</span>
          <input type="range" id="rw-banner-alpha" min="5" max="100" step="5" value="${sel.bannerAlpha}">
          <em id="rw-alpha-val">${sel.bannerAlpha}%</em>
        </label>
        <div id="rw-crop-row"${sel.banner ? '' : ' hidden'}>
          <div class="rw-crop-tabs">
            <button type="button" class="rw-chip" id="rw-crop-wide" data-tab="d">wide screen</button>
            <button type="button" class="rw-chip" id="rw-crop-phone" data-tab="m">phone</button>
            <button type="button" class="ghost-btn" id="rw-crop-reset">recentre</button>
          </div>
          <div class="rw-crop" id="rw-crop" tabindex="0" role="group"
            aria-label="Banner crop preview. Drag or use the arrow keys to reposition the photograph.">
            ${sel.banner ? `<img id="rw-crop-img" src="${esc(bannerSource(sel.banner))}" alt="">` : ''}
          </div>
          <label class="rw-zoom">
            <span>zoom</span>
            <input type="range" id="rw-crop-zoom" min="100" max="300" step="1" value="100">
            <em id="rw-zoom-val">100%</em>
          </label>
          <em class="rw-crop-hint" id="rw-crop-hint"></em>
        </div></div>
      </details>
      <details class="rw-section rw-artwork"><summary><span>The artwork<small>Choose the pieces, play with frames</small></span><span class="rw-section-mark" aria-hidden="true">+</span></summary>
      <div class="rw-field"><span>The hang</span>
        <div class="rw-hangs">${ROOM_HANGS.map(([k, label, hint]) => `
            <button type="button" class="rw-hang${sel.hang === k ? ' on' : ''}" data-hang="${k}" aria-pressed="${sel.hang === k}">
            <svg viewBox="0 0 44 30" aria-hidden="true">${ROOM_HANG_ART[k]}</svg>
            <b>${label}</b><span>${hint}</span></button>`).join('')}</div></div>
      <div class="rw-field"><span>Featured pieces <i class="opt">up to three hang large, in the order you pick; the rest are the gallery</i></span>
        ${works.length ? `<div class="rw-entrance">${works.map((w) => `
          <button type="button" class="rw-work" data-id="${esc(w.id)}" title="${esc(w.title || 'untitled')}" aria-label="Feature ${esc(w.title || 'untitled')}">
            <img src="${esc(w.media?.[0] ?? '')}" alt=""></button>`).join('')}</div>
        <div id="rw-featrows"></div>`
      : '<p class="pf-empty">your live works will appear here to choose from</p>'}
        ${works.length ? `<div class="rw-field rw-galframes"><span>Frames in the gallery
          <i class="opt">the pieces that are not featured; one choice for the wall, or set them piece by piece</i></span>
          <div id="rw-galstrip"></div>
          <button type="button" class="ghost-btn rw-per-toggle" id="rw-per-toggle">set them piece by piece</button>
          <div id="rw-perrows" hidden></div></div>` : ''}
        <label for="rw-note" class="rw-input-label">A note on the wall <i class="opt">optional</i></label>
        <input id="rw-note" maxlength="200" value="${esc(sel.note)}"
          placeholder="A line in your own voice"></div>
      </details>
      <div class="rw-field rw-soundtrack"><label for="rw-listening" class="rw-input-label">In the studio &#9834; <i class="opt">optional</i></label>
        <div class="rw-listenwrap">
          <input id="rw-listening" maxlength="120" value="${esc(sel.listening)}"
            placeholder="what plays while you work" autocomplete="off">
          <div class="rw-menu" id="rw-spotmenu" hidden></div>
        </div>
        <label for="rw-listening-url" class="rw-input-label">Music link <i class="opt">optional</i></label>
        <input id="rw-listening-url" maxlength="300" value="${esc(sel.listeningUrl)}"
          placeholder="a link to it (optional)">
        <em class="rw-banner-note">a spotify link becomes a small player on your page</em></div>
      </div></div>
      <div class="rw-foot">
        <div class="rw-save-feedback"><p class="us-error" id="rw-error" role="alert"></p><span class="rw-save-note">Try things on. Save when it feels like you.</span>
          <div id="rw-discard" hidden><p>Leave without saving your room?</p><button type="button" class="ghost-btn" id="rw-keep">keep playing</button><button type="button" class="ghost-btn" id="rw-discard-confirm">discard changes</button></div>
        </div>
        <button type="button" class="ghost-btn" id="rw-view">preview full storefront <span aria-hidden="true">↗</span></button>
        <span class="rw-foot-btns">
          ${isDemo && realAdmin ? '<button type="button" class="btn small" id="rw-canon">set as the default</button>' : ''}
          <button type="button" class="btn small solid" id="rw-save">save your room</button>
        </span>
      </div>`;

    // Same editor for the demo and real artists. Keep native disclosures and
    // the original controls mounted, so folding a section never loses edits.
    const tools = $('room-body').querySelector('.rw-tools');
    const finishing = tools.querySelector('.rw-finishing');
    tools.insertBefore(tools.querySelector('.rw-artwork'), finishing);
    finishing.appendChild(tools.querySelector('.rw-soundtrack'));
    const paintRoomPreview = () => {
      const id = sel.featuredList[0]?.id;
      const work = works.find((w) => w.id === id) || works[0];
      const scene = $('rw-room-scene');
      if (work) {
        renderFirstStorefrontPreview(scene, work, sel);
        // This is a wall/frame study, not a second price or listing editor.
        scene.querySelector('figcaption span')?.remove();
      } else {
        scene.className = 'storefront-scene rw-scene-empty';
        scene.dataset.wall = sel.wall;
        scene.dataset.goldCord = sel.goldCord === false ? 'off' : 'on';
        scene.innerHTML = '<p>Your next exhibition<br><em>starts here.</em></p><span>Add a live piece to see it on your wall.</span>';
      }
    };
    paintRoomPreview();

    const wallLabel = () => {
      $('rw-walllabel').textContent = ROOM_WALLS.find(([k]) => k === sel.wall)?.[1] ?? '';
    };
    wallLabel();
    $('room-body').querySelectorAll('.rw-chip[data-chrome]').forEach((b) => b.addEventListener('click', () => {
      sel.chrome = b.dataset.chrome;
      $('room-body').querySelectorAll('.rw-chip[data-chrome]').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-pressed', String(o === b));
      });
    }));
    $('room-body').querySelectorAll('.rw-logo-choice').forEach((b) => b.addEventListener('click', () => {
      sel.logoColor = b.dataset.logoColor;
      $('room-body').querySelectorAll('.rw-logo-choice').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-pressed', String(o === b));
      });
    }));
    // The wall is the wordmark's background, so changing it changes which
    // wordmark colours are still readable. Re-decided on every wall change,
    // because a choice made on a pale wall can be invisible on a dark one and
    // the artist should find that out here rather than on their storefront.
    const syncLogoChoices = () => {
      const clashing = unusableLogoColors(sel.wall, { hasBanner: !!sel.banner });
      let bumped = false;
      $('room-body').querySelectorAll('.rw-logo-choice').forEach((o) => {
        const clash = clashing.includes(o.dataset.logoColor);
        o.classList.toggle('clash', clash);
        o.disabled = clash;
        if (clash) o.setAttribute('aria-disabled', 'true'); else o.removeAttribute('aria-disabled');
        o.title = clash ? 'too close to your wall colour to read' : (o.dataset.hint || o.title);
        // the colour they had picked is one of the casualties: take it back to
        // auto rather than leaving a pressed button that no longer applies
        if (clash && (sel.logoColor || 'auto') === o.dataset.logoColor) {
          sel.logoColor = 'auto';
          bumped = true;
        }
      });
      if (bumped) {
        $('room-body').querySelectorAll('.rw-logo-choice').forEach((o) => {
          const on = o.dataset.logoColor === 'auto';
          o.classList.toggle('on', on);
          o.setAttribute('aria-pressed', String(on));
        });
      }
      const note = $('rw-logo-clash');
      if (note) {
        note.hidden = !clashing.length;
        // named the way the buttons name them: the keys say "brown" where the
        // swatch beside it says "deep brown"
        const label = (k) => (ROOM_LOGOS.find(([key]) => key === k) || [k, k])[1];
        const shown = clashing.map(label);
        const names = shown.length > 1
          ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
          : shown[0];
        note.textContent = clashing.length
          ? `${names} would disappear into this wall, so ${clashing.length === 1 ? 'it is' : 'they are'} unavailable`
            + (bumped ? '; your wordmark is back on auto' : '')
          : '';
      }
    };
    $('room-body').querySelectorAll('.rw-swatch').forEach((b) => b.addEventListener('click', () => {
      sel.wall = b.dataset.wall;
      $('room-body').querySelectorAll('.rw-swatch').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-pressed', String(o === b));
      });
      wallLabel();
      syncLogoChoices();
      paintRoomPreview();
    }));
    syncLogoChoices();
    $('rw-gold-cord')?.addEventListener('change', (e) => {
      sel.goldCord = e.currentTarget.checked;
      paintRoomPreview();
    });
    $('room-body').querySelectorAll('.rw-hang').forEach((b) => b.addEventListener('click', () => {
      sel.hang = b.dataset.hang;
      $('room-body').querySelectorAll('.rw-hang').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-pressed', String(o === b));
      });
    }));
    // ---- one frame strip, used by the entrance rows and the gallery ----------
    // The swatches ARE the frames, scaled down: you pick a picture of the result,
    // never a name. Painting a swatch is async (an atlas build or a canvas
    // rescale), so it is a function both callers share rather than two copies.
    const paintFrameSwatch = (sw) => {
      const id = sw.dataset.frame;
      const thumbImg = sw.querySelector('img');
      if (!id || !thumbImg) return;
      if (id.startsWith('wood-')) {
        // the atlas is a hollow 720px ring; shown raw at swatch size the
        // transparent middle swallows it. Scale the whole ring down.
        const a = woodAtlas(id);
        if (!a) return;
        const c = document.createElement('canvas');
        c.width = 84; c.height = 64;
        c.getContext('2d').drawImage(a.canvas, 0, 0, a.w, a.h, 0, 0, 84, 64);
        thumbImg.src = c.toDataURL('image/png');
      } else if (ORNATE_BY_ID[id]) {
        frameThumb(id, ORNATE_BY_ID[id].defaultTone, 84, 64)
          .then((url) => { if (url) thumbImg.src = url; });
      }
    };
    const frameSwatchesHtml = (current) => `<div class="rw-swatches">
        <button type="button" class="rw-sw rw-sw-none${current === '' || current === 'none' ? ' on' : ''}"
          data-frame="" title="no frame">none</button>
        ${ORNATE_FRAMES.map((fr) => `<button type="button" class="rw-sw${current === fr.id ? ' on' : ''}"
          data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
        ${WOOD_POOL.map((fr) => `<button type="button" class="rw-sw rw-sw-wood${current === fr.id ? ' on' : ''}"
          data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
      </div>`;
    const wireFrameStrip = (box, onPick) => {
      box.querySelectorAll('.rw-sw').forEach((sw) => {
        sw.setAttribute('aria-label', sw.title);
        sw.setAttribute('aria-pressed', String(sw.classList.contains('on')));
        paintFrameSwatch(sw);
        sw.addEventListener('click', () => {
          box.querySelectorAll('.rw-sw').forEach((o) => {
            o.classList.toggle('on', o === sw);
            o.setAttribute('aria-pressed', String(o === sw));
          });
          onPick(sw.dataset.frame);
          paintRoomPreview();
        });
      });
    };

    // ---- frames for the gallery ----------------------------------------------
    // The pieces that are not featured. One strip sets the whole wall, which is
    // the usual answer; the per-piece rows are there for the piece that wants
    // something else, and are built only when asked because each row paints
    // twenty swatches and most artists will never open it.
    const galleryWorks = () => works.filter((w) => !sel.featuredList.some((f) => f.id === w.id));
    const paintGalleryFrames = () => {
      const strip = $('rw-galstrip');
      if (!strip) return;
      const gw = galleryWorks();
      const frames = gw.map((w) => sel.frames[w.id] || '');
      // A mixed wall has no selected bulk swatch; it is not a frameless wall.
      const common = frames.every((f) => f === frames[0]) ? (frames[0] || '') : null;
      strip.innerHTML = frameSwatchesHtml(common);
      wireFrameStrip(strip, (id) => {
        for (const w of gw) {
          if (id || isDemo) sel.frames[w.id] = id || 'none';
          else delete sel.frames[w.id];
        }
        if (!$('rw-perrows').hidden) paintPerPiece();
      });
    };
    const paintPerPiece = () => {
      const rows = $('rw-perrows');
      if (!rows) return;
      rows.innerHTML = galleryWorks().map((w) => `
        <div class="rw-featrow" data-id="${esc(w.id)}">
          <div class="rw-fr-head"><span>${esc(w.title || 'untitled')}</span>
            <i class="rw-fr-name">${esc(frameName(sel.frames[w.id] || ''))}</i></div>
          <div class="rw-fr-body">
            <img class="rw-fr-prev" src="${esc(w.media?.[0] ?? '')}" alt="">
            ${frameSwatchesHtml(sel.frames[w.id] || '')}
          </div>
        </div>`).join('') || '<p class="pf-empty">every piece is at the entrance</p>';
      rows.querySelectorAll('.rw-featrow').forEach((row) => {
        const id = row.dataset.id;
        const prev = row.querySelector('.rw-fr-prev');
        const wear = () => ornateBorder(prev, sel.frames[id] || '', { minPx: 7, maxPx: 12 });
        wear();
        wireFrameStrip(row, (fid) => {
          if (fid || isDemo) sel.frames[id] = fid || 'none'; else delete sel.frames[id];
          row.querySelector('.rw-fr-name').textContent = frameName(fid);
          wear();
        });
      });
    };
    $('rw-per-toggle')?.addEventListener('click', () => {
      const rows = $('rw-perrows');
      const opening = rows.hidden;
      rows.hidden = !opening;
      $('rw-per-toggle').textContent = opening ? 'one frame for the wall' : 'set them piece by piece';
      if (opening) paintPerPiece();
    });

    const paintFeatured = () => {
      sel.featured = sel.featuredList[0]?.id ?? '';   // legacy mirror, always slot one
      $('room-body').querySelectorAll('.rw-work').forEach((o) => {
        const at = sel.featuredList.findIndex((f) => f.id === o.dataset.id);
        o.classList.toggle('on', at >= 0);
        o.setAttribute('aria-pressed', String(at >= 0));
        if (at >= 0) o.dataset.ord = at + 1; else delete o.dataset.ord;
      });
      const rows = $('rw-featrows');
      if (!rows) return;
      rows.innerHTML = sel.featuredList.map((f, k) => {
        const w = works.find((x) => x.id === f.id);
        return `<div class="rw-featrow" data-k="${k}">
          <div class="rw-fr-head"><b>${k + 1}</b><span>${esc(w?.title || 'untitled')}</span>
            <i class="rw-fr-name">${esc(frameName(f.frame))}</i>
            ${sel.featuredList.length > 1 ? `<button type="button" class="ghost-btn rw-fr-all"
              title="every featured piece gets this frame">apply to all</button>` : ''}</div>
          <div class="rw-fr-body">
            <img class="rw-fr-prev" src="${esc(w?.media?.[0] ?? '')}" alt="">
            ${frameSwatchesHtml(f.frame)}
          </div>
        </div>`;
      }).join('');
      // the swatches are the frames themselves, scaled down, and the piece's own
      // thumbnail wears whichever one is chosen — you see the result, not a name
      rows.querySelectorAll('.rw-featrow').forEach((row) => {
        const k = Number(row.dataset.k);
        const prev = row.querySelector('.rw-fr-prev');
        const wear = () => ornateBorder(prev, sel.featuredList[k].frame, { minPx: 7, maxPx: 12 });
        wear();
        wireFrameStrip(row, (id) => {
          sel.featuredList[k].frame = id || (isDemo ? 'none' : '');
          row.querySelector('.rw-fr-name').textContent = frameName(id);
          wear();
        });
        // one choice, every wall: copy this row's frame to all featured pieces
        row.querySelector('.rw-fr-all')?.addEventListener('click', () => {
          const f = sel.featuredList[k].frame;
          sel.featuredList.forEach((x) => { x.frame = f; });
          paintFeatured();
        });
      });
      // the gallery is whatever the entrance did not take, so it follows from here
      paintGalleryFrames();
      paintRoomPreview();
    };
    $('room-body').querySelectorAll('.rw-work').forEach((b) => b.addEventListener('click', () => {
      // tap to feature (order = the order you tap), tap again to unhang
      const at = sel.featuredList.findIndex((f) => f.id === b.dataset.id);
      if (at >= 0) sel.featuredList.splice(at, 1);
      else if (sel.featuredList.length < 3) sel.featuredList.push({
        id: b.dataset.id, frame: isDemo ? (sel.frames[b.dataset.id] || 'none') : '',
      });
      paintFeatured();
    }));
    // Frame atlases are a sizeable canvas job. Do not build every option just
    // to open the editor; the visible room needs only its current frame.
    let framesPainted = false;
    const artworkSection = tools.querySelector('.rw-artwork');
    artworkSection.addEventListener('toggle', () => {
      if (artworkSection.open && !framesPainted) {
        framesPainted = true;
        paintFeatured();
      }
    });
    // the studio photograph rides the same pipeline as artwork photos
    // The native button is available to pointer and keyboard users alike;
    // dropping a photo routes into the same file-input handler.
    $('rw-banner-add').addEventListener('click', () => $('rw-banner-file').click());
    {
      const box = $('rw-banner-box');
      const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
      box?.addEventListener('dragover', (e) => { stop(e); box.classList.add('rw-dragging'); });
      box?.addEventListener('dragleave', (e) => { stop(e); box.classList.remove('rw-dragging'); });
      box?.addEventListener('drop', (e) => {
        stop(e);
        box.classList.remove('rw-dragging');
        const file = e.dataTransfer?.files?.[0];
        if (!file || !/^image\//.test(file.type)) return;
        // hand it to the input, so there is one upload path and not two
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = $('rw-banner-file');
        input.files = dt.files;
        input.dispatchEvent(new Event('change'));
      });
    }

    $('rw-banner-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      $('rw-banner-note').textContent = 'uploading\u2026';
      try {
        const img = await loadImageFile(file);
        const disp = await variant(img, 1600, 0.85, null);
        // A demo visitor has no server account to own an R2 object. Keep the
        // resized image in this tab with the rest of the demo room instead;
        // real artists and admins continue through the authenticated media API.
        const localDemo = isDemo && !realAdmin;
        sel.banner = localDemo
          ? await blobDataUrl(disp.blob)
          : await putMedia(disp.blob, 'display', disp.w, disp.h);
        // The header now stands on a photograph rather than the wall, so the
        // wall's contrast rule stops applying and every colour is available.
        syncLogoChoices();
        let el = $('rw-banner-img');
        if (!el) {
          el = document.createElement('img');
          el.id = 'rw-banner-img';
          $('room-body').querySelector('.rw-banner').prepend(el);
        }
        el.src = localDemo ? sel.banner : URL.createObjectURL(disp.blob);
        el.style.opacity = (sel.bannerAlpha / 100).toFixed(2);
        $('rw-banner-add').textContent = 'replace this banner';
        $('rw-banner-clear').hidden = false;
        $('rw-alpha-row').hidden = false;
        $('rw-banner-note').textContent = '';
        // a different photograph is a different framing: start it centred rather
        // than inheriting a crop chosen for the picture it replaced
        sel.bannerCrop = { d: { x: 0, y: 0, z: 1 }, m: null };
        cropTab = 'd';
        const cropRow = $('rw-crop-row');
        if (cropRow) cropRow.hidden = false;
        let cimg = $('rw-crop-img');
        if (!cimg) {
          cimg = document.createElement('img');
          cimg.id = 'rw-crop-img';
          $('rw-crop')?.prepend(cimg);
        }
        cimg.src = el.src;
        if (!cimg.complete || !cimg.naturalWidth) cimg.addEventListener('load', paintCrop, { once: true });
        paintCrop();
      } catch (err) {
        $('rw-banner-note').textContent = err.message || 'upload failed';
      }
    });
    $('rw-banner-clear')?.addEventListener('click', () => {
      sel.banner = '';
      syncLogoChoices();
      $('rw-banner-img')?.remove();
      $('rw-banner-add').textContent = 'upload a banner photograph';
      $('rw-banner-clear').hidden = true;
      $('rw-alpha-row').hidden = true;
      $('rw-crop-row')?.setAttribute('hidden', '');
      sel.bannerCrop = { d: { x: 0, y: 0, z: 1 }, m: null };
    });
    const alphaPreview = () => {
      sel.bannerAlpha = Number($('rw-banner-alpha').value);
      $('rw-alpha-val').textContent = `${sel.bannerAlpha}%`;
      const img = $('rw-banner-img');
      if (img?.style) img.style.opacity = (sel.bannerAlpha / 100).toFixed(2);
    };
    $('rw-banner-alpha')?.addEventListener('input', alphaPreview);

    // ---- the banner crop: drag to move it, zoom to fill -----------------------
    // The preview is the room's own frame at editor scale. Its shape mirrors the
    // CSS clamps at a representative width for each breakpoint, including the
    // header's height, because in room-full the banner reaches the top of the
    // page and the artist is framing all of it, not just the part below the nav.
    const CROP_ASPECT = { d: 1440 / 312, m: 390 / 242 };
    const cropOf = () => (cropTab === 'm'
      ? (sel.bannerCrop.m ?? sel.bannerCrop.d)
      : sel.bannerCrop.d);
    const cropMetrics = () => {
      const img = $('rw-crop-img');
      return {
        imageAspect: img?.naturalWidth && img?.naturalHeight
          ? img.naturalWidth / img.naturalHeight : 0,
        frameAspect: CROP_ASPECT[cropTab] || CROP_ASPECT.d,
      };
    };
    const boundedCrop = (c) => clampCrop(c, cropMetrics());
    const putCrop = (c) => {
      const v = boundedCrop(c);
      if (cropTab === 'm') sel.bannerCrop.m = v; else sel.bannerCrop.d = v;
    };
    // The live room sits behind the editor, so a drag can show the real thing.
    // Only when the tab being edited is the one this viewport would actually
    // use, though: previewing the phone framing on a desktop would be a lie.
    const liveBanner = () => {
      const narrow = window.matchMedia(ROOM_NARROW).matches;
      if ((cropTab === 'm') !== narrow) return null;
      return document.querySelector('.av-banner');
    };
    const paintCrop = () => {
      const box = $('rw-crop');
      const img = $('rw-crop-img');
      if (!box) return;
      box.style.setProperty('--crop-aspect', String(CROP_ASPECT[cropTab] || CROP_ASPECT.d));
      const c = boundedCrop(cropOf());
      applyCrop(img, c, cropMetrics());
      const zoomEl = $('rw-crop-zoom');
      if (zoomEl) zoomEl.value = String(Math.round(c.z * 100));
      const zv = $('rw-zoom-val');
      if (zv) zv.textContent = `${Math.round(c.z * 100)}%`;
      for (const b of $('room-body').querySelectorAll('.rw-crop-tabs .rw-chip')) {
        b.classList.toggle('on', b.dataset.tab === cropTab);
      }
      const phone = $('rw-crop-phone');
      if (phone) phone.textContent = sel.bannerCrop.m ? 'phone' : 'phone (same)';
      const hint = $('rw-crop-hint');
      if (hint) {
        const reach = clampCrop({ x: 1e6, y: 1e6, z: c.z }, cropMetrics());
        const canPan = Math.abs(reach.x) > 0.01 || Math.abs(reach.y) > 0.01;
        hint.textContent = canPan
          ? `drag or use arrow keys to choose what a ${cropTab === 'm' ? 'phone' : 'wide screen'} sees`
          : 'zoom in to move the photograph around';
      }
      const live = liveBanner();
      if (live) {
        applyCrop(live, c);
        if (live.naturalWidth) tintChrome(sel.wall, live, sel.chrome, c);
      }
    };

    {
      const box = $('rw-crop');
      let drag = null;
      box?.addEventListener('pointerdown', (e) => {
        const c = boundedCrop(cropOf());
        drag = { id: e.pointerId, px: e.clientX, py: e.clientY, x: c.x, y: c.y, z: c.z, w: box.clientWidth, h: box.clientHeight };
        box.setPointerCapture(e.pointerId);
        box.classList.add('dragging');
      });
      box?.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id || !drag.w || !drag.h) return;
        // the preview and the room share proportions, so a percentage of the
        // preview is the same percentage of the frame; no scaling factor needed
        putCrop({
          x: drag.x + ((e.clientX - drag.px) / drag.w) * 100,
          y: drag.y + ((e.clientY - drag.py) / drag.h) * 100,
          z: drag.z,
        });
        paintCrop();
      });
      const end = (e) => {
        if (!drag || (e && e.pointerId !== drag.id)) return;
        box.classList.remove('dragging');
        drag = null;
      };
      box?.addEventListener('pointerup', end);
      box?.addEventListener('pointercancel', end);
      box?.addEventListener('keydown', (e) => {
        const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!move) return;
        e.preventDefault();
        const c = boundedCrop(cropOf());
        const step = e.shiftKey ? 12 : 4;
        putCrop({ x: c.x + move[0] * step, y: c.y + move[1] * step, z: c.z });
        paintCrop();
      });

      $('rw-crop-zoom')?.addEventListener('input', () => {
        const c = boundedCrop(cropOf());
        // clampCrop pulls the pan back in as the zoom drops, so easing out never
        // leaves a strip of empty frame down one edge
        putCrop({ x: c.x, y: c.y, z: Number($('rw-crop-zoom').value) / 100 });
        paintCrop();
      });
      $('rw-crop-reset')?.addEventListener('click', () => {
        putCrop({ x: 0, y: 0, z: 1 });
        paintCrop();
      });
      $('rw-crop-wide')?.addEventListener('click', () => { cropTab = 'd'; paintCrop(); });
      $('rw-crop-phone')?.addEventListener('click', () => {
        // first visit to the phone tab seeds it from the wide framing, so the
        // artist adjusts from what they already have rather than from centre
        if (cropTab !== 'm') {
          if (!sel.bannerCrop.m) sel.bannerCrop.m = { ...sel.bannerCrop.d };
          cropTab = 'm';
        } else if (sel.bannerCrop.m) {
          sel.bannerCrop.m = null;                // tapping it again gives the phone the wide framing back
          cropTab = 'd';
        }
        paintCrop();
      });
      const initialCropImg = $('rw-crop-img');
      if (initialCropImg && (!initialCropImg.complete || !initialCropImg.naturalWidth)) {
        initialCropImg.addEventListener('load', paintCrop, { once: true });
      }
      paintCrop();
    }


    // Spotify search under the listening line. Dormant until the server has
    // credentials: `unavailable` stops the querying for the session, and the
    // plain text inputs stand on their own.
    let spotTimer = null;
    let spotDead = false;
    const spotMenu = $('rw-spotmenu');
    $('rw-listening').addEventListener('input', () => {
      if (spotDead) return;
      clearTimeout(spotTimer);
      const q = $('rw-listening').value.trim();
      if (q.length < 3) { spotMenu.hidden = true; return; }
      spotTimer = setTimeout(async () => {
        let d = null;
        try { d = await (await fetch(`/api/spotify?q=${encodeURIComponent(q)}`)).json(); }
        catch { return; }
        if (d?.unavailable) { spotDead = true; spotMenu.hidden = true; return; }
        const results = d?.results ?? [];
        if (!results.length) { spotMenu.hidden = true; return; }
        spotMenu.replaceChildren(...results.map((t) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.innerHTML = `<b>${esc(t.name)}</b><span>${esc(t.by)}${t.type === 'playlist' ? ' \u00b7 playlist' : ''}</span>`;
          b.addEventListener('click', () => {
            $('rw-listening').value = t.by ? `${t.name} \u00b7 ${t.by}` : t.name;
            $('rw-listening-url').value = t.url;
            spotMenu.hidden = true;
          });
          return b;
        }));
        spotMenu.hidden = false;
      }, 320);
    });
    $('rw-listening').addEventListener('keydown', (e) => { if (e.key === 'Escape') spotMenu.hidden = true; });

    const roomPayload = () => ({
        wall: sel.wall, hang: sel.hang, featured: sel.featured,
        featuredList: sel.featuredList,
        note: $('rw-note').value.trim(),
        listening: $('rw-listening').value.trim(),
        listeningUrl: $('rw-listening-url').value.trim(),
        banner: sel.banner ?? '',
        bannerAlpha: sel.bannerAlpha,
        bannerCrop: sel.bannerCrop,
        reveal: $('rw-reveal').checked,
        goldCord: $('rw-gold-cord').checked,
        chrome: sel.chrome || 'auto',
        logoColor: sel.logoColor || 'auto',
        frames: sel.frames,
      });
    const initialRoom = JSON.stringify(roomPayload());
    let savingRoom = false;
    requestRoomClose = () => {
      if (savingRoom) return;
      if (JSON.stringify(roomPayload()) === initialRoom) { closeRoomEditor(); return; }
      $('rw-discard').hidden = false;
      $('rw-keep').focus();
    };
    $('rw-keep').addEventListener('click', () => {
      $('rw-discard').hidden = true;
      $('room-close').focus();
    });
    $('rw-discard-confirm').addEventListener('click', closeRoomEditor);
    const saveRoom = async (canon = false) => {
      if (savingRoom) return;
      const payload = roomPayload();
      // instant feedback; the server runs the same filter as the authority
      for (const [label, text] of [['wall text', payload.note], ['listening', payload.listening]]) {
        if (!text) continue;
        const v = checkComment(text);
        if (!v.ok) { $('rw-error').textContent = `${label}: ${v.message}`; return; }
      }
      $('rw-error').textContent = '';
      if (isDemo && !canon) {
        try {
          sessionStorage.setItem('ajw_demo_studio', JSON.stringify({
            ...payload,
            _demoStudioVersion: DEMO_STUDIO_SESSION_VERSION,
          }));
        } catch { /* private mode: it lives in memory */ }
        account.studio = payload;
        closeRoomEditor();
        return;
      }
      savingRoom = true;
      const controls = [...$('room-pop').querySelectorAll('button, input')].map((el) => [el, el.disabled]);
      controls.forEach(([el]) => { el.disabled = true; });
      $('rw-save').setAttribute('aria-busy', 'true');
      $('rw-save').textContent = 'saving…';
      try {
        const r = await fetch(canon ? '/api/demo-studio' : '/api/profile', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(canon ? { studio: payload } : { section: 'studio', studio: payload }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Your room could not be saved. Please try again.');
        if (canon) {
          demoCanon = d.studio;
          try { sessionStorage.removeItem('ajw_demo_studio'); } catch { /* ok */ }
          account.studio = d.studio;
        } else setAccount(d.user);
        closeRoomEditor();
        showFlash('Your room is saved.');
      } catch (error) {
        $('rw-error').textContent = error.message || 'Your room could not be saved. Please try again.';
      } finally {
        savingRoom = false;
        controls.forEach(([el, disabled]) => { el.disabled = disabled; });
        $('rw-save').removeAttribute('aria-busy');
        $('rw-save').textContent = 'save your room';
      }
    };
    $('rw-save').addEventListener('click', () => saveRoom());
    $('rw-canon')?.addEventListener('click', () => saveRoom(true));
    // A PREVIEW, not a trip. It shows the settings as they stand in the editor,
    // including the ones you have not saved, and leaving it puts you back in the
    // editor exactly as you left it. Closing the editor here would mean losing
    // every unsaved choice to look at them, which is the wrong way round.
    $('rw-view').addEventListener('click', () => {
      suspendRoomEditor();                         // out of the way, still mounted
      openArtistView(isDemo ? 'demo-vangogh' : account.id,
        { asVisitor: true, arrive: false, studioOverride: roomPayload() });
      showRoomPreviewBar();
    });
    $('room-close').onclick = requestRoomClose;
    showRoomEditor();
  }

  return {
    closeFollowPop,
    collapseTagRow,
    dismissRoomPreview,
    engagementLine,
    feedbackList,
    loadFollowCounts,
    musicPlayersOff,
    openArtistView,
    openReportPop,
    openRoomEditor,
    renderFirstStorefrontPreview,
    returnToRoomEditor,
  };
}
