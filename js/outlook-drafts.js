import { emailHtmlWithSignature } from './invite-email.js?v=1';

export const OUTLOOK_SCOPE = 'https://graph.microsoft.com/Mail.ReadWrite';
const AUTHORIZE = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const TOKEN = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const GRAPH_MESSAGES = 'https://graph.microsoft.com/v1.0/me/messages';
const GRAPH_SENT_MESSAGES = 'https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/messages';
const INVITE_HEADER = 'x-ajiwai-invite-code';

// An ordinary Exchange id is tied to the folder its message sits in, so sending
// a draft — which moves it to Sent Items — leaves the recorded id pointing at
// nothing. That makes "sent" and "deleted" indistinguishable, both simply gone.
// Asking for an immutable id keeps it stable across the move, so a draft can
// still be found after it is sent and isDraft can answer which happened.
//
// Only ids minted under this header are immutable; ones recorded before it stay
// folder-bound and keep their old behaviour until the draft is rewritten.
export const IMMUTABLE_ID = { prefer: 'IdType="ImmutableId"' };

const bytesToBase64Url = (bytes) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};

export function randomUrlToken(byteLength = 32, cryptoImpl = crypto) {
  const bytes = new Uint8Array(byteLength);
  cryptoImpl.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function outlookPkce(cryptoImpl = crypto) {
  const verifier = randomUrlToken(48, cryptoImpl);
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: bytesToBase64Url(new Uint8Array(digest)) };
}

export function outlookAuthorizeUrl({ clientId, redirectUri, challenge, state }) {
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: OUTLOOK_SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    prompt: 'select_account',
  });
  return url.toString();
}

export async function exchangeOutlookCode({
  clientId, redirectUri, code, verifier, fetchImpl = fetch,
}) {
  const response = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      scope: OUTLOOK_SCOPE,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Outlook connection failed');
  }
  // Return only the short-lived access token. The caller keeps it in a local
  // variable for this batch; refresh tokens are neither requested nor retained.
  return { accessToken: data.access_token, expiresIn: Number(data.expires_in) || 0 };
}

export function outlookDraftPayload({ to, subject, body, inviteCode }) {
  return {
    subject: String(subject || ''),
    body: { contentType: 'HTML', content: emailHtmlWithSignature(body) },
    toRecipients: [{ emailAddress: { address: String(to || '').trim().toLowerCase() } }],
    internetMessageHeaders: [{ name: INVITE_HEADER, value: String(inviteCode || '') }],
  };
}

// A draft id should survive sending when it was created as immutable, but some
// Outlook clients/accounts still leave the saved id unresolved after the move.
// Every Ajiwai draft already carries its invite code in an Internet header, so
// one bounded Sent Items scan can recover those messages without guessing from
// a subject line or recipient address.
export async function outlookSentInvites({
  accessToken, inviteCodes = [], fetchImpl = fetch, maxPages = 5,
}) {
  if (!accessToken) throw new Error('connect Outlook first');
  const wanted = new Set(inviteCodes.map((code) => String(code || '').trim().toUpperCase()).filter(Boolean));
  const found = new Map();
  if (!wanted.size) return found;
  const query = new URLSearchParams({
    '$top': '100',
    '$orderby': 'sentDateTime desc',
    '$select': 'id,sentDateTime,internetMessageHeaders',
  });
  let url = `${GRAPH_SENT_MESSAGES}?${query}`;
  for (let page = 0; page < maxPages && url && found.size < wanted.size; page++) {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${accessToken}`, prefer: IMMUTABLE_ID.prefer },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.error?.message || `Outlook refused the Sent Items lookup (${response.status})`);
    for (const message of data.value || []) {
      const header = (message.internetMessageHeaders || []).find((item) =>
        String(item?.name || '').toLowerCase() === INVITE_HEADER);
      const code = String(header?.value || '').trim().toUpperCase();
      if (wanted.has(code) && !found.has(code)) found.set(code, message.sentDateTime || '');
    }
    url = typeof data['@odata.nextLink'] === 'string' ? data['@odata.nextLink'] : '';
  }
  return found;
}

// A stored draft id stops resolving the moment the message leaves the Drafts
// folder — sending it moves it to Sent Items, and an Exchange id is tied to the
// folder, so what comes back is "The specified object was not found in the
// store". Deleting the draft by hand looks identical. Neither is an error worth
// showing: the message is simply not where it was, and the answer is to write a
// new draft rather than to keep trying to patch a message that is gone.
export function outlookItemMissing(status, data) {
  if (status === 404) return true;
  const code = String(data?.error?.code || '');
  const message = String(data?.error?.message || '');
  return /ErrorItemNotFound|ItemNotFound|ErrorInvalidIdMalformed/i.test(code)
    || /not found in the store|failed to get the correct properties/i.test(message);
}

// What Outlook currently holds for a draft we created: still a draft, already
// sent, or gone. isDraft flips to false the moment it is sent, which is the
// only reliable signal available — the id alone cannot tell sent from deleted.
export async function outlookDraftStatus({ accessToken, draftId, fetchImpl = fetch }) {
  if (!accessToken) throw new Error('connect Outlook first');
  if (!draftId) return { state: 'none' };
  const url = `${GRAPH_MESSAGES}/${encodeURIComponent(draftId)}`
    + '?$select=id,isDraft,sentDateTime,subject';
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${accessToken}`, prefer: IMMUTABLE_ID.prefer },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (outlookItemMissing(response.status, data)) return { state: 'missing' };
    throw new Error(data?.error?.message || `Outlook refused the lookup (${response.status})`);
  }
  return {
    state: data.isDraft === false ? 'sent' : 'draft',
    sentAt: data.sentDateTime || '',
    id: data.id || draftId,
  };
}

export async function createOrUpdateOutlookDraft({
  accessToken, draftId = '', message, inviteCode, fetchImpl = fetch,
}) {
  if (!accessToken) throw new Error('connect Outlook first');
  const updating = !!draftId;
  const url = updating ? `${GRAPH_MESSAGES}/${encodeURIComponent(draftId)}` : GRAPH_MESSAGES;
  const payload = outlookDraftPayload({ ...message, inviteCode });
  // Microsoft accepts custom Internet headers only when a message is created;
  // the property is read-only on PATCH. The original header remains in place.
  if (updating) delete payload.internetMessageHeaders;
  const response = await fetchImpl(url, {
    method: updating ? 'PATCH' : 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      prefer: IMMUTABLE_ID.prefer,
    },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // The draft we meant to update is not there any more. Write a fresh one and
    // hand back its id, rather than reporting a failure the person cannot act on.
    if (updating && outlookItemMissing(response.status, data)) {
      return createOrUpdateOutlookDraft({
        accessToken, draftId: '', message, inviteCode, fetchImpl,
      }).then((made) => ({ ...made, replaced: true }));
    }
    throw new Error(data?.error?.message || `Outlook refused the draft (${response.status})`);
  }
  return { id: data.id || draftId, updated: updating };
}

export async function connectOutlook({
  clientId,
  redirectUri,
  cryptoImpl = crypto,
  windowImpl = window,
  fetchImpl = fetch,
  timeoutMs = 120000,
}) {
  if (!clientId) throw new Error('Outlook is not configured yet');
  const pkce = await outlookPkce(cryptoImpl);
  const state = randomUrlToken(24, cryptoImpl);
  const popup = windowImpl.open(outlookAuthorizeUrl({
    clientId, redirectUri, challenge: pkce.challenge, state,
  }), 'ajiwai-outlook', 'popup,width=620,height=760');
  if (!popup) throw new Error('allow the Outlook sign-in popup and try again');

  const code = await new Promise((resolve, reject) => {
    let timer;
    const done = (error, value) => {
      windowImpl.removeEventListener('message', onMessage);
      clearTimeout(timer);
      if (error) reject(error); else resolve(value);
    };
    const onMessage = (event) => {
      if (event.origin !== new URL(redirectUri).origin) return;
      if (event.data?.type !== 'ajiwai-outlook-code') return;
      if (event.data.state !== state) return done(new Error('Outlook returned an invalid state'));
      if (event.data.error) return done(new Error(event.data.errorDescription || event.data.error));
      if (!event.data.code) return done(new Error('Outlook returned no authorization code'));
      done(null, event.data.code);
    };
    windowImpl.addEventListener('message', onMessage);
    timer = setTimeout(() => done(new Error('Outlook connection timed out')), timeoutMs);
  });

  try { popup.close(); } catch { /* already closed */ }
  return exchangeOutlookCode({
    clientId, redirectUri, code, verifier: pkce.verifier, fetchImpl,
  });
}
