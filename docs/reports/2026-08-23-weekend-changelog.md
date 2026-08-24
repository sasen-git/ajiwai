# Ajiwai Weekend Changelog

**Saturday 22 and Sunday 23 August 2026 · 13 commits · 8 production deploys · 5 working sessions**

| | |
|---|---|
| Production | `f0bf261` |
| GitHub main | `f0bf261` |
| State | local, remote, and live all match |
| Database schema | v24 |

## The big change: profile is the exhibition, Studio is the backstage

*Sunday afternoon · the navigation model settled*

### One canonical artist page (14:45)
Clicking an artist anywhere, including your own name in the header, lands on the storefront room. Owners see it with a manage-in-studio button and a view-as-visitor toggle instead of follow and report on their own page. Follower and following counts sit under the name for every viewer, and works hang in two sections, selling and sold. The demo profile goes straight to the visitor view of Vincent's room.
`e2143f5` · js/app.js, header.js, artists.js

### Studio becomes the dashboard (14:45)
Alongside Listings, Sales and Shipping, the Studio gains Saved (everything hearted), Artists (everyone followed) and Rooms (rooms being built in Match My Room), each paged twelve at a time. The standalone Saved page retired; its header entry is gone and old links redirect into the Studio. Explore gains a search box with three scopes: artwork, artists, my saves.
`e2143f5` · same commit as above

### Cold share links recognise their owner (14:52) · fix
An artist opening their own share link from a bio got a half-and-half page: prices visible, owner controls missing. The page now waits for the account to settle before deciding who is looking. Found in a peer review pass before it ever reached an artist.
`c9025d0` · js/app.js

### Dress the room standing in it (15:02)
Customize your storefront and share your page moved onto the storefront itself. Saved pieces and followed artists can be pinned to hold the top of their tabs, star on each card, the rest chronological, remembered on the account. Settings folded into the Studio for artists; buyers and the demo keep the header gear.
`3cc7c28` · js/app.js, header.js, app.html, profile.js

### The artwork panel pages through every photo (15:09)
Arrows on the main image, a rail of thumbnails beneath it, swipe on touch, and click still expands to the full-size viewer, now at the photo you are on. Single-photo pieces and museum classics look exactly as before.
`a6e53ae` · js/app.js, style.css

## Saturday and Sunday morning

*room polish, mobile, and the damage policy*

### Studio card tidied (Sat 15:58)
The customize button joined the storefront card and the reveal toggle stopped sprawling across the row.
`df6155f`

### Mobile lands on the finished demo; thirteen frame woods (Sat 16:25)
Phones arrive on the completed demo experience, and the framer's wood selection grew from a handful to thirteen finishes.
`c8e114f` · index.html, ornate-frames.js

### Arrival breathes; backstage fits a phone (Sun 11:00)
The landing arrival animation waits for its photo, and the backstage visitor rows lay out properly on a phone.
`8fc5c33`

### Damage policy with visible mechanics (Sun 13:43)
Same promise, spelled out: full refund on damage in transit, the artist is not paid until a week after delivery, and insured shipping is now required at listing time. The about page carried the promise twice with different wording; both now match the policy.
`25981a4`, `dfb8d43` · about.html, faq.html, upload-studio.js

### The room arrival is a fade (Sun 15:05)
The storefront's arrival reveal changed from a falling-sheet wipe to a fade. Reveal toggle, gesso skip and reduced-motion skip all carried over.
`af02860` · style.css

## Copy: the em-dash sweep (house rule)

*Sunday 15:55 to 15:58 · three commits, two sessions*

The new damage copy shipped with em dashes, against the standing rule. Swept from the about page, both FAQ damage answers, the seller-report mail, the checkout payout message, the payout banner, four shipping strings, the privacy title, and three Studio empty-states written the same day. Meaning unchanged everywhere.

An inventory found forty-plus older em dashes across the site's hints and wizard copy. That is a house idiom, not strays; sweeping it is queued as its own decision.
`4604b9b`, `955c751`, `0dd8dc0` · about, faq, privacy, report.js, checkout.js, app.js

## Also live from this window

- **Shipping went live**: buy panel with per-country shipping and the Studio Shipping tab, riding the Sunday deploy. A full buy, ship, confirm, payout rehearsal is planned.
- **Eight production deploys**, all from clean worktrees of committed history; the em-dash fix followed its violation to production by minutes.
- **GitHub is current**: all thirteen commits pushed, auto-deploy off, push is backup only.

## Late Sunday addendum: buyer reviews shipped

Schema v24 (the reviews table) applied to the live database first, then the feature deployed, 20 of 20 production checks on both viewports:

- **Buyers rate arrived orders**: stars, a note, and an alias checkbox for anonymous reviews.
- **Storefronts carry a stars-and-sales line** that opens a "collected" ledger; sold works veil with their sale dates, and featured pieces arrive frame-synced.
- **The demo tells its fiction**: the almond blossom sold to Theo by name, another to "a collector, Brussels".
- Four more em dashes left rendered copy along the way (join lede, demo pill, two empty states).

`8e8fb25` and neighbours · reviews.js (new), app.js, artworks.js, vangogh.json

## Still open

- **One decision**: the site-wide em-dash sweep; what remains is the Match My Room workspace hint strings, left deliberately for that pass.

---

Every change above was verified before deploy, in the browser against the real API, and the storefront's signed-out rule held throughout: **anonymous visitors never see prices**.
