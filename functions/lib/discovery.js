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
  function basedInCountry(code) {
    const entry = COUNTRIES.find((item) => item.code === code);
    if (!entry) throw new Error('Unknown country');
    const aliases = ({ US: ['USA', 'United States of America'], GB: ['UK', 'Great Britain'] })[code] || [];
    const names = [...new Set([entry.code, entry.name, ...aliases].map((value) => value.toLowerCase()))];
    where.push(`lower(trim(u.country)) IN (${names.map(() => '?').join(',')})`);
    args.push(...names);
  }
  const community = params.get('community') || '';
  if (community) {
    const filter = COMMUNITY_FILTERS.find((item) => item.key === community);
    if (!filter) throw new Error('Unknown community filter');
    if (filter.location) {
      basedInCountry(filter.location.country);
      // Match the same public-city boundary as artistCard. A country-only
      // profile must not disclose its hidden city through inclusion in a group.
      where.push('COALESCE(u.show_city, 1) != 0');
      const cities = filter.location.cities.flatMap((city) =>
        ['', ', NY', ', New York', ',NY', ',New York'].map((suffix) => (city + suffix).toLowerCase()));
      where.push('lower(trim(u.city)) IN (SELECT value FROM json_each(?))');
      args.push(JSON.stringify(cities));
    } else {
      const fields = [filter.field, filter.alternate].filter(Boolean);
      where.push(`(${fields.map((field) => {
        args.push(filter.value);
        return `(json_extract(${identity}, '$.${field}.vis') = 'show'
          AND json_type(${identity}, '$.${field}.values') = 'array'
          AND EXISTS (SELECT 1 FROM json_each(${identity}, '$.${field}.values')
            WHERE type = 'text' AND value = ?))`;
      }).join(' OR ')})`);
    }
  }
  const stage = params.get('stage') || '';
  if (stage) {
    if (!CAREER_FILTERS.includes(stage)) throw new Error('Unknown career stage');
    where.push(`(json_type(${pub}, '$.practice') IS NULL OR COALESCE(json_extract(${pub}, '$.practice'), 0) != 0)`);
    where.push(`json_extract(${safeJson('u.practice')}, '$.stage') = ?`);
    args.push(stage);
  }
  const country = params.get('country') || '';
  if (country) {
    // Legacy text input and the newer dropdown both describe where an artist
    // is based. Country is already public; this never searches hidden city.
    basedInCountry(country);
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
    const price = params.get('price');
    if (price) {
      if (!['0-100', '100-500', '500-2000', '2000-999999'].includes(price)) throw new Error('Unknown price range');
      where.push('COALESCE(a.price_cents, 0) BETWEEN ? AND ?');
      args.push(...price.split('-').map((value) => Number(value) * 100));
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
