---
version: alpha
name: "Ajiwai"
description: "An editorial art marketplace where each artist storefront reads as a personally dressed gallery wall."
colors:
  primary: "#1a1a1a"
  background: "#f9f9f9"
  ink: "#1a1a1a"
  muted: "#7f7f7f"
  card: "#ffffff"
  line: "#e1e1e1"
  accent: "#646464"
  logo: "#0000f6"
  logo-black: "#1a1a1a"
  logo-white: "#f9f9f9"
  logo-brown: "#3b2a22"
  logo-green: "#2a7f00"
  success: "#2a7f00"
  wall-bone: "#f4efe4"
  wall-dove: "#e7e4de"
  wall-slate: "#77777a"
  wall-charcoal: "#2b2b2c"
  wall-viridian: "#24382d"
  wall-oxblood: "#4b262a"
  wall-prussian: "#1f2b3a"
typography:
  serif:
    fontFamily: "Georgia, 'Times New Roman', serif"
  display:
    fontFamily: "'EBGaramond', Georgia, serif"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
rounded:
  DEFAULT: "0.5rem"
  control: "999px"
  panel: "0.75rem"
  dialog: "1rem"
spacing:
  section-gap: "2.4rem"
  page-max: "66.25rem"
  page-gutter: "2rem"
components:
  button: { }
  disclosure: { }
  storefront-header: { }
  tag: { }
  dialog: { }
  form-field: { }
---

# Ajiwai Design System

## Overview

### Creative North Star

A quiet gallery wall with the artist's handwritten context set beside museum-label facts: art leads, the interface recedes, and each storefront may change the room without changing the product's grammar.

### Product context and register

- **Audience and primary job:** Artists present and sell original work; collectors discover work, understand its maker, and judge fit for their space.
- **Target market(s) and evidence:** The product records international artist locations, languages, shipping, and prices. It is not designed for one locale-specific market.
- **Locale(s) and language policy:** Interface copy is presently English. Artist-authored names, statements, and links retain their source text and must wrap safely.
- **Usage scene:** Browsing is image-led and unhurried on desktop or mobile; studio work is denser and task-oriented but keeps the same calm visual voice.
- **Register:** Hybrid. Storefronts are expressive brand surfaces; Studio, checkout, privacy, and moderation are familiar product surfaces.
- **Memorable signature:** An artist-selectable wall and hang turn a conventional profile into a small personal exhibition.
- **Restraint:** Forms, monetary actions, privacy controls, and status feedback use direct labels and conventional interaction patterns.
- **Anti-references:** No SaaS dashboard card grid on storefronts, no glossy gradients layered over artist walls, and no ornamental motion that competes with artwork.
- **Token ownership/runtime mapping:** This file documents the system. Runtime tokens in [`css/style.css`](css/style.css), the resolved `--wall-*` variables, and the owner header's scoped `--owner-*` paper tokens are canonical; changes must be verified in both light and dark wall modes.

## Colors

The neutral application shell uses background, ink, muted, card, and line tokens. Blue is a sparse product accent; green communicates success. The storefront wordmark may follow the readable header ink or use the artist-selected cobalt, black, white, deep brown, or product green variant; navigation remains governed by header contrast. Storefront content inherits `--wall`, `--wall-ink`, `--wall-muted`, and `--wall-line`, resolved from the selected wall. Never hard-code foreground colors inside a storefront component when a wall token expresses the same role.

## Typography

Georgia is the dependable product and editorial face. Display moments that already use EBGaramond may retain it with Georgia fallback. Monospace, uppercase, letter-spaced labels are reserved for compact factual metadata and curatorial labels. Artist prose uses comfortable line height and a readable measure; controls stay sentence case and concise.

## Layout

The application content width is 66.25rem with 2rem desktop gutters. Storefront headers use a fixed avatar rail and a fluid information rail. Identity, voice, and actions form three readable bands. Expanded public artist details use a narrative track and a fact rail above 820px; the roomier artist-facing header stacks that grid below 900px. An artist opening their own storefront sees the quiet white management surface without visitor wall, banner, header contrast, or arrival treatment; “view as visitor” is the explicit transition into the dressed room. The signed-in demo enters Van Gogh’s visitor view first, then uses the same plain Studio layout when that preview is exited. Demo-only differences remain fixture data and permissions, never parallel layout markup. Actions wrap by semantic group; primary actions never separate from their labels.

## Elevation & Depth

Storefront hierarchy comes from spacing, typography, wall tone, and fine dividers—not cards or shadows. Shadows are reserved for overlays, floating preview bars, and artwork presentation where physical depth is meaningful.

## Shapes

Profile images are circular. Buttons, chips, and small status controls use full pills. Panels and dialogs use restrained 0.75–1rem radii. Disclosure glyphs use a fine circular outline. Dividers are one-pixel tokenized rules.

## Components

### Foundational visual states

Interactive elements keep stable geometry across default, hover, active, busy, and disabled states. Focus-visible uses a clear token-compatible outline or ring. Hidden content uses the native `hidden` attribute. Saved and error feedback is textual and does not rely on color alone.

### Buttons and actions

Solid ink buttons are reserved for a page's decisive action. Bordered pills carry ordinary actions. Ghost actions are lower emphasis but retain readable hit areas. Icon actions include text when their meaning is not universal. Storefront actions align in one rail; the disclosure hinge owns the far edge on wide layouts.

### Navigation and data display

Tabs and segmented controls use text plus a simple active underline. Tags are compact outlined pills. Artist details pair label and value, omit empty rows entirely, and keep narrative language visually distinct from verifiable facts.

Artists who defer the richer profile setup see a slim, sticky reminder beneath the header until the remaining required details are complete. It uses a restrained cobalt edge and title, remains visible while they work, and opens the unfinished setup without blocking navigation or uploading.

### Forms and overlays

Fields use the neutral card surface, line border, and explicit labels. Menus and dialogs may use elevation because they temporarily sit over another surface. Privacy controls remain visible to owners and must communicate current state, saving, and failure.

Invitation onboarding borrows the welcome tour's Romla display face for short
questions and the existing wordmark, with Georgia for labels and body copy.
Use the neutral `--bg`, `--card`, `--ink`, `--line`, and `--accent-ink` tokens;
reserve `--logo-cobalt` for the wordmark and focus. On phones the white form
surface has no ornamental frame, uses at least 44px action targets and 16px
inputs, and scrolls inside the available viewport. This is a compact variant
of the profile controller, not a second profile editor. See `UX-CONTRACT.md`.

Before account creation, an invitation opens on the actual homepage with a
small white companion bubble. It then accompanies four feature stops: the real
Explore filters, an illustrated room example, a quick Tastemaker preview, and
the full demo storefront.
The invited homepage uses the existing finished-room carousel only, with no
expanding analysis. The photographs fill the strip between the tagline and the
welcome, gliding slowly without visible pause chrome. A skip-link-style motion
control appears only on keyboard focus and remains available to screen readers.
Keep the room caption and the welcome's extra invitation eyebrow absent.
Use the existing lightweight WebP tiles, preserving their aspect ratios and
credits. Reduced motion keeps the rooms still. Restore the original floating
welcome width and bottom placement when space permits; on short screens or
with enlarged text it follows in document flow rather than covering the imagery
or text. The ordinary homepage retains its demo.
Use the existing Romla/Georgia hierarchy,
neutral paper, thin grey navigation arrows, and cobalt for the welcome
wordmark, Quick tour action and focus. Keep the bubble low on phones, leave the page
visible, and make movement deliberate: Next, Back, skip, or browse freely. Hide
the redundant account/sign-in row only while this public guide is active;
signup remains available in the guide and the normal row returns on dismissal. The
sample room's two-second analysis advances automatically; the first Tastemaker
choice advances only after the visitor selects a piece.
The shared `css/invite-introduction.css` owns this one public companion variant;
it does not restyle the signed-in tour, Studio or storefront. Its layer sits
below sign-in. One opacity-only fade in `js/invite-introduction.js` owns bubble
entrances: normally 500ms ease-out, with a 220ms collapse. The + handle stays anchored;
its panel fades out before hiding, with no slide, scale or width animation.
Reversing a collapse continues from its current opacity. Closing panels become
inert immediately and return focus to the handle. Reduced motion finishes any
in-flight fade immediately and makes subsequent open/close transitions instant.

The invitation's room showcase reuses the homepage's credited yellow-sofa room
and its aligned artwork overlay. Measurement leads to a two-second illustrative
analysis, then automatically reveals the painting with a gentle wipe. The room
keeps the same image footprint. Starting analysis never scrolls the page:
the room, companion copy and button keep their geometry, and loading status
replaces the button label in place without another card fade. The result
uses a quiet handoff: the existing guidance fades out for 220ms before its
action changes, then the whole companion (including criteria) fades in
over 700ms alongside the artwork reveal. Footer credits stay independent. No translation,
scaling or automatic scroll. Back and signup remain usable during the handoff;
reduced motion makes both phases instant. Other bubbles keep the shared 500ms
entrance. The redundant result caption is omitted; the illustrated-example clarification and original
photo credit sit farther down the document, below the first screen and reachable
by scrolling, not attached to the floating companion. Do not
add an empty-wall toggle or a detour into the working room. Never present this
as a live recommendation or a listing for sale; reduced motion keeps it still.
On phones, the companion follows the example in natural document flow. Scale
the whole room illustration for shorter viewports and keep “analyze this room”
on one line, visible without manual scrolling on standard phone sizes. Keep the
same “Make room for art” heading, copy and compact card geometry through all
three room phases. Give the mobile picture the released space, up to the full
content width, without cropping its measurement or art overlays. Example
criteria follow “space.” inline inside the bubble, in the shared readable grey,
with a normal space and no forced line break; the clarification remains below. Enlarged text and
exceptionally short screens must retain normal accessible scrolling.
“Quick tour” is a solid cobalt pill with white text and a slow, subtle glow.
Only the glow pulses, never the label or tap target; hover, keyboard focus,
busy state and reduced motion stop it. No welcome sparkles remain. The larger
Romla welcome heading sits near the top, clear of the close control. The centred
“try the community filters” action reuses this same blue pill and pulse. Its
privacy note follows the country sentence in lighter, accessible grey. While
using the filters, “show the guide” stays quiet and does not pulse.
After a nonempty community selection, Next enters the shared cobalt treatment
with a 500ms opacity fade and pulsing glow. Reserve its footprint before the
choice so it does not move; keep focus on the native filter. This remembers only
participation for the current tour, never the selected community. Next is always
usable, even without choosing or when results are empty/unavailable. Back retains
the emphasis; dismissal removes its listener. Reduced motion is immediate and still.
“Analyze this room” reuses the same cobalt pill and gentle glow, with a white arrow.
The result's “meet Tastemaker” action uses that same treatment.
The room's Measure / Analyse / Find art row gives only the current step a
small lime highlight with dark ink and an underline. All three labels reserve
the same padding, so the highlight advances without shifting the row.
Tastemaker has two interactive preview steps: “Learn my taste” compares Sasen's
supplied cat-and-ceramics still life with the blue still life of a pitcher,
orange and books. “Tune a room” compares the original homepage bedroom with
Sasen's floral-art variation of that exact photograph. Keep both rooms' full,
identical framing; do not overlay the Part 1 paintings or crop the room variants.
The pairs are labelled “Tastemaker: Part 1” and
“Tastemaker: Part 2”. White
choice surfaces pulse alternately to the neutral `--line` grey over 4.8 seconds,
without moving their hit targets. The selection instructions use cobalt; later
confirmation and error copy return to dark ink. A selection keeps its white surface, glows softly
lime around its edge and says “your choice”; the
other recedes, then the selected piece leaves in Part 1 only. No checkmarks. The tour-scoped
runtime token `--ii-highlight: #d5f78b` on `.invitation-intro` owns this colour;
the room's current step uses it directly and `--ii-choice-selected` aliases it
for Tastemaker's selected halo. With `--ink` text it communicates current step
or selection, never a saved rating or a solid green fill on a painting. The first
choice advances to the room. The second keeps the selected room visible: the
other fades out over 300ms, then a right-hand selection slides left over 450ms;
a left-hand selection stays still. The shared cobalt “see an example storefront
gallery” action fades into the right slot with wrapping text. Move the existing
tour action there, never duplicate its handler or button. Keep the scene and
guide geometry still, and omit the old typographic completion. Reduced motion
repositions without sliding. Native buttons,
explicit prompts and aria-pressed keep the choice understandable without motion
or colour. Reduced motion removes pulses and exits. Use the compressed 800px-wide
WebP copies in `assets/invitation/taste`, keep original source files untouched,
defer both bedroom images until needed and retain credits and the early-preview/no-save
disclaimer. Never submit choices, imply a personalized result, or load the full
catalogue for this preview. Ordinary Tastemaker resumes after dismissal.
The Van Gogh room uses the full canonical visitor renderer and a different
curated display frame for each of its 14 works: ornate golds, pale woods and
dark woods, with the first painting in gold. These artwork-id-based defaults
live in `js/storefront-room.js` and are shared by the tour, ordinary demo and
room editor. Preserve explicitly chosen frames and explicit “none”; do not
apply demo defaults to real artists. Its guide starts as a fixed white circular
plus in the upper-right banner area, expanding into the full non-modal companion
below the handle. Keep the handle anchored when expanding or collapsing.
The collapsed handle has a slow outward halo, never a moving tap target. Stop
the pulse when expanded; reduced motion uses a still outline instead.
It can collapse again without losing the tour or moving the gallery. The final
signup step opens expanded. “Make it your own” advances with “ready to get
started?”. Keep only Back and that action in its footer: omit the skip link and
duplicate progress count, since the eyebrow already says “4 of 4”.
The next bubble is titled “create my gallery”. Its signup action
is an arrow-only circular variant of the same cobalt, gently pulsing button,
with “create my gallery” retained as its accessible name. Keep all controls
in the phone's safe viewport.
`js/invitation-showcase.js` coordinates this tour-only variant without changing
the working Match My Room tool, saved rooms, or demo canon.
Feature stops reuse the loaded application instead of flashing through document
reloads. Use the same gentle fade for initial and subsequent bubble entrances;
never stack animations, block Back or signup on a decorative animation, or warm unseen full-size
images at the expense of the visible room and signup controls.

Explore community discovery uses a quiet white panel, Georgia labels and three
native dropdowns: community, career stage and based-in country. Keep the
community control full-width on phones and the other two side by side. Selections
have removable outlined chips; loading, retry and empty states are plain text.
The public introduction points to these real controls without preselecting an
identity or inventing demo results. Platform-owned option menus are intentional.

The public welcome offers two clear paths: “Quick tour” and “skip to making my
gallery”. Compact account creation never repeats the tour after the agreement.
After the first publication, “Your current storefront” says “Your gallery has
begun” and previews the saved
visitor-facing room with its warm curtain and gold display frame. Reuse the
storefront palette, drape and frame renderer; never invent a second room style.
“Make it yours” is the primary action; sharing and “do this later” remain
secondary. Keep customization optional and label the gold frame as a display choice,
not a physical frame included in the sale. Studio itself stays neutral white.

The “Your room” customizer is an artist's worktable, not a settings checklist:
a live wall-and-frame study sits beside named material swatches and native
disclosures for the wall, artwork, and finishing touches. Use the existing
Romla display face with Georgia controls, neutral paper, and the shared wall
palette. On phones the study precedes the tools in one internal scroller;
save and full preview stay in a separate, reachable footer. This expressive
editor does not apply visitor styling to the surrounding management Studio.

Backstage analytics keeps display and collection choices separate: “Hide my visits” changes only the figures on screen, while “Track this browser” controls future owner activity. The defaults hide existing owner activity and do not record new owner activity.

### Iconography

Use the existing thin inline SVG language. Keep strokes optically aligned at 14–16px. Share and expand retain labels; glyphs support rather than replace meaning.

### Motion

Routine feedback runs around 120–200ms. Arrival motion may express the room, but controls only animate state. Respect `prefers-reduced-motion` and never delay access to content.

The Van Gogh visitor room uses a 1.1-second opacity-only arrival for its banner,
identity and framed paintings, not the older wall wipe. Artwork and its decoded
frame appear together, including warm-cache visits. Lower paintings reserve their
natural proportions and load near the viewport; the gallery remains live and
customizable rather than flattened. Reduced motion and focused header controls
skip the fade. The owner's plain Studio and real-artist rooms remain unchanged.

### Content and data visualization

Sign-in uses progressive disclosure: Google remains visible, while invitation
entry and email-code forms expand on request. Keep the ordinary demo action
visible on the initial phone card. Shared `auth-layout.css` owns this geometry
on both homepage and app; use native summaries with quiet plus/minus indicators,
44px targets, and visible keyboard focus. Errors and scanned-invite status must
not disappear inside collapsed content. Preserve typed values when toggling.

The voice is plain, warm, and curatorial. Use the artist's own words without rewriting them. Counts use tabular, unambiguous numerals where comparison matters. Empty content is omitted or described honestly, never represented as zero when zero would imply a measured result.

## Do's and Don'ts

- **Do:** Let the selected wall tokens govern all storefront foregrounds and rules.
- **Do:** Group controls by job and preserve a clear reading order when they wrap.
- **Do:** Keep artist-facing storefronts on the neutral white management surface and reserve walls, banners, header contrast, and arrival motion for visitor view.
- **Do:** Start the signed-in demo in the shared Van Gogh visitor view; when it exits, render the same plain Studio layout owner used by real artists without granting owner authority.
- **Don't:** Box public profile content into a generic dashboard card or add a second competing surface. The owner storefront may use its single outlined header surface to separate management chrome from the gallery wall.
- **Do:** Keep owner visibility controls adjacent to the fields they govern. In the owner storefront, `shown in artist details` is the final row of the expanded artist-details disclosure.
