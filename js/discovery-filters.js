// Identity groups require explicit self-identification. Place-based groups use
// only public profile locations. Never infer either from names, images or bios.
// Shared by UI and API.
export const COMMUNITY_FILTERS = [
  { key: 'new-york', label: 'New York–based artists', location: { country: 'US',
    cities: ['New York', 'New York City', 'NYC', 'Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'The Bronx', 'Staten Island'] } },
  { key: 'black', label: 'Black artists', field: 'ethnicity', value: 'Black or African descent' },
  { key: 'lgbtq', label: 'LGBTQ+ artists', field: 'communities', value: 'LGBTQ+' },
  { key: 'indigenous', label: 'Indigenous artists', field: 'communities', value: 'Indigenous', alternate: 'ethnicity' },
  { key: 'east-asian', label: 'East Asian artists', field: 'ethnicity', value: 'East Asian' },
  { key: 'south-asian', label: 'South Asian artists', field: 'ethnicity', value: 'South Asian' },
  { key: 'southeast-asian', label: 'Southeast Asian artists', field: 'ethnicity', value: 'Southeast Asian' },
  { key: 'mena', label: 'Middle Eastern or North African artists', field: 'ethnicity', value: 'Middle Eastern or North African' },
  { key: 'latino', label: 'Latino/a/e or Hispanic artists', field: 'ethnicity', value: 'Latino/a/e or Hispanic' },
  { key: 'pacific', label: 'Pacific Islander artists', field: 'ethnicity', value: 'Pacific Islander' },
  { key: 'multiracial', label: 'Multiracial or multiethnic artists', field: 'ethnicity', value: 'Multiracial or multiethnic' },
  { key: 'disabled', label: 'Disabled or chronically ill artists', field: 'communities', value: 'Disabled or chronically ill' },
  { key: 'neurodivergent', label: 'Neurodivergent artists', field: 'communities', value: 'Neurodivergent' },
  { key: 'immigrant', label: 'Immigrant artists', field: 'communities', value: 'Immigrant' },
  { key: 'first-generation', label: 'First-generation artists', field: 'communities', value: 'First-generation' },
  { key: 'diaspora', label: 'Refugee or diaspora artists', field: 'communities', value: 'Refugee or diaspora' },
];

export const CAREER_FILTERS = [
  'Student', 'Recent graduate', 'Emerging', 'Mid-career', 'Established', 'Returning to practice',
];
