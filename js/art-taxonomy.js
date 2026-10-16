// The vocabulary an artist picks from when listing a piece, and the controls
// that offer it. Shared by the upload studio, the bulk uploader and the Explore
// filter, so a medium chosen on one screen is the same string the filter looks
// for on another. That is the whole point of the file: free text cannot be
// filtered, because "Oil", "oil paint" and "oils" never match each other.
//
// Every list keeps an Other escape hatch. Nobody should be unable to list real
// work because a taxonomy was too tidy, so Other reveals a free-text box and
// stores exactly what was typed.

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const OTHER = 'Other';

// `match` is what the Explore filter searches for when the whole group is
// picked, and it has to cope with catalogue text written by museums as well as
// by artists ("Oil on canvas", "Woodblock print; ink and colour on paper").
export const MEDIUM_GROUPS = [
  {
    label: 'Painting',
    match: ['paint', 'oil', 'acrylic', 'watercolour', 'watercolor', 'gouache', 'tempera',
      'encaustic', 'fresco', 'enamel'],
    items: ['Oil', 'Acrylic', 'Watercolour', 'Gouache', 'Tempera', 'Encaustic', 'Enamel',
      'Spray paint', 'Airbrush'],
  },
  {
    label: 'Drawing',
    match: ['draw', 'pencil', 'graphite', 'charcoal', 'pastel', 'ink', 'crayon', 'conte'],
    items: ['Graphite', 'Coloured pencil', 'Charcoal', 'Pastel', 'Oil pastel', 'Ink',
      'Pen and ink', 'Marker', 'Conté', 'Silverpoint'],
  },
  {
    label: 'Printmaking',
    match: ['print', 'lithograph', 'etching', 'engraving', 'woodcut', 'woodblock', 'linocut',
      'screenprint', 'serigraph', 'monotype', 'risograph', 'giclee', 'giclée'],
    items: ['Screen print', 'Lithograph', 'Etching', 'Engraving', 'Drypoint', 'Woodcut',
      'Linocut', 'Monotype', 'Risograph', 'Letterpress', 'Giclée print'],
  },
  {
    label: 'Photography',
    match: ['photo', 'gelatin', 'silver print', 'cyanotype', 'polaroid', 'daguerreotype'],
    items: ['Photography', 'Film photography', 'Darkroom print', 'Cyanotype', 'Polaroid',
      'Photogram'],
  },
  {
    label: 'Mixed and collage',
    match: ['mixed media', 'collage', 'assemblage', 'found', 'decoupage'],
    items: ['Mixed media', 'Collage', 'Assemblage', 'Found materials', 'Paper cut'],
  },
  {
    label: 'Digital',
    match: ['digital', 'vector', 'photomontage', 'render'],
    items: ['Digital painting', 'Digital illustration', 'Vector', 'Photomontage', '3D render'],
  },
  {
    label: 'Textile and fibre',
    match: ['textile', 'embroider', 'weav', 'tapestry', 'quilt', 'batik', 'fibre', 'fiber',
      'stitch', 'felt'],
    items: ['Textile', 'Embroidery', 'Weaving', 'Tapestry', 'Quilting', 'Batik', 'Felt',
      'Punch needle'],
  },
  {
    label: 'Relief and object',
    match: ['sculpt', 'ceramic', 'relief', 'carv', 'metal', 'plaster', 'resin', 'glass',
      'mosaic', 'wood'],
    items: ['Relief', 'Ceramic', 'Wood carving', 'Metalwork', 'Plaster', 'Resin', 'Glass',
      'Mosaic'],
  },
  {
    label: 'Lettering and other',
    match: ['calligraph', 'letter', 'gild', 'icon', 'graffiti', 'street'],
    items: ['Calligraphy', 'Lettering', 'Gilding', 'Icon painting', 'Street art'],
  },
];

export const SURFACE_GROUPS = [
  {
    label: 'Canvas',
    items: ['Stretched canvas', 'Canvas board', 'Unstretched canvas', 'Linen', 'Jute'],
  },
  {
    label: 'Panel and board',
    items: ['Wood panel', 'Cradled panel', 'Birch panel', 'Plywood', 'MDF board', 'Masonite',
      'Illustration board', 'Mount board', 'Card'],
  },
  {
    label: 'Paper',
    items: ['Paper', 'Watercolour paper', 'Cotton rag paper', 'Bristol board', 'Handmade paper',
      'Rice paper', 'Washi', 'Archival inkjet paper', 'Newsprint'],
  },
  {
    label: 'Fabric',
    items: ['Cotton', 'Silk', 'Wool', 'Felt', 'Denim', 'Hessian'],
  },
  {
    label: 'Hard surfaces',
    items: ['Wood', 'Metal', 'Aluminium composite', 'Copper', 'Glass', 'Acrylic sheet',
      'Ceramic', 'Stone', 'Concrete', 'Vellum'],
  },
];

const flat = (groups) => groups.flatMap((g) => g.items);
export const MEDIUMS = flat(MEDIUM_GROUPS);
export const SURFACES = flat(SURFACE_GROUPS);

// ------------------------------------------------------- select with Other --

const known = (groups, value) => {
  const v = String(value ?? '').trim().toLowerCase();
  return flat(groups).find((i) => i.toLowerCase() === v) || '';
};

/**
 * A grouped <select> plus the free-text box Other reveals. Both carry ids
 * derived from `id`, which is what wireSelectOther and readSelectOther expect.
 */
export function selectOtherHtml({ id, groups, value = '', placeholder = '', otherLabel = '' }) {
  const hit = known(groups, value);
  const isOther = !!value && !hit;
  const opts = groups.map((g) => `<optgroup label="${esc(g.label)}">${g.items
    .map((i) => `<option value="${esc(i)}"${hit === i ? ' selected' : ''}>${esc(i)}</option>`)
    .join('')}</optgroup>`).join('');
  return `<select id="${esc(id)}-sel" class="tx-sel">
      <option value=""${!value ? ' selected' : ''}>${esc(placeholder || 'choose one')}</option>
      ${opts}
      <option value="${OTHER}"${isOther ? ' selected' : ''}>${esc(otherLabel || 'Other (type it)')}</option>
    </select>
    <input id="${esc(id)}-other" class="tx-other" maxlength="80" ${isOther ? '' : 'hidden'}
      value="${esc(isOther ? value : '')}" placeholder="describe it">`;
}

export function wireSelectOther(id, onChange) {
  const sel = document.getElementById(`${id}-sel`);
  const other = document.getElementById(`${id}-other`);
  if (!sel || !other) return;
  sel.addEventListener('change', () => {
    other.hidden = sel.value !== OTHER;
    if (!other.hidden) other.focus();
    onChange?.(readSelectOther(id));
  });
  other.addEventListener('input', () => onChange?.(readSelectOther(id)));
}

export function readSelectOther(id) {
  const sel = document.getElementById(`${id}-sel`);
  const other = document.getElementById(`${id}-other`);
  if (!sel) return '';
  return sel.value === OTHER ? (other?.value || '').trim().slice(0, 80) : sel.value;
}

// ---------------------------------------------------------------- location --

// ISO 3166-1 alpha-2. Names come from Intl so they stay correct and consistent
// without 250 hand-typed strings, and are asked for in English on purpose: the
// composed string is stored and shown to buyers, so it must not shift with
// whatever locale the artist happens to be browsing in.
const COUNTRY_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ', 'BA',
  'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS', 'BT',
  'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN', 'CO', 'CR',
  'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE', 'EG', 'EH',
  'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF', 'GG', 'GH',
  'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GT', 'GU', 'GW', 'GY', 'HK', 'HN', 'HR', 'HT', 'HU',
  'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG',
  'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS',
  'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO',
  'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG',
  'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM',
  'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE',
  'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ',
  'TC', 'TD', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA',
  'UG', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA',
  'ZM', 'ZW',
];

const FALLBACK_NAMES = {
  US: 'United States', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia', FR: 'France',
  DE: 'Germany', ES: 'Spain', IT: 'Italy', PT: 'Portugal', NL: 'Netherlands', JP: 'Japan',
};

function countryName(code) {
  try {
    const n = new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
    if (n && n !== code) return n;
  } catch { /* older browser: the short list below still covers the common cases */ }
  return FALLBACK_NAMES[code] || code;
}

export const COUNTRIES = COUNTRY_CODES
  .map((code) => ({ code, name: countryName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));

// Only the countries whose postal address genuinely needs a state or province.
// Everywhere else, city plus country is the whole address a buyer needs.
export const SUBDIVISIONS = {
  US: {
    label: 'State',
    items: [['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'],
      ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
      ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'],
      ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'],
      ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'],
      ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'],
      ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'],
      ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'],
      ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'],
      ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['PR', 'Puerto Rico'], ['RI', 'Rhode Island'],
      ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'],
      ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
      ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming']],
  },
  CA: {
    label: 'Province',
    items: [['AB', 'Alberta'], ['BC', 'British Columbia'], ['MB', 'Manitoba'],
      ['NB', 'New Brunswick'], ['NL', 'Newfoundland and Labrador'], ['NS', 'Nova Scotia'],
      ['NT', 'Northwest Territories'], ['NU', 'Nunavut'], ['ON', 'Ontario'],
      ['PE', 'Prince Edward Island'], ['QC', 'Quebec'], ['SK', 'Saskatchewan'], ['YT', 'Yukon']],
  },
  AU: {
    label: 'State',
    items: [['ACT', 'Australian Capital Territory'], ['NSW', 'New South Wales'],
      ['NT', 'Northern Territory'], ['QLD', 'Queensland'], ['SA', 'South Australia'],
      ['TAS', 'Tasmania'], ['VIC', 'Victoria'], ['WA', 'Western Australia']],
  },
};

// Cities worth offering as a list, keyed by "<country code>-<subdivision>"
// where a country has subdivisions and by country code everywhere else. Pipe
// separated to keep the table legible and the download small.
//
// This is deliberately the major cities and the places artists actually work
// from, not a gazetteer: a complete city list is megabytes, and the Other box
// below the select covers every town that is not here. Names are the English
// forms with their proper diacritics, because the picked value is stored and
// shown to buyers.
const CITY_TABLE = {
  'US-AL': 'Birmingham|Montgomery|Huntsville|Mobile|Tuscaloosa',
  'US-AK': 'Anchorage|Fairbanks|Juneau|Sitka',
  'US-AZ': 'Phoenix|Tucson|Mesa|Scottsdale|Tempe|Flagstaff|Sedona',
  'US-AR': 'Little Rock|Fayetteville|Fort Smith|Bentonville|Hot Springs',
  'US-CA': 'Los Angeles|San Francisco|San Diego|San Jose|Oakland|Sacramento|Long Beach|Berkeley|Santa Monica|Pasadena|Santa Barbara|Palm Springs|Joshua Tree|Ojai|Fresno|Santa Cruz',
  'US-CO': 'Denver|Colorado Springs|Boulder|Fort Collins|Aurora|Aspen|Durango',
  'US-CT': 'Bridgeport|New Haven|Hartford|Stamford|Norwalk|New London',
  'US-DE': 'Wilmington|Dover|Newark|Rehoboth Beach',
  'US-DC': 'Washington',
  'US-FL': 'Miami|Miami Beach|Orlando|Tampa|Jacksonville|St. Petersburg|Sarasota|Fort Lauderdale|Naples|Key West|Tallahassee',
  'US-GA': 'Atlanta|Savannah|Augusta|Athens|Columbus|Macon',
  'US-HI': 'Honolulu|Hilo|Kailua-Kona|Lahaina',
  'US-ID': 'Boise|Idaho Falls|Coeur d’Alene|Ketchum|Sandpoint',
  'US-IL': 'Chicago|Evanston|Oak Park|Springfield|Peoria|Rockford',
  'US-IN': 'Indianapolis|Bloomington|Fort Wayne|South Bend|Columbus',
  'US-IA': 'Des Moines|Iowa City|Cedar Rapids|Davenport|Dubuque',
  'US-KS': 'Wichita|Kansas City|Lawrence|Topeka|Overland Park',
  'US-KY': 'Louisville|Lexington|Bowling Green|Covington|Berea',
  'US-LA': 'New Orleans|Baton Rouge|Lafayette|Shreveport|Natchitoches',
  'US-ME': 'Portland|Bangor|Rockland|Bar Harbor|Brunswick|Belfast',
  'US-MD': 'Baltimore|Annapolis|Frederick|Silver Spring|Bethesda',
  'US-MA': 'Boston|Cambridge|Somerville|Worcester|Provincetown|Northampton|Salem|Great Barrington|Gloucester',
  'US-MI': 'Detroit|Ann Arbor|Grand Rapids|Lansing|Traverse City|Kalamazoo|Saugatuck',
  'US-MN': 'Minneapolis|Saint Paul|Duluth|Rochester|Stillwater',
  'US-MS': 'Jackson|Biloxi|Oxford|Hattiesburg|Ocean Springs',
  'US-MO': 'St. Louis|Kansas City|Springfield|Columbia|Saint Charles',
  'US-MT': 'Billings|Missoula|Bozeman|Livingston|Helena|Whitefish',
  'US-NE': 'Omaha|Lincoln|Grand Island',
  'US-NV': 'Las Vegas|Reno|Henderson|Carson City',
  'US-NH': 'Manchester|Portsmouth|Concord|Keene|Peterborough',
  'US-NJ': 'Newark|Jersey City|Hoboken|Princeton|Asbury Park|Montclair|Cape May',
  'US-NM': 'Santa Fe|Albuquerque|Taos|Las Cruces|Silver City|Truth or Consequences',
  'US-NY': 'New York|Brooklyn|Queens|Bronx|Buffalo|Rochester|Syracuse|Albany|Hudson|Beacon|Kingston|Woodstock|Ithaca|Saratoga Springs|Yonkers|Sag Harbor',
  'US-NC': 'Charlotte|Raleigh|Durham|Asheville|Greensboro|Winston-Salem|Wilmington|Chapel Hill',
  'US-ND': 'Fargo|Bismarck|Grand Forks|Minot',
  'US-OH': 'Columbus|Cleveland|Cincinnati|Akron|Dayton|Toledo|Yellow Springs|Athens',
  'US-OK': 'Oklahoma City|Tulsa|Norman|Stillwater',
  'US-OR': 'Portland|Eugene|Bend|Salem|Ashland|Astoria|Hood River',
  'US-PA': 'Philadelphia|Pittsburgh|Lancaster|Harrisburg|Allentown|Bethlehem|Erie|New Hope',
  'US-PR': 'San Juan|Ponce|Mayagüez|Rincón',
  'US-RI': 'Providence|Newport|Pawtucket|Warwick',
  'US-SC': 'Charleston|Columbia|Greenville|Beaufort|Myrtle Beach',
  'US-SD': 'Sioux Falls|Rapid City|Custer',
  'US-TN': 'Nashville|Memphis|Knoxville|Chattanooga|Gatlinburg',
  'US-TX': 'Austin|Houston|Dallas|San Antonio|Fort Worth|El Paso|Marfa|Galveston|Lubbock|Corpus Christi',
  'US-UT': 'Salt Lake City|Provo|Park City|Moab|Ogden|Springdale',
  'US-VT': 'Burlington|Montpelier|Brattleboro|Bennington|Manchester',
  'US-VA': 'Richmond|Norfolk|Virginia Beach|Charlottesville|Alexandria|Arlington|Roanoke|Staunton',
  'US-WA': 'Seattle|Tacoma|Spokane|Bellingham|Olympia|Port Townsend|Walla Walla|Vashon',
  'US-WV': 'Charleston|Morgantown|Huntington|Lewisburg',
  'US-WI': 'Milwaukee|Madison|Green Bay|Sheboygan|Eau Claire|Mineral Point',
  'US-WY': 'Cheyenne|Jackson|Casper|Laramie|Sheridan',

  'CA-AB': 'Calgary|Edmonton|Banff|Canmore|Lethbridge|Red Deer',
  'CA-BC': 'Vancouver|Victoria|Kelowna|Nanaimo|Nelson|Tofino|Burnaby|Salt Spring Island',
  'CA-MB': 'Winnipeg|Brandon|Steinbach',
  'CA-NB': 'Moncton|Saint John|Fredericton|Sackville',
  'CA-NL': 'St. John’s|Corner Brook|Bonavista',
  'CA-NS': 'Halifax|Lunenburg|Wolfville|Sydney|Mahone Bay',
  'CA-NT': 'Yellowknife|Inuvik',
  'CA-NU': 'Iqaluit|Cape Dorset',
  'CA-ON': 'Toronto|Ottawa|Hamilton|London|Kingston|Guelph|Kitchener|Windsor|Stratford|Thunder Bay|Prince Edward County',
  'CA-PE': 'Charlottetown|Summerside',
  'CA-QC': 'Montreal|Quebec City|Gatineau|Sherbrooke|Trois-Rivières|Baie-Saint-Paul|Val-David',
  'CA-SK': 'Saskatoon|Regina|Prince Albert',
  'CA-YT': 'Whitehorse|Dawson City',

  'AU-ACT': 'Canberra',
  'AU-NSW': 'Sydney|Newcastle|Wollongong|Byron Bay|Bathurst|Bowral',
  'AU-NT': 'Darwin|Alice Springs',
  'AU-QLD': 'Brisbane|Gold Coast|Cairns|Townsville|Noosa|Toowoomba',
  'AU-SA': 'Adelaide|Port Adelaide|Mount Gambier',
  'AU-TAS': 'Hobart|Launceston|Devonport',
  'AU-VIC': 'Melbourne|Geelong|Ballarat|Bendigo|Castlemaine|Daylesford',
  'AU-WA': 'Perth|Fremantle|Broome|Margaret River|Bunbury',

  GB: 'London|Manchester|Birmingham|Glasgow|Edinburgh|Bristol|Leeds|Liverpool|Brighton|Margate|Hastings|Folkestone|St Ives|Cardiff|Belfast|Newcastle upon Tyne|Sheffield|Nottingham|Oxford|Cambridge|Bath|Norwich|Leicester|Aberdeen|Dundee|Swansea|Totnes|Lewes',
  IE: 'Dublin|Cork|Galway|Limerick|Kilkenny|Waterford|Sligo',
  FR: 'Paris|Marseille|Lyon|Toulouse|Bordeaux|Nantes|Lille|Nice|Montpellier|Strasbourg|Rennes|Arles|Aix-en-Provence|Biarritz',
  DE: 'Berlin|Munich|Hamburg|Cologne|Frankfurt|Leipzig|Dresden|Stuttgart|Düsseldorf|Bremen|Hanover|Nuremberg|Kassel',
  ES: 'Madrid|Barcelona|Valencia|Seville|Bilbao|Málaga|Granada|Palma|Zaragoza|San Sebastián',
  PT: 'Lisbon|Porto|Braga|Coimbra|Faro|Funchal|Setúbal|Évora',
  IT: 'Rome|Milan|Florence|Naples|Turin|Venice|Bologna|Palermo|Verona|Genoa|Lecce',
  NL: 'Amsterdam|Rotterdam|The Hague|Utrecht|Eindhoven|Haarlem|Groningen|Maastricht',
  BE: 'Brussels|Antwerp|Ghent|Bruges|Liège|Leuven',
  CH: 'Zurich|Geneva|Basel|Bern|Lausanne|Lugano|Winterthur',
  AT: 'Vienna|Graz|Salzburg|Linz|Innsbruck',
  SE: 'Stockholm|Gothenburg|Malmö|Uppsala|Umeå',
  NO: 'Oslo|Bergen|Trondheim|Stavanger|Tromsø',
  DK: 'Copenhagen|Aarhus|Odense|Aalborg|Skagen',
  FI: 'Helsinki|Espoo|Tampere|Turku|Oulu',
  IS: 'Reykjavík|Akureyri',
  PL: 'Warsaw|Kraków|Łódź|Wrocław|Poznań|Gdańsk|Katowice',
  CZ: 'Prague|Brno|Ostrava|Olomouc|Plzeň',
  SK: 'Bratislava|Košice',
  SI: 'Ljubljana|Maribor',
  HR: 'Zagreb|Split|Rijeka|Dubrovnik',
  HU: 'Budapest|Debrecen|Szeged|Pécs',
  RO: 'Bucharest|Cluj-Napoca|Timișoara|Iași|Brașov',
  BG: 'Sofia|Plovdiv|Varna|Burgas',
  RS: 'Belgrade|Novi Sad|Niš',
  GR: 'Athens|Thessaloniki|Patras|Heraklion|Hydra',
  TR: 'Istanbul|Ankara|Izmir|Antalya|Bursa|Bodrum',
  UA: 'Kyiv|Lviv|Odesa|Kharkiv|Dnipro',
  RU: 'Moscow|Saint Petersburg|Novosibirsk|Yekaterinburg|Kazan',
  EE: 'Tallinn|Tartu',
  LV: 'Riga|Liepāja',
  LT: 'Vilnius|Kaunas',
  JP: 'Tokyo|Osaka|Kyoto|Yokohama|Nagoya|Sapporo|Fukuoka|Kobe|Kanazawa|Naoshima|Nara',
  KR: 'Seoul|Busan|Incheon|Daegu|Gwangju|Jeonju|Jeju',
  CN: 'Beijing|Shanghai|Guangzhou|Shenzhen|Chengdu|Hangzhou|Xi’an|Chongqing|Suzhou',
  TW: 'Taipei|Kaohsiung|Taichung|Tainan|Hsinchu',
  HK: 'Hong Kong|Kowloon',
  SG: 'Singapore',
  MY: 'Kuala Lumpur|George Town|Johor Bahru|Kuching|Ipoh|Penang',
  TH: 'Bangkok|Chiang Mai|Phuket|Pattaya|Chiang Rai',
  VN: 'Ho Chi Minh City|Hanoi|Da Nang|Hue|Hoi An',
  PH: 'Manila|Quezon City|Cebu City|Davao|Baguio',
  ID: 'Jakarta|Denpasar|Ubud|Yogyakarta|Bandung|Surabaya',
  IN: 'Mumbai|Delhi|Bengaluru|Chennai|Kolkata|Hyderabad|Pune|Ahmedabad|Jaipur|Kochi|Varanasi|Panaji|Shantiniketan',
  PK: 'Karachi|Lahore|Islamabad|Rawalpindi|Peshawar',
  BD: 'Dhaka|Chittagong|Sylhet',
  NP: 'Kathmandu|Pokhara|Bhaktapur',
  LK: 'Colombo|Kandy|Galle',
  IL: 'Tel Aviv|Jerusalem|Haifa|Be’er Sheva',
  AE: 'Dubai|Abu Dhabi|Sharjah',
  SA: 'Riyadh|Jeddah|Dammam|AlUla',
  QA: 'Doha',
  KW: 'Kuwait City',
  JO: 'Amman|Irbid',
  LB: 'Beirut|Tripoli',
  EG: 'Cairo|Alexandria|Giza|Luxor|Aswan',
  MA: 'Casablanca|Marrakesh|Rabat|Fez|Tangier|Essaouira|Asilah',
  TN: 'Tunis|Sfax|Sousse|Sidi Bou Said',
  ZA: 'Cape Town|Johannesburg|Durban|Pretoria|Stellenbosch|Port Elizabeth|Knysna',
  NG: 'Lagos|Abuja|Ibadan|Port Harcourt|Benin City',
  KE: 'Nairobi|Mombasa|Kisumu|Nanyuki',
  GH: 'Accra|Kumasi|Cape Coast',
  ET: 'Addis Ababa|Bahir Dar',
  SN: 'Dakar|Saint-Louis',
  TZ: 'Dar es Salaam|Zanzibar City|Arusha',
  UG: 'Kampala|Entebbe',
  CI: 'Abidjan|Yamoussoukro',
  CM: 'Douala|Yaoundé',
  MX: 'Mexico City|Guadalajara|Monterrey|Oaxaca|Puebla|Mérida|San Miguel de Allende|Querétaro|Tijuana|San Cristóbal de las Casas',
  GT: 'Guatemala City|Antigua|Quetzaltenango',
  CR: 'San José|Alajuela|Heredia',
  PA: 'Panama City|Boquete',
  CU: 'Havana|Santiago de Cuba|Trinidad',
  DO: 'Santo Domingo|Santiago|Puerto Plata',
  JM: 'Kingston|Montego Bay',
  TT: 'Port of Spain|San Fernando',
  BR: 'São Paulo|Rio de Janeiro|Brasília|Salvador|Belo Horizonte|Curitiba|Porto Alegre|Recife|Fortaleza|Florianópolis|Paraty',
  AR: 'Buenos Aires|Córdoba|Rosario|Mendoza|La Plata|Salta',
  CL: 'Santiago|Valparaíso|Concepción|Viña del Mar|Puerto Varas',
  CO: 'Bogotá|Medellín|Cali|Cartagena|Barranquilla|Bucaramanga',
  PE: 'Lima|Cusco|Arequipa|Trujillo|Ayacucho',
  UY: 'Montevideo|Punta del Este|Colonia del Sacramento',
  EC: 'Quito|Guayaquil|Cuenca|Otavalo',
  BO: 'La Paz|Santa Cruz de la Sierra|Sucre|Cochabamba',
  PY: 'Asunción|Ciudad del Este',
  VE: 'Caracas|Maracaibo|Valencia|Mérida',
  NZ: 'Auckland|Wellington|Christchurch|Dunedin|Hamilton|Queenstown|Napier|Nelson',
  FJ: 'Suva|Nadi',
};

const countryCode = (name) => COUNTRIES.find((c) => c.name === name)?.code || '';

const cityList = (countryName_, stateCode) => {
  const code = countryCode(countryName_);
  if (!code) return [];
  const raw = (stateCode && CITY_TABLE[`${code}-${stateCode}`]) || CITY_TABLE[code] || '';
  return raw ? raw.split('|') : [];
};

// One string, because that is what the listing stores and what a buyer reads:
// "Brooklyn, NY, United States" or "Lisbon, Portugal".
export function composeLocation({ city, state, country }) {
  return [String(city || '').trim(), state, country].filter(Boolean).join(', ');
}

// Best effort at reading a free-text ship-from back into the three controls, so
// editing an old listing does not silently wipe what the artist already wrote.
// Anything unrecognised stays in the city box rather than being thrown away.
export function parseLocation(raw) {
  const parts = String(raw ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { city: '', state: '', country: '' };
  let country = '';
  const last = parts[parts.length - 1].toLowerCase();
  const hit = COUNTRIES.find((c) => c.name.toLowerCase() === last || c.code.toLowerCase() === last);
  if (hit) { country = hit.name; parts.pop(); }
  let state = '';
  if (parts.length > 1) {
    const code = hit?.code || (country ? '' : 'US');
    const sub = SUBDIVISIONS[code];
    const tail = parts[parts.length - 1].toLowerCase();
    const found = sub?.items.find(([ab, nm]) => ab.toLowerCase() === tail || nm.toLowerCase() === tail);
    if (found) { state = found[0]; parts.pop(); if (!country) country = countryName(code); }
  }
  return { city: parts.join(', '), state, country };
}

const stateOptions = (countryName_, state) => {
  const entry = Object.entries(SUBDIVISIONS)
    .find(([code]) => countryName(code) === countryName_);
  if (!entry) return null;
  const [, sub] = entry;
  return `<option value="">${esc(sub.label.toLowerCase())}</option>${sub.items
    .map(([ab, nm]) => `<option value="${ab}"${state === ab ? ' selected' : ''}>${esc(nm)}</option>`)
    .join('')}`;
};

// The city select, plus the Other row for everywhere the table does not reach.
// `extra` puts places we already know about (the artist's own studio city, say)
// at the top, so the common answer is one tap rather than a hunt.
function cityOptions(country, state, current, extra = [], compact = false) {
  const code = COUNTRIES.find((c) => c.name === country)?.code;
  const listed = compact && SUBDIVISIONS[code]
    ? SUBDIVISIONS[code].items.flatMap(([ab]) => cityList(country, ab).map((c) => `${c}, ${ab}`)).sort()
    : cityList(country, state);
  const near = [...new Set(extra.filter(Boolean))].filter((c) => !listed.includes(c));
  const all = [...near, ...listed];
  const hit = all.find((c) => c.toLowerCase() === String(current || '').trim().toLowerCase()) || '';
  const opt = (c) => `<option value="${esc(c)}"${hit === c ? ' selected' : ''}>${esc(c)}</option>`;
  const isOther = !!current && !hit;
  return {
    isOther,
    html: `<option value=""${!current ? ' selected' : ''}>city</option>`
      + (near.length ? `<optgroup label="yours">${near.map(opt).join('')}</optgroup>` : '')
      + (listed.length ? `<optgroup label="${esc(country || 'cities')}">${listed.map(opt).join('')}</optgroup>` : '')
      + `<option value="${OTHER}"${isOther ? ' selected' : ''}>Other (type it)</option>`,
  };
}

/** Country, then state where the country has them, then city. */
export function locationHtml({ id, value = '', extraCities = [], compact = false }) {
  let { city, state, country } = parseLocation(value);
  if (compact && state) city = [city, state].filter(Boolean).join(', ');
  const states = compact ? null : stateOptions(country, state);
  const cities = cityOptions(country, state, city, extraCities, compact);
  return `<div class="tx-loc" id="${esc(id)}">
      <select id="${esc(id)}-country" class="tx-country" aria-label="Country" autocomplete="country-name">
        <option value="">country</option>
        ${COUNTRIES.map((c) => `<option value="${esc(c.name)}"${c.name === country ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select id="${esc(id)}-state" class="tx-state" aria-label="State or province" ${states ? '' : 'hidden'}>${states || ''}</select>
      <select id="${esc(id)}-city" class="tx-city" aria-label="City" data-compact="${compact}" data-extra="${esc(extraCities.join('|'))}">${cities.html}</select>
      <input id="${esc(id)}-citytext" class="tx-citytext" aria-label="Your city" autocomplete="address-level2" maxlength="80" ${cities.isOther ? '' : 'hidden'}
        value="${esc(cities.isOther ? city : '')}" placeholder="type the city">
    </div>`;
}

export function wireLocation(id, onChange) {
  const country = document.getElementById(`${id}-country`);
  const state = document.getElementById(`${id}-state`);
  const city = document.getElementById(`${id}-city`);
  const cityText = document.getElementById(`${id}-citytext`);
  if (!country || !state || !city) return;
  const extra = (city.dataset.extra || '').split('|').filter(Boolean);
  const compact = city.dataset.compact === 'true';

  const refreshCities = () => {
    const { isOther, html } = cityOptions(country.value, state.hidden ? '' : state.value,
      cityText.hidden ? '' : cityText.value, extra, compact);
    city.innerHTML = html;
    // A country with no cities in the table would leave nothing to choose, so
    // the free-text row opens itself rather than dead-ending.
    const empty = !city.querySelector('optgroup');
    cityText.hidden = !(isOther || empty);
    if (empty) city.value = OTHER;
  };

  country.addEventListener('change', () => {
    const opts = compact ? null : stateOptions(country.value, '');
    if (compact) { cityText.value = ''; cityText.hidden = true; }
    state.innerHTML = opts || '';
    state.hidden = !opts;
    refreshCities();
    onChange?.(readLocation(id));
  });
  state.addEventListener('change', () => { refreshCities(); onChange?.(readLocation(id)); });
  city.addEventListener('change', () => {
    cityText.hidden = city.value !== OTHER;
    if (!cityText.hidden) cityText.focus();
    onChange?.(readLocation(id));
  });
  cityText.addEventListener('input', () => onChange?.(readLocation(id)));
}

export function readLocation(id) {
  const country = document.getElementById(`${id}-country`);
  const state = document.getElementById(`${id}-state`);
  const city = document.getElementById(`${id}-city`);
  const cityText = document.getElementById(`${id}-citytext`);
  const picked = city?.value === OTHER || (city && !city.value && cityText && !cityText.hidden)
    ? (cityText?.value || '').trim()
    : (city?.value || '');
  return composeLocation({
    city: picked,
    state: state && !state.hidden ? state.value : '',
    country: country?.value || '',
  });
}

/**
 * The same three controls read back as parts, for the places that store city and
 * country in their own columns (a user profile) rather than as one line.
 * The state rides along with the city, which is how anyone writes it anyway.
 */
export function readLocationParts(id) {
  const country = document.getElementById(`${id}-country`);
  const state = document.getElementById(`${id}-state`);
  const city = document.getElementById(`${id}-city`);
  const cityText = document.getElementById(`${id}-citytext`);
  const picked = city?.value === OTHER || (city && !city.value && cityText && !cityText.hidden)
    ? (cityText?.value || '').trim()
    : (city?.value || '');
  const st = state && !state.hidden ? state.value : '';
  return {
    city: [picked, st].filter(Boolean).join(', '),
    state: st,
    country: country?.value || '',
  };
}

// ------------------------------------------------------------------ filter --

// Explore's medium dropdown: whole groups first ("any painting"), then every
// specific medium under its group heading.
export function mediumFilterOptions(selected = '') {
  const opt = (v, t) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(t)}</option>`;
  return `${opt('', 'any medium')}${MEDIUM_GROUPS.map((g) => `<optgroup label="${esc(g.label)}">${
    opt(`g:${g.label}`, `any ${g.label.toLowerCase()}`)
  }${g.items.map((i) => opt(i, i)).join('')}</optgroup>`).join('')}`;
}

/** Does one item's medium and style text satisfy the picked filter value? */
export function mediumMatches(filterValue, text) {
  if (!filterValue) return true;
  const hay = String(text || '').toLowerCase();
  if (filterValue.startsWith('g:')) {
    const group = MEDIUM_GROUPS.find((g) => g.label === filterValue.slice(2));
    if (!group) return true;
    return group.match.some((k) => hay.includes(k))
      || group.items.some((i) => hay.includes(i.toLowerCase()));
  }
  return hay.includes(filterValue.toLowerCase());
}
