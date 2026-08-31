# Handoff: Artist storefront header — OWNER VIEW (option 2b)

## Overview
Reorganization of the **owner's own** artist storefront header on Ajiwai. Production stacks owner tools, public stats, and a "shown on your page" control into wrapping rows under the bio, leaving the top-right of the header empty. This redesign lifts the owner tools into that empty space, lets the lower row read like a visitor's, and moves the visibility control inside the expanded artist details.

**Only organization changed.** Background, typography, avatar, pill/button styling, and copy conventions are unchanged from production.

## About the Design Files
`Artist Details.dc.html` is a **design reference created in HTML** — a prototype of look and behavior, not production code. Recreate it with the codebase's existing components and tokens.

## Fidelity
**High-fidelity.** Final colors, type, spacing, and interaction states.

## Which option to build
The file contains four explored options. **Build `2b` only** (wrapper `id="2b"`). `2a` is an alternate owner layout; `1a`/`1b` are the earlier visitor-view dark variants (1b was approved separately). Ignore all but 2b.

## Screen / View — Owner storefront header (collapsed)
Card: `background:#fbfaf7`, `border:1px solid #e6e3da`, `border-radius:6px`, `padding:34px 38px 30px`, text `#1f1d18`. Page background `#f7f6f2`.

Outer row: flex, `gap:26px`, `align-items:flex-start`.

1. **Avatar** — 104×104, `border-radius:50%`, `flex:none`. Prototype uses a striped placeholder; production uses the artist's image.
2. **Right column** — `flex:1 1 auto; min-width:0`, vertical flex, `gap:10px`.

### Top band — identity left, owner tools right  ← the main change
A flex row, `align-items:flex-start`, `gap:24px`.

**Left (`flex:1 1 auto; min-width:0`, vertical flex, gap:10px):**
- **Name + meta** — flex wrap, baseline, `gap:16px`. Name `Mason`: EB Garamond 400, 34px/1.05, `#17150f`. Meta: inline-flex, baseline, `gap:14px`, 17px/1.3, `#6f6c63` — location, a 3×3px dot (`#b3aea1`, `translateY(-4px)`), then `she/her` in italic 16px/1.3, `#8b877c`, `letter-spacing:.01em`.
- **Bio** — 18px/1.4, weight 500, `#17150f`, `max-width:62ch`, `text-wrap:pretty`.
- **Now playing** — flex, baseline, `gap:10px`, 16px/1.4, `#6f6c63`: `♪`, track title in italic `#17150f` (`Fast Car · Tracy Chapman`), then `▸ play` (hover `#17150f`).

**Right (`flex:none`, flex row, `gap:10px`, `white-space:nowrap`):** the two owner actions, moved up out of the action row into the previously empty white space.
- `✦ customize storefront` — primary: `border:1px solid #17150f`, `color:#17150f`, transparent fill, `border-radius:999px`, `padding:9px 18px`, 15px/1; hover inverts (`background:#17150f; color:#fbfaf7`).
- `manage in studio` — same metrics and same black outline, `border:1px solid #17150f`; hover inverts identically.

### Lower row — public actions (`margin-top:8px`)
Flex wrap, `align-items:center`, `gap:14px`:
- `0 followers · 0 following` — 15px/1, `#8b877c`; the numerals are `#17150f`, weight 600.
- Divider — 1×20px, `#e0dcd2`.
- `↗ share your page` — italic 15px/1, `#8b877c`; hover `#17150f`.
- Divider — 1×20px, `#e0dcd2`, `margin:0 6px` (deliberate extra separation).
- `view as visitor` — italic 15px/1, `#8b877c`; hover `#17150f`.
- **`artist details` toggle** — `margin-left:auto`, flex, `gap:8px`, borderless, 16px/1, `#6f6c63`, `white-space:nowrap`; trailing 16×16 circle (`border:1px solid #b3aea1`, `border-radius:50%`, 12px glyph, `#6f6c63`) showing `–` open / `+` closed.

### Expanded artist details
Wrapper: `margin-top:24px`, `border-top:1px solid #e6e3da`, `padding-top:24px`, vertical flex, `gap:20px`.

**Two-track grid** — `grid-template-columns:minmax(280px,1.15fr) minmax(300px,1fr)`, `gap:36px 48px`, `align-items:start`.

*Left track (narrative)*, vertical flex `gap:9px`. Label style throughout: 12px monospace, `letter-spacing:.13em`, uppercase, `#8b877c`. Values 17px/1.35 EB Garamond, `#17150f`, `text-wrap:pretty`.
- `themes explored` → statement text
- `inspiration` (label `margin-top:14px`) → e.g. "Im inspired by nature, people, architecture."
- **External links** — flex wrap, `gap:8px`, `margin-top:10px`; each 15px/1, `#17150f`, `border:1px solid #d8d4c9`, `border-radius:999px`, `padding:8px 14px`, no underline; hover `border-color:#17150f`.

*Right track (fact rail)* — `display:grid; grid-template-columns:auto 1fr; column-gap:28px; row-gap:12px; align-items:baseline`:
| Label | Value |
|---|---|
| medium | Painting and Drawing |
| training | Self-taught |
| experience | 1–3 years |
| materials | Oil · Film |
| generation | 1990s |

**Visibility row** (full width, below the grid): `border-top:1px solid #efece4`, `padding-top:16px`, flex, `align-items:center`, `gap:12px` — no label, just the **`shown in artist details ▾`** button (15px/1, `#17150f`, `border:1px solid #17150f`, `border-radius:999px`, `padding:8px 14px`; hover inverts to `background:#17150f; color:#fbfaf7`; caret `font-size:11px`). It matches `customize storefront` and `manage in studio` — all three use the same black outline treatment.

### Content changes vs. production
- `shown on your page` is **removed from the header**, relabelled **`shown in artist details`**, and lives only inside the expanded details. It keeps its existing dropdown behavior and options.
- `customize storefront` and `manage in studio` move from the action row to the top-right of the header.
- Pronouns are separated from location by a dot + gap, lowercase italic; birth decade appears in details as `generation`.

## Interactions & Behavior
- **Toggle**: `artist details` flips `open`; glyph swaps `–`/`+`. Prototype defaults open; production should keep its current default.
- **Hovers** as listed above; a 120ms ease on color/background/border-color is acceptable.
- **Visibility button** opens the existing dropdown menu (not designed here — reuse production's).
- **Responsive**: below roughly 900px card width, the top band should wrap so owner tools drop under the identity block; the details grid stacks to one column at its 280/300px minimums. The lower row already wraps (`margin-left:auto` on the toggle degrades gracefully).
- No loading/error states in this design.

## State Management
- `open: boolean` — expanded artist details.
- Visibility dropdown open state + its persisted value: existing production state, unchanged.
- No new data fetching; all fields come from the artist record.

## Design Tokens
Colors
- Page `#f7f6f2` · card `#fbfaf7` · card border `#e6e3da`
- Text primary `#17150f` · body `#1f1d18` · secondary `#6f6c63` · muted `#8b877c` · dot/glyph border `#b3aea1`
- Borders: secondary button/pill `#d8d4c9` · divider `#e0dcd2` · inner rule `#efece4`
- All three action buttons use `border:1px solid #17150f` and invert to `background:#17150f / color:#fbfaf7` on hover

Typography
- **EB Garamond** (Google Fonts), 400/500/600, italic for pronouns and quiet text links
- Labels: system monospace, 12px, `letter-spacing:.13em`, uppercase
- Scale: 34 name / 18 bio / 17 meta + values / 16 now-playing + toggle / 15 buttons and small links / 12 labels

Spacing: 6, 8, 9, 10, 12, 14, 16, 18, 20, 24, 26, 28, 34, 36, 38, 48px
Radius: 6px card · 999px buttons/pills · 50% avatar and glyph. No shadows.

## Assets
None new. Avatar is a CSS placeholder for the real profile image. Glyphs `✦ ♪ ▸ ↗ ▾ – +` are text stand-ins — swap for the codebase's icon set.

## Files
- `Artist Details.dc.html` — prototype with options 1a, 1b, 2a, 2b. **Implement `2b`.**
