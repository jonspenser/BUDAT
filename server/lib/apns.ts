import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';

const TOPIC = process.env.APNS_TOPIC ?? 'com.budat.app';
const TEAM_ID = process.env.APNS_TEAM_ID ?? '9J2TM957MM';

let jwt: { token: string; at: number } | null = null;

function b64(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function providerToken(): string {
  const keyId = process.env.APNS_KEY_ID;
  const pem = process.env.APNS_KEY?.replace(/\\n/g, '\n');
  if (!keyId || !pem) throw new Error('APNS_KEY_ID / APNS_KEY not set');
  // Apple wants a token no older than 60 min and refreshed no more than every 20.
  if (jwt && Date.now() - jwt.at < 40 * 60_000) return jwt.token;
  const head = b64(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const body = b64(JSON.stringify({ iss: TEAM_ID, iat: Math.floor(Date.now() / 1000) }));
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' });
  jwt = { token: `${head}.${body}.${b64(sig)}`, at: Date.now() };
  return jwt.token;
}

export interface PushMessage {
  title: string;
  body?: string;
  sound: boolean;
  badge: boolean;
}

export type PushResult = { ok: true } | { ok: false; status: number; reason: string };

function post(host: string, token: string, msg: PushMessage): Promise<PushResult> {
  return new Promise(resolve => {
    const client = http2.connect(`https://${host}`);
    client.on('error', err => resolve({ ok: false, status: 0, reason: String(err) }));
    const payload = JSON.stringify({
      aps: {
        alert: msg.body ? { title: msg.title, body: msg.body } : { title: msg.title },
        ...(msg.sound ? { sound: 'default' } : {}),
        ...(msg.badge ? { badge: 1 } : {}),
        'interruption-level': 'time-sensitive',
      },
    });
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      authorization: `bearer ${providerToken()}`,
      'apns-topic': TOPIC,
      'apns-push-type': 'alert',
      'apns-priority': '10',
    });
    let status = 0;
    let data = '';
    req.on('response', h => { status = Number(h[':status']); });
    req.on('data', c => { data += c; });
    req.on('end', () => {
      client.close();
      if (status === 200) return resolve({ ok: true });
      let reason = data;
      try { reason = JSON.parse(data).reason ?? data; } catch {}
      resolve({ ok: false, status, reason });
    });
    req.on('error', err => { client.close(); resolve({ ok: false, status: 0, reason: String(err) }); });
    req.end(payload);
  });
}

// Debug builds use the sandbox APNs host, TestFlight/App Store builds the
// production one. The right one is learned per device and remembered.
export async function sendPush(token: string, msg: PushMessage, env?: 'sandbox' | 'production') {
  const order: ('sandbox' | 'production')[] = env === 'sandbox' ? ['sandbox', 'production'] : ['production', 'sandbox'];
  let last: PushResult = { ok: false, status: 0, reason: 'unsent' };
  for (const e of order) {
    last = await post(e === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com', token, msg);
    if (last.ok) return { result: last, env: e };
    if (last.reason !== 'BadDeviceToken' && last.reason !== 'DeviceTokenNotForTopic') break;
  }
  return { result: last, env: undefined };
}
