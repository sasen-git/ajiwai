// Pure-function checks for js/art-taxonomy.js: location round-trips and what
// the Explore medium filter actually matches. Run: node scripts/test-taxonomy.mjs
import {
  parseLocation, composeLocation, mediumMatches, MEDIUM_GROUPS, SURFACE_GROUPS, COUNTRIES,
  locationHtml,
} from '../js/art-taxonomy.js';
import { parseTags, tagHint, tagLine, readTags, MAX_TAGS } from '../js/tags.js';

let bad = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`);
  if (!cond) bad++;
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- location ---
const LOC = [
  ['Lisbon, Portugal', { city: 'Lisbon', state: '', country: 'Portugal' }],
  ['Brooklyn, NY, United States', { city: 'Brooklyn', state: 'NY', country: 'United States' }],
  ['Brooklyn, New York, United States', { city: 'Brooklyn', state: 'NY', country: 'United States' }],
  ['Toronto, ON, Canada', { city: 'Toronto', state: 'ON', country: 'Canada' }],
  ['Melbourne, VIC, Australia', { city: 'Melbourne', state: 'VIC', country: 'Australia' }],
  ['Brooklyn, NY', { city: 'Brooklyn', state: 'NY', country: 'United States' }],
  ['Paris', { city: 'Paris', state: '', country: '' }],
  ['', { city: '', state: '', country: '' }],
  ['out of my studio', { city: 'out of my studio', state: '', country: '' }],
  ['Kyoto, JP', { city: 'Kyoto', state: '', country: 'Japan' }],
];
for (const [raw, want] of LOC) {
  check(`parse "${raw}"`, eq(parseLocation(raw), want), JSON.stringify(parseLocation(raw)));
}
check('compose skips blanks', composeLocation({ city: 'Lisbon', state: '', country: 'Portugal' }) === 'Lisbon, Portugal');
check('round trip US', composeLocation(parseLocation('Brooklyn, NY, United States')) === 'Brooklyn, NY, United States');
check('round trip intl', composeLocation(parseLocation('Lisbon, Portugal')) === 'Lisbon, Portugal');
check('free text survives', composeLocation(parseLocation('out of my studio')) === 'out of my studio');

// --- medium filter ---
const MATCH = [
  ['', 'anything at all', true],
  ['g:Painting', 'Oil on canvas', true],
  ['g:Painting', 'Gouache Abstract', true],
  ['g:Painting', 'Woodcut Landscape', false],
  ['g:Printmaking', 'Woodblock print; ink and colour on paper', true],
  ['g:Photography', 'Gelatin silver print', true],
  ['g:Textile and fibre', 'Embroidery on linen', true],
  ['g:Digital', 'Oil on canvas', false],
  ['Oil', 'Oil on canvas', true],
  ['Oil', 'Acrylic on board', false],
  ['Screen print', 'screen print, edition of 20', true],
  ['Cyanotype', 'Cyanotype on cotton rag', true],
];
for (const [filter, text, want] of MATCH) {
  check(`match ${filter || '(any)'} vs "${text}"`, mediumMatches(filter, text) === want);
}

// --- shape ---
const mediums = MEDIUM_GROUPS.flatMap((g) => g.items);
const surfaces = SURFACE_GROUPS.flatMap((g) => g.items);
check('no duplicate mediums', new Set(mediums).size === mediums.length, `${mediums.length} items`);
check('no duplicate surfaces', new Set(surfaces).size === surfaces.length, `${surfaces.length} items`);
check('every group can be filtered', MEDIUM_GROUPS.every((g) => g.match?.length));
check('countries resolved', COUNTRIES.length > 200 && COUNTRIES.every((c) => c.name && c.name !== c.code),
  `${COUNTRIES.length} countries`);
check('countries sorted', COUNTRIES[0].name.localeCompare(COUNTRIES[COUNTRIES.length - 1].name, 'en') < 0);
check('US present', COUNTRIES.some((c) => c.name === 'United States'));

// --- city list ---
const cityHtml = (value) => locationHtml({ id: 't', value });
check('US state cities offered', cityHtml('Hudson, NY, United States').includes('>Hudson<'));
check('picked city is selected', /value="Hudson" selected/.test(cityHtml('Hudson, NY, United States')));
check('country cities offered', cityHtml('Lisbon, Portugal').includes('>Porto<'));
check('an unlisted town falls to Other',
  /value="Other" selected/.test(cityHtml('Little Hamlet, NY, United States')));
check('and keeps the typed name', cityHtml('Little Hamlet, NY, United States').includes('value="Little Hamlet"'));
check('extra cities ride at the top',
  locationHtml({ id: 't', value: 'Ornans, France', extraCities: ['Ornans'] }).includes('label="yours"'));
check('city select carries an Other row', cityHtml('').includes('>Other (type it)<'));
const compactLocation = locationHtml({ id: 'join', compact: true, value: 'Brooklyn, NY, United States' });
check('compact location offers cities across states', compactLocation.includes('>Los Angeles, CA<'));
check('compact location preserves city and state', compactLocation.includes('value="Brooklyn, NY" selected'));
check('compact location offers native labelled dropdowns', compactLocation.includes('aria-label="Country"')
  && compactLocation.includes('aria-label="City"') && compactLocation.includes('>Other (type it)<'));

// --- tags ---
const T = [
  ['oil, quiet, blue', ['oil', 'quiet', 'blue']],
  [' spaced ,  out ,, ', ['spaced', 'out']],
  ['#hash, #tag', ['hash', 'tag']],
  ['dupe, DUPE, Dupe', ['dupe']],
  ['north   light', ['north light']],
  ['', []],
];
for (const [raw, want] of T) check(`tags "${raw}"`, eq(parseTags(raw), want), JSON.stringify(parseTags(raw)));
check('tags are capped', parseTags(Array.from({ length: 30 }, (_, i) => `t${i}`).join(',')).length === MAX_TAGS);
check('a long tag is trimmed', parseTags('x'.repeat(90))[0].length === 32);
check('stored JSON reads back', eq(readTags('["a","b"]'), ['a', 'b']));
check('a line round trips', tagLine('one, two, three') === 'one, two, three');
check('hint nudges under five', tagHint(2).includes('3 more'));
check('hint stops nagging at five', !tagHint(5).includes('more and'), tagHint(5));
check('hint asks first time', tagHint(0).includes('Five or more'));

console.log(bad ? `\n${bad} failing` : '\nall taxonomy checks pass');
process.exit(bad ? 1 : 0);
