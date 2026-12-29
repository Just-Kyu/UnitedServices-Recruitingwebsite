/* Phone and computer notifications (Web Push), with nothing but the crypto that
 * is built into the runtime. The message is encrypted for one browser
 * (RFC 8291) and signed with our own key (RFC 8292), so Google, Apple and
 * Mozilla deliver it without being able to read it. */

const te = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out;
};
const EC = { name: 'ECDSA', namedCurve: 'P-256' }, DH = { name: 'ECDH', namedCurve: 'P-256' };

export async function makeKeys() {
  const k = await crypto.subtle.generateKey(EC, true, ['sign', 'verify']);
  return { pub: b64(await crypto.subtle.exportKey('raw', k.publicKey)), jwk: await crypto.subtle.exportKey('jwk', k.privateKey) };
}

async function hkdf(secret, salt, info, len) {
  const k = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

async function encrypt(text, p256dh, auth) {
  const theirs = un64(p256dh), salt = crypto.getRandomValues(new Uint8Array(16));
  const mine = await crypto.subtle.generateKey(DH, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
  const peer = await crypto.subtle.importKey('raw', theirs, DH, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, mine.privateKey, 256));
  const ikm = await hkdf(shared, un64(auth), join(te.encode('WebPush: info\0'), theirs, pub), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(te.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, pub.length]), pub, body);      // record size 4096
}

async function vapid(endpoint, keys, site) {
  const part = (o) => b64(te.encode(JSON.stringify(o)));
  const head = part({ typ: 'JWT', alg: 'ES256' }) + '.' +
    part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: site });
  const k = await crypto.subtle.importKey('jwk', keys.jwk, EC, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, te.encode(head));
  return `vapid t=${head}.${b64(sig)}, k=${keys.pub}`;
}

// 'ok', 'gone' when that browser took its permission back, or 'failed'.
export async function push(sub, message, keys, site) {
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high',
        Authorization: await vapid(sub.endpoint, keys, site) },
      body: await encrypt(JSON.stringify(message), sub.p256dh, sub.auth)
    });
    return res.ok ? 'ok' : res.status === 404 || res.status === 410 ? 'gone' : 'failed';
  } catch { return 'failed'; }
}
