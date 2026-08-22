import { json } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';

// Track and playlist search for the room editor's listening line, through
// Spotify's client-credentials flow: an app token, no user account linking,
// because picking a public track needs none. Dormant until SPOTIFY_CLIENT_ID
// and SPOTIFY_CLIENT_SECRET exist as secrets — the editor falls back to plain
// text, and `unavailable: true` is a distinct signal, never an empty result
// pretending to be one.

let cachedToken = null;   // { value, expires } — per-isolate, refreshed early

async function appToken(env) {
  if (cachedToken && cachedToken.expires > Date.now() + 30_000) return cachedToken.value;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error(`spotify token ${r.status}`);
  const d = await r.json();
  cachedToken = { value: d.access_token, expires: Date.now() + (d.expires_in ?? 3600) * 1000 };
  return cachedToken.value;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
    return json({ results: [], unavailable: true });
  }
  const q = String(new URL(request.url).searchParams.get('q') ?? '').slice(0, 120).trim();
  if (q.length < 2) return json({ results: [] });
  if (await tooMany(env, `spot:${clientIp(request)}`, 60, 10 * 60_000)) {
    return json({ results: [] }, 429);
  }
  try {
    const token = await appToken(env);
    const r = await fetch(`https://api.spotify.com/v1/search?type=track,playlist&limit=4&q=${encodeURIComponent(q)}`,
      { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`spotify search ${r.status}`);
    const d = await r.json();
    const tracks = (d.tracks?.items ?? []).filter(Boolean).map((t) => ({
      type: 'track',
      name: t.name,
      by: (t.artists ?? []).map((a) => a.name).join(', '),
      url: t.external_urls?.spotify ?? '',
    }));
    const lists = (d.playlists?.items ?? []).filter(Boolean).map((p) => ({
      type: 'playlist',
      name: p.name,
      by: p.owner?.display_name ?? '',
      url: p.external_urls?.spotify ?? '',
    }));
    return json({ results: [...tracks, ...lists].filter((x) => x.url).slice(0, 6) });
  } catch (e) {
    // an upstream wobble reads as a failure, never as "no matches"
    return json({ results: [], error: String(e?.message).slice(0, 80) }, 502);
  }
}
