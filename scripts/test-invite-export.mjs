import assert from 'node:assert/strict';
import {
  resendInviteContacts, resendInviteCsv, splitContactName,
} from '../js/invite-export.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}

test('names split into Resend first and last name fields', () => {
  assert.deepEqual(splitContactName('  Vincent   van Gogh '), {
    firstName: 'Vincent', lastName: 'van Gogh',
  });
  assert.deepEqual(splitContactName('Yayoi'), { firstName: 'Yayoi', lastName: '' });
  assert.deepEqual(splitContactName(''), { firstName: '', lastName: '' });
});

test('only open invitations with an email and code become contacts', () => {
  const contacts = resendInviteContacts([
    { state: 'open', name: 'Vincent van Gogh', email: ' VINCENT@EXAMPLE.COM ', code: 'AJW-ONE' },
    { state: 'used', name: 'Used Artist', email: 'used@example.com', code: 'AJW-TWO' },
    { state: 'revoked', name: 'Revoked Artist', email: 'revoked@example.com', code: 'AJW-THREE' },
    { state: 'expired', name: 'Expired Artist', email: 'expired@example.com', code: 'AJW-FOUR' },
    { state: 'open', name: 'No Email', email: '', code: 'AJW-FIVE' },
    { state: 'open', name: 'No Code', email: 'nocode@example.com', code: '' },
  ]);
  assert.deepEqual(contacts, [{
    email: 'vincent@example.com',
    firstName: 'Vincent',
    lastName: 'van Gogh',
    inviteCode: 'AJW-ONE',
  }]);
});

test('duplicate email addresses keep the newest listed open invitation', () => {
  const contacts = resendInviteContacts([
    { state: 'open', name: 'New Code', email: 'artist@example.com', code: 'AJW-NEW' },
    { state: 'open', name: 'Old Code', email: 'ARTIST@example.com', code: 'AJW-OLD' },
  ]);
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].inviteCode, 'AJW-NEW');
});

test('CSV has Resend field names and safely quotes punctuation', () => {
  const csv = resendInviteCsv([
    { state: 'open', name: 'Mika "M." Tanaka', email: 'mika@example.com', code: 'AJW,ONE' },
  ]);
  assert.equal(csv, [
    '"email","first_name","last_name","invite_code"',
    '"mika@example.com","Mika","""M."" Tanaka","AJW,ONE"',
  ].join('\n'));
});

test('an empty export contains only the importable header', () => {
  assert.equal(resendInviteCsv([]), '"email","first_name","last_name","invite_code"');
});

console.log(`\n${passed} invite-export checks passed`);
