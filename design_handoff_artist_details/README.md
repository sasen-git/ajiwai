# Handoff: Artist Info — Expanded "Artist Details" (two-track layout)

## Overview
Redesign of the artist storefront header's expandable **artist details** panel on Ajiwai. The current production version stacks every field vertically inside the dropdown; this redesign redistributes the same content horizontally so the panel reads as two tracks and the header uses its full width.

**Only the organization changed.** Background, typography, profile avatar, pill styling, and copy conventions are unchanged from production.

## About the Design Files
The file in this bundle is a **design reference created in HTML** — a prototype showing intended look and behavior, not production code to copy directly. Recreate it in the target codebase's existing environment (React/Vue/etc.) using its established components, tokens, and patterns.

## Fidelity
**High-fidelity.** Final colors, typography, spacing, and interaction states. Recreate pixel-accurately using existing codebase libraries.

## Which option to build
`Artist Details.dc.html` contains two explored options side by side. **Build option `1b` only** (the second card, wrapper `id="1b"`, labelled "two-track"). Option `1a` is kept for reference and should not be implemented.

## Screen / View

### Artist storefront header — collapsed
**Purpose:** identity, bio, and follow actions at a glance.

Layout: horizontal flex row, `gap: 26px`, `align-items: flex-start`; container padding `34px 38px 30px`, `border-radius: 6px`, background `linear-gradient(160deg,#2c4238 0%,#24372e 60%,#22342c 100%)`.

1. **Avatar** — 104×104px, `border-radius: 50%`, `flex: none`. (Prototype uses a striped 2×2 placeholder; production uses the artist's real image.)
2. **Right column** — `flex: 1 1 auto; min-width: 0`, vertical flex, `gap: 10px`:
   - **Name + meta row** — flex, `flex-wrap: wrap`, `align-items: baseline`, `gap: 16px`.
     - Name `Alley`: EB Garamond 400, 34px/1.05, `#f2f5ef`.
     - Meta: inline-flex, `align-items: baseline`, `gap: 14px`, 17px/1.3, `#c3cfc2` — location text, then a 3×3px dot (`border-radius:50%`, `#7d9184`, `transform: translateY(-4px)`), then pronouns `she/her` in *italic* 16px/1.3, `#a8b8aa`, `letter-spacing: .01em`.
     - **Changed from production:** pronouns are separated by a dot + gap instead of a middot run, lowercased and italicised; the birth decade is no longer here (moved into details as *Generation*).
   - **Identity pills** — flex wrap, `gap: 8px`. Each: 14px/1 EB Garamond, `#dbe3d8`, `border: 1px solid #55685c`, `border-radius: 999px`, `padding: 6px 12px`. Content: Black or African descent, Woman, Neurodivergent, Immigrant, Refugee or diaspora, Abstract artist.
   - **Bio** — 18px/1.4, weight 500, `#f2f5ef`, `max-width: 62ch`, `text-wrap: pretty`, `margin-top: 2px`.
   - **Languages** — 16px/1.4, `#a8b8aa`, content `English · French`. **Changed:** the word "speaks" was removed; medium ("Painting and Drawing") moved into the details rail.
   - **Action row** — flex wrap, `align-items: center`, `gap: 12px`, `margin-top: 6px`:
     - `follow` button — transparent, `border: 1px solid #8ea394`, `border-radius: 999px`, `padding: 9px 22px`, 16px/1, `#e6ebe3`; hover `background:#33493d`.
     - `0 followers · 0 following` — 15px/1, `#93a596`.
     - Vertical divider — 1×20px, `#44584b`.
     - `↗ share` — italic 15px/1, `#93a596`; hover `#dbe3d8`.
     - **`artist details` toggle** — `margin-left: auto` (right-aligned in the row), flex, `gap: 8px`, borderless, 16px/1, `#a8b8aa`; followed by a 16×16px circle (`border: 1px solid #7d9184`, `border-radius: 50%`, 12px glyph, `#c3cfc2`) showing `–` when open and `+` when closed.

### Artist storefront header — expanded (the redesign)
Rendered below the header block when open:
- Wrapper: `margin-top: 24px`, `border-top: 1px solid #3a4f43`, `padding-top: 24px`.
- Grid: `grid-template-columns: minmax(280px,1.15fr) minmax(300px,1fr)`, `gap: 36px 48px`, `align-items: start`.

**Left track — narrative**, vertical flex, `gap: 9px`:
- Label `statement` — 12px/1 monospace, `letter-spacing: .13em`, uppercase, `#87998a`.
- Value — 17px/1.35 EB Garamond, `#e6ebe3`, `text-wrap: pretty`.
- Label `inspiration` — same label style, `margin-top: 14px`.
- Value — 17px/1.35, `#e6ebe3` (sample: `Nature · Basquiat · City light`).
- **External links** — flex wrap, `gap: 8px`, `margin-top: 10px`. Each link: 15px/1, `#dbe3d8`, `border: 1px solid #4c6055`, `border-radius: 999px`, `padding: 8px 14px`; hover `border-color:#8ea394`, no underline. (instagram.com, twitter.com)

**Right track — fact rail**: `display:grid; grid-template-columns:auto 1fr; column-gap:28px; row-gap:12px; align-items:baseline`. Label cells use the monospace label style (12px/1.2); value cells 17px/1.3 EB Garamond `#e6ebe3`. Rows in order:
| Label | Value |
|---|---|
| medium | Painting and Drawing |
| training | Self-taught |
| experience | 1–3 years |
| materials | Oil · Film |
| generation | 1990s |

### Content changes vs. production
- Identity terms and birth decade are **no longer repeated** inside the dropdown — identity lives in the header pills, birth decade becomes the **generation** field.
- Freeform "oil, film," becomes a structured **materials** field.
- Social links moved out of the raw stacked list into the left track under the statement (they may alternatively live in the action row — see option 1a).
- Every field is label/value; a field with no data should hide its label rather than render empty.

## Interactions & Behavior
- **Toggle**: clicking `artist details` flips `open`; glyph swaps `–`/`+`. Prototype defaults to open; production default should match current behavior.
- **Hovers**: follow → `background:#33493d`; link pills → `border-color:#8ea394`; share → `color:#dbe3d8`. No transitions specified — a 120ms ease on color/background is acceptable.
- **Responsive**: the expanded grid columns have min widths of 280px/300px, so below ~640px content width they stack to one column. Header pills and action row already wrap.
- No loading, error, or validation states in this design.

## State Management
- `open: boolean` — expanded state of the artist details panel. Toggled by the details button. No data fetching; all fields come from the existing artist record.

## Design Tokens
Colors
- Panel gradient: `#2c4238` → `#24372e` (60%) → `#22342c`, 160deg
- Page background: `#1c2b24`
- Text primary: `#f2f5ef`; body: `#e6ebe3`; secondary: `#c3cfc2`; muted: `#a8b8aa`; dim: `#93a596`
- Label (monospace): `#87998a`
- Borders: pill `#55685c`, link pill `#4c6055`, button/glyph `#8ea394` / `#7d9184`, divider `#3a4f43`, small divider `#44584b`
- Hover fill: `#33493d`

Typography
- Display/body: **EB Garamond** (Google Fonts), weights 400/500, italic for pronouns
- Labels: system monospace stack, 12px, `letter-spacing: .13em`, uppercase
- Scale: 34px name / 21px→17px values / 18px bio / 17px meta / 16px languages+buttons / 15px small / 14px pills / 12px labels

Spacing: 6, 8, 9, 10, 12, 14, 22, 24, 26, 28, 34, 36, 38, 48px
Radius: 6px panel · 999px pills/buttons · 50% avatar and glyph
Shadows: none

## Assets
No new assets. Avatar in the prototype is a CSS striped placeholder standing in for the artist's real profile image; icons are text glyphs (`↗`, `–`, `+`) and should be replaced with the codebase's existing icon set (share, minus/plus).

## Files
- `Artist Details.dc.html` — the design prototype containing options `1a` and `1b`. **Implement `1b`.**
