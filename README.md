# ajiwai — art that fits your space

Phase 1 demo: upload a photo of your room and get art recommendations driven by
your space — colour harmony, visual busyness, and physical size — with a
true-scale preview of each piece on your actual wall.

The flow:

1. **Set the scale** — drag a dashed ruler along a stretch of wall you know the
   length of (a doorway, a sofa, the full wall) and enter its real length. One
   measurement calibrates the whole photo (px per cm); a second dimension would
   only matter for strong perspective distortion.
2. **Mark the spot** — drag a rectangle where the piece should hang; the app
   reports its physical size ("≈ 90 × 67 cm").
3. **Pieces that fit** — originals are fixed-size, so only works that land in
   the marked space within a tolerance window (default ±25%, adjustable) are
   shown. Frames can only *grow* a piece: the matcher searches the whole frame
   slider for the value that best fills the space, and each card names the
   genre that fits. A budget slider filters by price (placeholder prices —
   deterministic, area-scaled — until phase 2 brings artist-set pricing).
   The marked space can be resized by dragging its corners — matches refresh
   automatically.
4. **Hang & edit inline (no modal)** — clicking a match hangs the piece
   directly on the room at true scale and fades in an **inline control bar**
   under the photo. A 0–100 **frame slider** (with a typed input) sweeps
   through thirteen genres of frame styles — gallery black, black float,
   natural oak, walnut, rustic barnwood, white gallery, crimson lacquer,
   forest green, plum lacquer, asymmetric colour-block, gilded classic,
   ornate gilded, baroque carved — thicker and more dramatic as the value
   rises (up to 1/3 of the piece's smaller side). **Family filters**
   (all / wood / black / artistic / gold·ornate) re-map the whole slider onto
   one family, so e.g. wood/100 is the maximal thick rustic frame. A **mat
   control** adds white matting or a glass float gap with its own width
   slider. Frames are procedurally rendered: grain, sheen, ornament motifs,
   colour blocking, gaps, glazing.
5. **Live layout** — hanging a piece *consumes* the drawn rectangle: it
   becomes the piece's own selection box, which tracks the piece as it's
   dragged (grab cursor), shows its size in a pill beneath, and is resizable
   by its corner handles — resizing refreshes the match list to the new size
   so the piece can be **swapped** by clicking another card (position,
   rotation and box are kept). Default framing is wood (walnut). A still
   click selects a piece (bar reopens); hovering greys it and shows an ×
   badge at its top-left corner — removing turns its box back into a drawn
   rectangle, in place. The "+" button draws a new spot for the next piece.
   The ruler is editable in place (click the value) or deletable (click the
   line → "remeasure" prompt), with a "Redraw" option when first drawn. The
   toolbar's undo (↶) reverts placements, swaps, removals, moves, box and
   ruler changes step by step. All canvas markings — boxes, handles, size
   pills, ruler — fade in and out smoothly. There are no floating popouts
   anywhere: the measure and marked-space confirmations are inline bars
   under the photo, and every section fades and slides in as it appears.

A header toggle switches units between metric (cm / m) and imperial (in / ft)
everywhere — internal math stays in centimetres.

Above the results, a **Direction** control steers what the piece should do for
the room: *Cohesive* (blends into the palette, stays quiet) vs *Statement* (a
focal point — complementary colour, strong contrast, extra energy). *Auto*
follows the room's measured character: busy rooms get cohesive calm pieces;
calm, neutral rooms get statement suggestions. A **Room style** select
(mid-century, japandi, coastal, …) adds a light era/subject-based affinity
bonus — real style recognition is phase 3 ML work.

## Run it

```sh
npm run serve          # python3 -m http.server 8642
# open http://localhost:8642
```

A local server is required (browsers block canvas pixel access from `file://`).

## Rebuild the seed catalogue

```sh
npm run catalog        # node scripts/build-catalog.mjs
```

Fetches ~72 public-domain paintings (with real physical dimensions where the
Met records them) from the Metropolitan Museum of Art open-access API into
`art/` + `data/catalog.json`. Only works with `isPublicDomain: true` are kept.

After rebuilding the catalogue, regenerate the shipped colour profiles so the
app keeps starting instantly (`data/profiles.json`; needs the dev server
running and playwright installed):

```sh
npm run profiles       # node scripts/build-profiles.mjs
```

Without this file the app still works — missing profiles are computed lazily
in the background on first visit (cached in localStorage), never blocking the
UI.

## How matching works (all client-side, no backend)

1. **Palette extraction** — k-means (k=5) in CIELAB space over the room photo.
   The dominant cluster is treated as the wall. Artworks are analysed by the
   identical pipeline, so palettes are directly comparable.
2. **Size (hard filter + 20% of score)** — a piece qualifies only if some frame
   option (none / slim +2 cm / gallery +8 cm / wide +12 cm per side) puts both
   its dimensions inside the marked space's tolerance window; closeness to the
   target contributes the score component. Works without recorded dimensions
   are excluded from matching (still browsable in the gallery).
3. **Colour harmony (50%)** — a piecewise curve over hue separation that
   rewards complementary (180°), triadic (120°) and analogous (≤30°)
   relationships and penalises the 60–90° clash zone; plus palette cohesion
   and lightness contrast against the wall. Neutral rooms reward saturated
   "pop" pieces.
4. **Busyness balance (30%)** — mean Sobel edge density. Lively rooms favour
   calm compositions and vice versa.

Every component emits a plain-English reason shown on the match card.

## Roadmap

- **Phase 2** — accounts + artist uploads (real gallery), Next.js + Postgres.
- **Phase 3** — taste profiles: swipe onboarding, CLIP embeddings (pgvector),
  blend aesthetic similarity with the rule-based fit score.
- **Phase 4** — voting arena ("which piece suits this room better?") →
  labelled (room, art A, art B) data → train a learned ranker to replace the
  hand-tuned weights.


Done. Now both dev shortcuts work from the invite code box:

- admin → signs in as sasen@live.ca (artist-capable + admin — can list, approve, set up payouts)
- buyer → signs in as buyer@test.local (your test purchaser)

First time you use each, the role cards appear (pick Artist/Both for admin, Buyer for buyer); after that they log straight in. Flip between them anytime by opening sign-in and typing the other word. Both stay inert in production (server ignores devEmail without DEV_FAKE_AUTH).

Bumped to app.js?v=27 and re-staged — reload localhost:8788 and you're set. Both dev shortcuts and the temp block are marked // TEMP dev sign-in shortcut in js/app.js for easy removal before you share the site.

So the full local test loop is now: type admin → become an Artist → Set up payouts (Stripe test onboarding) → list a piece → approve at /admin → type buyer → buy with 4242 4242 4242 4242. Want me to stand by while you run through it?