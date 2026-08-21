import { json } from '../../lib/session.js';

export async function onRequestPost() {
  return json({ ok: true }, 200,
    { 'set-cookie': 'ajw_sess=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
}
