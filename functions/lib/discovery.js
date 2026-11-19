import { COMMUNITY_FILTERS, CAREER_FILTERS } from '../../js/discovery-filters.js';
import { COUNTRIES, MEDIUM_GROUPS } from '../../js/art-taxonomy.js';

const safeJson = (column) => `(CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END)`;
const identity = safeJson('u.identity');
const pub = safeJson('u.pub_sections');
export const DISCOVERY_PAGE_SIZE = 24;

// All fragments come from this module's constants, all user values are bound.
// These predicates run BEFORE LIMIT, on both public discovery endpoints.
export function discoveryQuery(params, { artwork = false } = {}) {
  const where = ["u.roles LIKE '%artist%'", 'u.public_profile != 0'];
  const args = [];
  // Every discovery control is a checklist: within one control the ticked
  // values are alternatives (OR); separate controls still intersect (AND).
  // An absent parameter means "everything", so a single value behaves exactly
  // as it did when these were single selects.
  const many = (key, limit) => {
    const values = [...new Set(params.getAll(key).filter(Boolean))];
    if (values.length > limit) throw new Error(`Too many ${key} values`);
    return values;
  };
  function countryNames(code) {
    const entry = COUNTRIES.find((item) => item.code === code);
    if (!entry) throw new Error('Unknown country');
    const aliases = ({ US: ['USA', 'United States of America'], GB: ['UK', 'Great Britain'] })[code] || [];
    return [...new Set([entry.code, entry.name, ...aliases].map((value) => value.toLowerCase()))];
  }
  const basedIn = 'lower(trim(u.country)) IN (SELECT value FROM json_each(?))';
  const communities = many('community', COMMUNITY_FILTERS.length).map((key) => {
    const filter = COMMUNITY_FILTERS.find((item) => item.key === key);
    if (!filter) throw new Error('Unknown community filter');
    return filter;
  });
  if (communities.length) {
    where.push(`(${communities.map((filter) => {
      if (filter.location) {
        // Match the same public-city boundary as artistCard. A country-only
        // profile must not disclose its hidden city through inclusion in a group.
        const cities = filter.location.cities.flatMap((city) =>
          ['', ', NY', ', New York', ',NY', ',New York'].map((suffix) => (city + suffix).toLowerCase()));
        args.push(JSON.stringify(countryNames(filter.location.country)), JSON.stringify(cities));
        return `(${basedIn} AND COALESCE(u.show_city, 1) != 0
          AND lower(trim(u.city)) IN (SELECT value FROM json_each(?)))`;
      }
      const fields = [filter.field, filter.alternate].filter(Boolean);
      return `(${fields.map((field) => {
        args.push(filter.value);
        return `(json_extract(${identity}, '$.${field}.vis') = 'show'
          AND json_type(${identity}, '$.${field}.values') = 'array'
          AND EXISTS (SELECT 1 FROM json_each(${identity}, '$.${field}.values')
            WHERE type = 'text' AND value = ?))`;
      }).join(' OR ')})`;
    }).join(' OR ')})`);
  }
  const stages = many('stage', CAREER_FILTERS.length);
  if (stages.length) {
    if (stages.some((stage) => !CAREER_FILTERS.includes(stage))) throw new Error('Unknown career stage');
    where.push(`(json_type(${pub}, '$.practice') IS NULL OR COALESCE(json_extract(${pub}, '$.practice'), 0) != 0)`);
    where.push(`json_extract(${safeJson('u.practice')}, '$.stage') IN (SELECT value FROM json_each(?))`);
    args.push(JSON.stringify(stages));
  }
  const countries = many('country', COUNTRIES.length);
  if (countries.length) {
    // Legacy text input and the newer checklist both describe where an artist
    // is based. Country is already public; this never searches hidden city.
    where.push(basedIn);
    args.push(JSON.stringify([...new Set(countries.flatMap(countryNames))]));
  }
  const page = Number(params.get('page') || 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) throw new Error('Invalid page');

  if (artwork) {
    where.push("a.status = 'live'", "COALESCE(a.provenance, 'artist') = 'artist'");
    const meta = "COALESCE(a.medium, '') || ' ' || COALESCE(a.styles, '') || ' ' || COALESCE(a.tags, '')";
    const text = `COALESCE(a.title, '') || ' ' || COALESCE(NULLIF(u.artist_display, ''), u.name, '') || ' ' || ${meta} || ' ' || COALESCE(a.description, '')`;
    const query = params.get('search') || '';
    if (query.length > 300) throw new Error('Search is too long');
    for (const token of query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
      where.push(`instr(lower(${text}), ?) > 0`); args.push(token);
    }
    const medium = params.getAll('medium');
    if (medium.length > 100) throw new Error('Too many mediums');
    const words = medium.flatMap((value) => {
      if (value.startsWith('g:')) {
        const group = MEDIUM_GROUPS.find((g) => g.label === value.slice(2));
        if (!group) throw new Error('Unknown medium group');
        return [...group.match, ...group.items];
      }
      if (!MEDIUM_GROUPS.some((g) => g.items.includes(value))) throw new Error('Unknown medium');
      return [value];
    });
    if (words.length) {
      where.push(`EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(${meta}), value) > 0)`);
      args.push(JSON.stringify(words.map((word) => word.toLowerCase())));
    }
    const ranges = ['0-100', '100-500', '500-2000', '2000-999999'];
    const prices = many('price', ranges.length);
    if (prices.length) {
      if (prices.some((price) => !ranges.includes(price))) throw new Error('Unknown price range');
      where.push(`(${prices.map(() => 'COALESCE(a.price_cents, 0) BETWEEN ? AND ?').join(' OR ')})`);
      for (const price of prices) args.push(...price.split('-').map((value) => Number(value) * 100));
    }
    const tag = params.get('tag');
    if (tag) {
      if (tag.length > 200) throw new Error('Tag is too long');
      where.push(`EXISTS (SELECT 1 FROM json_each(${safeJson('a.tags')}) WHERE type = 'text' AND lower(value) = ?)`);
      args.push(tag.toLowerCase());
    }
    // IDs are a subset of PUBLIC work, not an authorization mechanism. This
    // lets demo and signed-in saved/picked lists compose with these filters.
    if (params.has('ids')) {
      const ids = JSON.parse(params.get('ids'));
      if (!Array.isArray(ids) || ids.length > 2000 || ids.some((id) => typeof id !== 'string' || id.length > 100)) throw new Error('Invalid saved list');
      where.push('a.id IN (SELECT value FROM json_each(?))');
      args.push(JSON.stringify(ids));
    }
  }
  return { where: where.join(' AND '), args, page };
}
