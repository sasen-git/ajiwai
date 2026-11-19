// "First batch of art coming soon" banner above the Explore grid.
//
// Behind the copy, a faint hang of open-access pieces glides past as one slow
// carousel. Each piece develops in (opacity + blur) once it has decoded, so
// the wall fills in rather than popping. The track holds the same hang twice
// and CSS slides it by exactly half its width, which makes the loop seamless.
// CSS owns all motion: pausing, scrolling away and prefers-reduced-motion stop
// it without any timers here. With reduced motion the wall simply hangs.

const banner = document.getElementById('soon-banner');
const wall = banner?.querySelector('.soon-wall');
const pause = banner?.querySelector('.soon-pause');
const PIECES = 14;                      // one lap of the carousel
const SHAPES = ['t1', 't2', '', 't3', 't1', '', 't2']; // landscape, tall, standard, small…

const shuffle = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

async function start() {
  let works = [];
  try {
    const catalog = await (await fetch('data/catalog.json')).json();
    works = (catalog.works ?? []).filter((w) => w.image && w.license === 'public-domain').map((w) => w.image);
  } catch { return; } // the banner reads fine without its wall
  if (works.length < PIECES) return;

  const hang = shuffle(works).slice(0, PIECES);
  const track = document.createElement('div');
  track.className = 'soon-track';
  // Two identical laps; the second is what slides into view as the first leaves.
  for (let lap = 0; lap < 2; lap++) {
    hang.forEach((src, i) => {
      const tile = document.createElement('div');
      tile.className = `soon-tile ${SHAPES[i % SHAPES.length]}`.trim();
      const img = new Image();
      img.alt = ''; img.decoding = 'async';
      tile.appendChild(img);
      track.appendChild(tile);
      // stagger the opening so the wall fills in piece by piece
      setTimeout(() => {
        img.src = src;
        img.decode().then(() => img.classList.add('on'), () => {});
      }, 140 * i);
    });
  }
  wall.appendChild(track);
  banner.classList.add('is-live');

  // Off-screen banners rest; so does one the visitor has paused.
  let userPaused = false, offscreen = false;
  const sync = () => banner.classList.toggle('is-paused', userPaused || offscreen);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => { offscreen = !entry.isIntersecting; sync(); }).observe(banner);
  }
  pause.addEventListener('click', () => {
    userPaused = !userPaused;
    pause.setAttribute('aria-pressed', String(userPaused));
    pause.textContent = userPaused ? 'Play banner animation' : 'Pause banner animation';
    sync();
  });
}

// Load nothing until Explore is actually showing: the app shell holds every
// view, and other views (the invitation room preview among them) must not
// fetch the catalogue or its artwork in the background.
if (banner && wall && pause) {
  if ('IntersectionObserver' in window) {
    const first = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      first.disconnect(); start();
    });
    first.observe(banner);
  } else start();
}
