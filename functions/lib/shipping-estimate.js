// Shipping cost estimator for packed artwork — no carrier account required.
//
// Carriers bill large light boxes by DIMENSIONAL weight (L*W*H / 139), not the
// scale, so for art the packed size decides the price and the estimate is
// deterministic from data every listing already has: width, height, depth,
// framed, materials. Bands are drawn from published 2026 FedEx/UPS/USPS retail
// ground rates: min = a near zone, max = a far one. Canada adds a border
// allowance (entry prep / brokerage) on top of the international uplift.
// Refresh the constants yearly against the carriers' published rate guides.
//
// The artist sees these as a range ("US $45–85 · Canada $115–170") on the
// Studio shipping page; checkout uses estimateMaxCents() as the protective
// default price when the artist never set one. Under the eats-the-overage
// model the max is the number that keeps artists whole.

const IN = 2.54; // cm per inch

// A work on paper, unframed, rolls into a tube — dramatically cheaper than a
// flat box. Detected from the medium/materials text, vetoed by anything rigid.
const ROLLABLE = /paper|print|photo|watercolou?r|drawing|charcoal|pastel|ink|silk|textile|fabric/i;
const RIGID = /canvas|panel|wood|board|metal|glass|acrylic sheet|aluminum|frame/i;

function packed(art) {
  const w = (Number(art.width_cm) || 60) / IN;
  const h = (Number(art.height_cm) || 60) / IN;
  const d = (Number(art.depth_cm) || 0) / IN;
  const framed = art.framed && art.framed !== 'unframed';
  const matText = `${art.medium || ''} ${art.materials || ''} ${art.substrate || ''}`;
  const rollable = !framed && ROLLABLE.test(matText) && !RIGID.test(matText)
    && Math.max(w, h) <= 60;

  if (rollable) {
    // rolled around the short axis: tube length = short side + ends
    const len = Math.min(w, h) + 6;
    const area = (w * h) / 144;
    return { l: len, w: 8, h: 8, lbs: area * 0.1 + 2, method: 'tube' };
  }
  // flat box: padding allowance on every side (double-wall + foam corners)
  const L = Math.max(w, h) + 6;
  const W = Math.min(w, h) + 6;
  const D = (d || (framed ? 2 : 1.5)) + 4;
  const area = (w * h) / 144;
  const perSqFt = framed ? 1.5 : RIGID.test(matText) && !/canvas/i.test(matText) ? 1.0 : 0.4;
  const base = framed ? 3 : 2;
  return { l: L, w: W, h: D, lbs: area * perSqFt + base, method: 'box' };
}

// -> { us: [min,max], ca: [min,max], billableLb, method, oversize, freight }
//    (whole dollars) or { freight: true } when it exceeds parcel limits.
export function estimateShipping(art) {
  const p = packed(art);
  const dimLb = (p.l * p.w * p.h) / 139;
  const billable = Math.ceil(Math.max(p.lbs, dimLb));
  const girth = p.l + 2 * (p.w + p.h);

  // beyond parcel carriers entirely — freight territory
  if (girth > 165 || p.l > 108 || billable > 150) {
    return { freight: true, method: p.method, billableLb: billable };
  }

  // 2026 retail ground, near zone .. far zone
  let usMin = 10 + 0.55 * billable;
  let usMax = 16 + 1.15 * billable;
  // Carrier dimension tiers on length+girth: >105" draws the additional-
  // handling fee, >130" the large-package surcharge (>165" left parcel service
  // entirely, handled above).
  const oversize = girth > 105 || p.l > 48;
  if (girth > 130 || p.l > 96) { usMin += 105; usMax += 160; }
  else if (oversize) { usMin += 25; usMax += 45; }

  // international uplift + border allowance (entry prep / brokerage)
  const caMin = usMin * 1.35 + 25;
  const caMax = usMax * 1.5 + 45;

  const r5 = (n) => Math.max(5, Math.round(n / 5) * 5);
  return {
    us: [r5(usMin), r5(usMax)],
    ca: [r5(caMin), r5(caMax)],
    billableLb: billable,
    method: p.method,
    oversize,
    freight: false,
  };
}

// The protective checkout default when the artist set no price: the top of the
// band, in cents. Freight-class pieces get the ceiling of the band we can
// quote; the shipping page pushes the artist to price those by hand.
export function estimateMaxCents(art, country) {
  const e = estimateShipping(art);
  if (e.freight) return country === 'CA' ? 40000 : 25000;
  return (country === 'CA' ? e.ca[1] : e.us[1]) * 100;
}
