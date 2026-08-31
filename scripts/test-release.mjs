import assert from 'node:assert/strict';
import {
  LEDGER_FIRST_VERSION,
  appBundleReference,
  parseDivergence,
  releaseMigrationFiles,
} from './release.mjs';

assert.deepEqual(parseDivergence('0\t3'), { behind: 0, ahead: 3 });
assert.throws(() => parseDivergence('not counts'), /could not read branch divergence/);

assert.equal(LEDGER_FIRST_VERSION, 31);
assert.deepEqual(releaseMigrationFiles([
  'README.md', 'schema_v39.sql', 'schema_v2.sql', 'schema_v31.sql', 'schema_v38.sql',
]), ['schema_v31.sql', 'schema_v38.sql', 'schema_v39.sql']);

assert.equal(
  appBundleReference('<script type="module" src="/js/app.js?v=fc2caf7c"></script>'),
  '/js/app.js?v=fc2caf7c',
);
assert.equal(appBundleReference('<script src="/js/app.js?v=manual"></script>'), '');

console.log('release command safeguards preserved');
