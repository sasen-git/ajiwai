// Truth table for the comment contact filter. Run: node scripts/test-contact-filter.mjs
// BLOCK cases are evasions seen in the wild; ALLOW cases are the false
// positives that would make the filter worse than no filter at all.
import { checkComment } from '../js/contact-filter.js';

const BLOCK = [
  // plain
  ['jane.doe@gmail.com', 'email'],
  ['reach me: JANE.DOE@GMAIL.COM', 'email'],
  ['mailto:jane@studio.io', 'email'],
  ['j.doe+art@my-studio.co.uk', 'email'],
  // spelled separators
  ['jane at gmail dot com', 'email'],
  ['jane (at) gmail (dot) com', 'email'],
  ['jane [at] gmail [dot] com', 'email'],
  ['jane {at} proton {dot} me', 'email'],
  ['jane -at- yahoo -dot- com', 'email'],
  ['jane_at_outlook_dot_com', 'email'],
  ['jane AT gmail DOT com', 'email'],
  ['jane at gmail.com', 'email'],
  ['jane.doe at protonmail', 'email'],
  ['contact: jane d0t doe at gmail d0t com', 'email'],
  ['j a n e @ g m a i l . c o m', 'email'],
  // unicode games
  ['jane​doe@gm​ail.com', 'email'],
  ['jane＠gmail．com', 'email'],
  ['jаne@gmаil.com', 'email'],              // Cyrillic а
  ['jané@gmaíl.com', 'email'],
  ['𝗷𝗮𝗻𝗲@𝗴𝗺𝗮𝗶𝗹.𝗰𝗼𝗺', 'email'],
  // phones
  ['call me on 555-123-4567', 'phone'],
  ['+1 (555) 123 4567', 'phone'],
  ['+44 7911 123456', 'phone'],
  ['my number is 5551234567', 'phone'],
  ['555.123.4567', 'phone'],
  ['5 5 5 1 2 3 4 5 6 7', 'phone'],
  ['five five five one two three four', 'phone'],
  ['five5five 123-4567', 'phone'],
  ['call 555 l234', 'phone'],               // leet l for 1
  ['whatsapp 917 555 0123', 'phone'],
  ['٥٥٥١٢٣٤٥٦٧', 'phone'],                  // Arabic-Indic digits
  ['555‑123‑4567', 'phone'],                // non-ASCII hyphen
  ['text me 555/123/4567', 'phone'],
  ['1-800-555-0199', 'phone'],
  ['555·123·4567', 'phone'],
  ['๕๕๕ ๑๒๓ ๔๕๖๗', 'phone'],
  ['☎ 555 123 4567', 'phone'],
  ['whatsapp me, +1 555 010 2030', 'phone'],
  ['555 one two three 4567', 'phone'],
  ['jane@gmail,com', 'email'],
  ['jane@gmail·com', 'email'],
  ['ⓙⓐⓝⓔ@ⓖⓜⓐⓘⓛ.ⓒⓞⓜ', 'email'],
  ['JANE(AT)GMAIL(DOT)COM', 'email'],
  ['jane@\ngmail.com', 'email'],
  ['jane at gmail', 'email'],
  ['drop me a line, janedoe1987@yahoo.co.uk', 'email'],
];

const ALLOW = [
  'This is stunning, the light on the left edge does something to me.',
  'Reminds me of Hammershoi. Are the greys mixed with a warm base?',
  'Saw this at moma.org last spring and could not stop looking at it.',
  'Her work is at janedoe.art if anyone wants more of it.',
  'Look at that impasto.',
  'It sold for $4,500 which felt like a steal.',
  'Hammered out at 1,250,000 won at auction, apparently.',
  '60 x 90 cm is bigger than I pictured, it works.',
  'Painted in 1923, restored in 2004.',
  'Edition 3 of 50, so there are a few out there.',
  '@Ye Xin did you use the same ground here as in the winter series?',
  'I have been staring at this for ten minutes.',
  'One of one originals are the only thing I buy now.',
  'The catalogue number is 4471 if you want to look it up.',
  'Meet me at the gallery on Thursday, this one is worth the trip.',
  'Oh wow. Oh my. This is the one.',
  'Shipping from Lisbon and it arrived in four days, no damage.',
  'Second piece I have bought from this studio and both are perfect.',
  'Look at this. Proton green is such a hard colour to mix.',
  'Prints come in 20, 30, 40, 50 cm apparently.',
  'I emailed the gallery about it and they were lovely.',
  'Third in the series, after the 2019 and 2021 ones.',
  'The blue at the top right · perfect.',
  'Reference 8841-B in the catalogue raisonne.',
  'It hung at the Whitney for a while I think.',
  'Call it what you like, it works.',
];

let fail = 0;
for (const [text, want] of BLOCK) {
  const r = checkComment(text);
  const got = r.ok ? 'ALLOWED' : r.reason;
  if (r.ok) { fail++; console.log(`MISS  want ${want.padEnd(5)} got ${got.padEnd(7)} :: ${text}`); }
  else if (got !== want) console.log(`note  want ${want.padEnd(5)} got ${got.padEnd(7)} :: ${text}`);
}
for (const text of ALLOW) {
  const r = checkComment(text);
  if (!r.ok) { fail++; console.log(`FALSE POSITIVE (${r.reason}) :: ${text}`); }
}
console.log(fail
  ? `\n${fail} failing of ${BLOCK.length + ALLOW.length}`
  : `\nall ${BLOCK.length + ALLOW.length} cases pass (${BLOCK.length} blocked, ${ALLOW.length} allowed)`);
process.exit(fail ? 1 : 0);
