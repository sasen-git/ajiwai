// Keeps phone numbers and email addresses out of public comments.
//
// Imported by BOTH the browser (instant feedback while typing) and the Worker
// (functions/api/comments.js, which is the authority since anything the client
// checks can be skipped with curl). One file, so the two can never drift.
//
// The whole trick is normalise-then-match: people hide contact details by
// spelling them out ("five five five"), bracketing the separators ("jane (at)
// gmail (dot) com"), padding with zero-width characters, swapping in Cyrillic
// lookalikes, or leeting digits. Every one of those collapses to the same
// canonical string before a single pattern runs.
//
// Deliberately NOT blocked: website and social handles. A comment saying "her
// work is at janedoe.art" is not a contact detail hand-off, and blocking it
// costs more in false positives than it buys.

// ---------------------------------------------------------------- normalise --

// Invisible padding: zero-width spaces/joiners, soft hyphen, bidi controls,
// variation selectors, Hangul filler. "g<200b>mail" must read as "gmail".
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁤⁪-⁯ㅤ︀-️﻿ﾠ]/g;

// Letters that render as Latin but are not. NFKC does not touch these because
// they are genuinely different letters, so they need an explicit table.
const HOMOGLYPH = {
  а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ѕ: 's', і: 'i', ј: 'j', к: 'k', м: 'm',
  н: 'h', о: 'o', р: 'p', ԛ: 'q', т: 't', у: 'y', х: 'x', ѡ: 'w', һ: 'h', ӏ: 'l',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  ɑ: 'a', ɡ: 'g', ɩ: 'i', ʟ: 'l', ѵ: 'v', ԍ: 'g', ｇ: 'g',
};
const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPH).join('')}]`, 'gu');

// Non-ASCII decimal digits (Arabic-Indic ٥, Devanagari ५, Thai ๕ …). Each block
// runs 0-9 from its base codepoint, so the value is just the offset.
const DIGIT_BLOCKS = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6,
  0x0c66, 0x0ce6, 0x0d66, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x17e0, 0x1a80, 0xff10];

function foldDigits(s) {
  return s.replace(/\p{Nd}/gu, (ch) => {
    const cp = ch.codePointAt(0);
    if (cp < 128) return ch;
    for (const base of DIGIT_BLOCKS) if (cp >= base && cp <= base + 9) return String(cp - base);
    return ch;
  });
}

// The canonical form every detector below works on.
export function normalise(raw) {
  let s = String(raw ?? '').normalize('NFKC');   // fullwidth ＠, ﹫, math bold, ligatures
  s = s.replace(INVISIBLE, '');
  s = s.normalize('NFD').replace(/\p{M}/gu, ''); // accents used as camouflage: ǵmail
  s = s.toLowerCase();
  s = s.replace(HOMOGLYPH_RE, (c) => HOMOGLYPH[c]);
  s = s.replace(/[\u2010-\u2015\u2212\u2043\ufe58\ufe63\uff0d]/g, '-'); // every dash lookalike
  s = s.replace(/[\u00b7\u2022\u2027\u2219\u22c5\u30fb\uff65\u3002]/g, '.'); // every dot lookalike
  s = foldDigits(s);
  return s.replace(/[\t\r\f\v]+/g, ' ').replace(/ {2,}/g, ' ');
}

// ------------------------------------------------------------------- email --

// Domains where "name at <provider>" can only mean an address. Used for the
// riskiest rewrite (a bare spaced "at"), so it stays deliberately narrow.
const STRICT_PROVIDER = /\b(?:gmail|googlemail|yahoo|ymail|hotmail|outlook|icloud|protonmail|proton|tutanota|fastmail|zoho|yandex|aol|gmx|hushmail|mailfence)\b/;

// Wider list: enough to recognise a domain as mail rather than a website.
const MAIL_DOMAIN = /^(?:gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|zoho|mail|email|inbox|yandex|qq|163|126|naver|hanmail|daum|fastmail|hushmail|tutanota|web|t-online|comcast|verizon|att|sbcglobal|bellsouth|cox|charter|rogers|sympatico|shaw|btinternet|sky|virginmedia|orange|wanadoo|laposte|libero|virgilio|alice|seznam|wp|onet|interia|abv|rambler|mail\.ru)\b/;

// Local parts that are ordinary English words. "look at art.com" and "shown at
// moma.org" must survive; "jsmith at gmail.com" must not.
const COMMON_LOCAL = new Set(['a', 'i', 'it', 'me', 'us', 'him', 'her', 'them', 'you', 'we',
  'look', 'looks', 'looking', 'live', 'lives', 'living', 'work', 'works', 'working',
  'shown', 'showing', 'show', 'exhibited', 'exhibiting', 'sold', 'selling', 'available',
  'based', 'hangs', 'hanging', 'hung', 'up', 'back', 'home', 'here', 'there', 'now',
  'meet', 'meeting', 'arrive', 'arrives', 'arriving', 'stay', 'staying', 'stayed',
  'saw', 'seen', 'see', 'bought', 'buy', 'found', 'find', 'is', 'was', 'and', 'but',
  'one', 'both', 'all', 'this', 'that', 'these', 'those', 'gallery', 'studio', 'museum']);

const EMAIL_RE = /([a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?)@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})/g;

// Rewrites the spelled-out separators. `spacedAt` is the aggressive pass: it
// turns a bare " at " into "@", which is where the false positives live, so the
// caller runs it separately and demands corroboration before trusting a hit.
function foldSeparators(s, spacedAt) {
  let t = s;
  t = t.replace(/mailto\s*:/g, ' mailto: ');
  // (at) [at] {at} <at> |at| and the same for dot, including d0t and d.o.t
  t = t.replace(/[([{<|]\s*(?:at|@)\s*[)\]}>|]/g, '@');
  t = t.replace(/[([{<|]\s*d\W?[o0]\W?t\s*[)\]}>|]/g, '.');
  // -at- _at_ .at. *at*
  t = t.replace(/\s*[-_.*+]\s*at\s*[-_.*+]\s*/g, '@');
  t = t.replace(/\s*[-_.*+]\s*d[o0]t\s*[-_.*+]\s*/g, '.');
  t = t.replace(/\s+d[o0]t\s+/g, '.');
  t = t.replace(/\s+(?:at|æt|arroba|chiocciola|apestaart)\s+/g, spacedAt ? '@' : ' at ');
  t = t.replace(/([a-z0-9])\s*,\s*(?=(?:com|net|org|edu|info|biz|io|co|me|us|uk|ca|de|fr|nl|ru|jp|cn|au|in|br|it|es|se|no|dk|fi|pl|ch|be|nz|za|mx|kr|sg|ie|pt)\b)/g, '$1.');
  t = t.replace(/\s*@\s*/g, '@');
  t = t.replace(/\s*\.\s*/g, '.');
  return t;
}

function findEmail(norm) {
  if (/mailto\s*:/.test(norm)) return 'email';

  const tight = foldSeparators(norm, false);
  EMAIL_RE.lastIndex = 0;
  if (EMAIL_RE.test(tight)) return 'email';

  // "j a n e @ g m a i l . c o m". Closing the spaces is only safe once the text
  // is obviously spelled out letter by letter, otherwise a mention followed by a
  // full stop ("thanks @Ye Xin. lovely") would glue itself into an address.
  if ((norm.match(/\b[a-z0-9]\b/g) || []).length >= 6) {
    EMAIL_RE.lastIndex = 0;
    if (EMAIL_RE.test(tight.replace(/\s+/g, ''))) return 'email';
  }

  // A bare "at" only counts when something else corroborates it: a spelled-out
  // "dot", a mail provider as the domain, or a local part no one would write by
  // accident. Without this guard, "the piece is at moma.org" reads as an email.
  const hadDotWord = /\bd\W?[o0]\W?t\b/.test(norm);
  const loose = foldSeparators(norm, true);
  EMAIL_RE.lastIndex = 0;
  for (let m = EMAIL_RE.exec(loose); m; m = EMAIL_RE.exec(loose)) {
    const [, local, domain] = m;
    if (hadDotWord) return 'email';
    if (MAIL_DOMAIN.test(domain)) return 'email';
    if (!COMMON_LOCAL.has(local) && /[._%+\-0-9]/.test(local)) return 'email';
  }

  // "jane dot doe at gmail" never reaches a TLD, but naming a mail provider
  // right next to an at/dot marker is not something a comment about a painting
  // does. Proximity matters: "look at this" and a stray "proton" ten words
  // apart are two innocent things, not an address.
  const near = STRICT_PROVIDER.exec(norm);
  if (near) {
    const end = near.index + near[0].length;
    const gap = '[\\s.,()\\[\\]{}<>|_*+-]*';
    const marker = '(?:@|\\bat\\b|\\bd\\W?[o0]\\W?t\\b)';
    const touchesLeft = new RegExp(`${marker}${gap}$`).test(norm.slice(Math.max(0, near.index - 20), near.index));
    const touchesRight = new RegExp(`^${gap}${marker}`).test(norm.slice(end, end + 20));
    if (touchesLeft || touchesRight) return 'email';
  }

  return null;
}

// ------------------------------------------------------------------- phone --

const NUM_WORD = {
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
};
const NUM_WORD_RE = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine)\b/g;
// Five or more spelled digits back to back is not prose, whatever the count
// works out to: nobody writes "five five five one two three four" innocently.
const SPELLED_RUN_RE = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|oh|o)\b(?:[\s.,\-–—]*\b(?:zero|one|two|three|four|five|six|seven|eight|nine|oh|o)\b){4,}/;

const LEET = { o: '0', l: '1', i: '1', s: '5', b: '8', g: '9', '|': '1', '!': '1' };
// Folded only INSIDE a candidate run, which by construction is bounded by real
// digits and holds nothing but digits, separators and these letters. "555 l234"
// is a number in disguise; "5 oils" never forms a long enough run to matter.
const LEET_RE = /[olisbg|!]/g;

const PHONE_CONTEXT = /\b(?:call|calls|calling|text|texts|texting|txt|ring|phone|cell|mobile|whats\s?app|telegram|signal|viber|sms|imessage|dial|reach\s+me|my\s+number|number\s+is|hit\s+me\s+up)\b/;

// Runs of digits, tolerating the punctuation real numbers are written with.
const RUN_RE = /\+?\s?[0-9][0-9\s().\-–—/\\_olisbg|!]{4,}[0-9]/g;
const COMMA_GROUPED = /^[0-9]{1,3}(?:,[0-9]{3})+$/;
const CURRENCY_BEFORE = /[$€£¥₹]\s*$/;
const CURRENCY_AFTER = /^\s*(?:usd|eur|gbp|cad|aud|dollars?|euros?|pounds?|k\b)/;

function findPhone(norm) {
  if (SPELLED_RUN_RE.test(norm)) return 'phone';

  const spelled = norm.replace(NUM_WORD_RE, (m) => NUM_WORD[m])
    // "oh" and "o" only read as zero when they sit against another digit
    .replace(/(?<=[0-9][\s.\-]{0,2})\b(?:oh|o)\b/g, '0')
    .replace(/\b(?:oh|o)\b(?=[\s.\-]{0,2}[0-9])/g, '0');

  RUN_RE.lastIndex = 0;
  for (let m = RUN_RE.exec(spelled); m; m = RUN_RE.exec(spelled)) {
    const raw = m[0].trim();
    const folded = raw.replace(LEET_RE, (c) => LEET[c]);
    const digits = (folded.match(/[0-9]/g) || []).length;
    if (digits < 7) continue;

    const compact = folded.replace(/\s/g, '');
    if (COMMA_GROUPED.test(compact)) continue;                       // 1,250,000
    if (/,\s/.test(raw) && digits < 10) continue;                     // a list: "20, 30, 40, 50 cm"
    const before = spelled.slice(Math.max(0, m.index - 12), m.index);
    const after = spelled.slice(m.index + raw.length);
    if (CURRENCY_BEFORE.test(before) || CURRENCY_AFTER.test(after)) continue;

    const hasSep = /[\s().\-–—/\\_]/.test(raw);
    const plus = raw.startsWith('+');
    const near = `${before} ${spelled.slice(m.index, m.index + raw.length + 24)}`;
    if (digits >= 9) return 'phone';
    if (digits >= 7 && (hasSep || plus || PHONE_CONTEXT.test(near))) return 'phone';
  }
  return null;
}

// -------------------------------------------------------------------- api --

export const MAX_COMMENT = 1200;

const MESSAGE = {
  email: 'That looks like an email address. Comments are public, so keep contact details out of them.',
  phone: 'That looks like a phone number. Comments are public, so keep contact details out of them.',
  empty: 'Say something first.',
  long: `Comments are capped at ${MAX_COMMENT} characters.`,
};

/**
 * @param {string} raw what the person typed
 * @returns {{ok: boolean, reason: string|null, message: string, text: string}}
 *          `text` is the tidied body to store when ok.
 */
export function checkComment(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return { ok: false, reason: 'empty', message: MESSAGE.empty, text };
  if (text.length > MAX_COMMENT) return { ok: false, reason: 'long', message: MESSAGE.long, text };

  const norm = normalise(text);
  const reason = findEmail(norm) || findPhone(norm);
  if (reason) return { ok: false, reason, message: MESSAGE[reason], text };
  return { ok: true, reason: null, message: '', text };
}
