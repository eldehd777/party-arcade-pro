const crypto = require('crypto');

const COOKIE_NAME = 'pa_pro_session';
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.SUPERADMIN_PIN || 'party-arcade-pro-hmac-default-key';
const MAX_AGE_SEC = 60 * 60 * 24 * 14; // 14 days

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const obj = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (obj.exp && Date.now() > obj.exp) return null;
    return obj;
  } catch (_) {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  return verifySession(cookies[COOKIE_NAME]);
}

function setSessionCookie(res, user) {
  const payload = {
    id: String(user.id || ''),
    provider: String(user.provider || ''),
    name: String(user.name || '사용자').slice(0, 30),
    email: String(user.email || '').slice(0, 80),
    avatar: String(user.avatar || '').slice(0, 300),
    exp: Date.now() + MAX_AGE_SEC * 1000
  };
  const token = signSession(payload);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MAX_AGE_SEC}`
  );
  return payload;
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
  );
}

function getOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'party-arcade-pro.vercel.app';
  return `${proto}://${host}`;
}

function safeNextPath(raw) {
  const s = String(raw || '/host');
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  return '/host';
}

module.exports = {
  getSessionUser,
  setSessionCookie,
  clearSessionCookie,
  getOrigin,
  safeNextPath
};
