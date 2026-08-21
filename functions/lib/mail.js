// Outbound mail. One place that knows how to talk to Resend, and the templates
// for everything we send.
//
// The sign-in code in api/auth/email.js has its own copy of the send call for
// now; everything added since goes through here. The HTML shell below is that
// email's, so a sale notice and a login code look like they came from the same
// place.
//
// Nothing in this file may throw into a request path. A payment must confirm
// and a comment must post whether or not the mail provider is having a day.

const FROM = (env) => env.MAIL_FROM || 'Ajiwai <hello@ajiw.ai>';
const REPLY = (env) => env.MAIL_REPLY_TO || env.MAIL_FROM || 'hello@ajiw.ai';
export const SITE = 'https://ajiw.ai';

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

export function money(cents, currency = 'USD') {
  if (cents == null) return '';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency, maximumFractionDigits: 0,
    }).format(cents / 100);
  } catch {
    return `$${Math.round(cents / 100)}`;
  }
}

// The card the sign-in email uses, so the family resembles itself.
function shell(inner) {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f9f9f9;
  font-family:Georgia,'Times New Roman',serif;color:#1a1a1a;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"
         style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e1e1e1;
                border-radius:12px;padding:28px 32px;">
    <tr><td>
${inner}
      <p style="margin:22px 0 0;font-size:12px;color:#8a8a8a;">
        <a href="${SITE}" style="color:#0000f6;text-decoration:none;">Ajiwai</a>
        — art that fits your space
      </p>
    </td></tr>
  </table>
</body></html>`;
}

const button = (href, label) =>
  `      <p style="margin:0 0 18px;">
        <a href="${esc(href)}" style="display:inline-block;padding:10px 20px;border-radius:999px;
           background:#0000f6;color:#fff;text-decoration:none;font-size:14px;">${esc(label)}</a>
      </p>`;

const para = (t, size = 14, color = '#555') =>
  `      <p style="margin:0 0 14px;font-size:${size}px;color:${color};line-height:1.55;">${t}</p>`;

/** Send one message. Never throws; the caller gets a result to log. */
export async function sendMail(env, { to, subject, text, html }) {
  if (!to) return { delivered: false, error: true, detail: 'no recipient' };
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] mail to ${to}: ${subject}`);
    return { delivered: false, dev: true };
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: FROM(env), to: [to], reply_to: REPLY(env), subject, text, html,
      }),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      console.log('resend failed', r.status, detail);
      return { delivered: false, error: true, status: r.status, detail: detail.slice(0, 300) };
    }
    return { delivered: true };
  } catch (e) {
    // A network wobble must not take a payment confirmation down with it.
    console.log('resend threw', e?.message);
    return { delivered: false, error: true, detail: String(e?.message).slice(0, 300) };
  }
}

// ---------------------------------------------------------------- templates --

export function saleToArtist({ artist, title, priceText, orderId }) {
  const url = `${SITE}/app?tab=studio`;
  return {
    subject: `Your work sold — ${title}`,
    text: [
      `${artist ? `${artist}, ` : ''}${title} has sold${priceText ? ` for ${priceText}` : ''}.`,
      '',
      'The buyer has paid and the payout is on its way to your Stripe account.',
      'Open your studio to see the order and the delivery address:',
      url,
      '',
      `Order ${orderId}`,
      '',
      'Ajiwai — art that fits your space',
      SITE,
    ].join('\n'),
    html: shell(
      `      <p style="margin:0 0 6px;font-size:13px;color:#8a8a8a;letter-spacing:.08em;
         text-transform:uppercase;">Your work sold</p>
      <p style="margin:0 0 18px;font-size:22px;line-height:1.3;">${esc(title)}</p>`
      + (priceText ? para(`<b style="color:#1a1a1a;font-size:18px;">${esc(priceText)}</b>`) : '')
      + para('The buyer has paid, and the payout is on its way to your Stripe account.')
      + button(url, 'See the order')
      + para(`Order ${esc(orderId)}`, 12, '#8a8a8a')),
  };
}

export function receiptToBuyer({ title, artistName, priceText, orderId }) {
  const url = `${SITE}/app?tab=orders`;
  return {
    subject: `Your order — ${title}`,
    text: [
      `Thank you. ${title}${artistName ? ` by ${artistName}` : ''} is yours.`,
      priceText ? `Paid: ${priceText}` : '',
      '',
      'The artist has been notified and will be in touch about delivery.',
      'You can follow the order here:',
      url,
      '',
      `Order ${orderId}`,
      '',
      'Ajiwai — art that fits your space',
      SITE,
    ].filter(Boolean).join('\n'),
    html: shell(
      `      <p style="margin:0 0 6px;font-size:13px;color:#8a8a8a;letter-spacing:.08em;
         text-transform:uppercase;">Thank you</p>
      <p style="margin:0 0 4px;font-size:22px;line-height:1.3;">${esc(title)}</p>`
      + (artistName ? para(`by ${esc(artistName)}`, 15) : '')
      + (priceText ? para(`Paid: <b style="color:#1a1a1a;">${esc(priceText)}</b>`) : '')
      + para('The artist has been notified and will be in touch about delivery.')
      + button(url, 'Follow your order')
      + para(`Order ${esc(orderId)}`, 12, '#8a8a8a')),
  };
}

// One note, or the first of several — see notify.js for why we do not send one
// email per comment.
export function commentToArtist({ title, who, body, workId, kind }) {
  const url = `${SITE}/app?tab=gallery&work=${encodeURIComponent(workId)}`;
  const lead = kind === 'reply' ? `${who} replied to your note`
    : kind === 'mention' ? `${who} mentioned you`
      : `${who} left a note on ${title}`;
  const subject = kind === 'reply' ? `${who} replied to your note`
    : kind === 'mention' ? `${who} mentioned you on ${title}`
      : `A note on ${title}`;
  return {
    subject,
    text: [
      `${lead}:`,
      '',
      `  ${body}`,
      '',
      'Read it and reply here:',
      url,
      '',
      'To stop these, turn off note emails in Settings:',
      `${SITE}/app?tab=settings`,
      '',
      'Ajiwai — art that fits your space',
      SITE,
    ].join('\n'),
    html: shell(
      para(esc(lead), 15, '#1a1a1a')
      + `      <blockquote style="margin:0 0 18px;padding:2px 0 2px 14px;border-left:2px solid #e1e1e1;
         font-size:15px;color:#1a1a1a;line-height:1.55;">${esc(body)}</blockquote>`
      + button(url, 'Read and reply')
      + para(`Don't want these? <a href="${SITE}/app?tab=settings"
         style="color:#0000f6;">Turn off note emails</a>.`, 12, '#8a8a8a')),
  };
}
