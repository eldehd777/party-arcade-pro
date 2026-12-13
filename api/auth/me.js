// Session & OAuth Provider Status Endpoint
const { getSessionUser, clearSessionCookie, getOrigin } = require('../_authUtil');

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const origin = getOrigin(req);
  const kakaoEnabled = Boolean(process.env.KAKAO_REST_API_KEY);
  const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (body.action === 'logout') {
      clearSessionCookie(res);
      return res.status(200).end(JSON.stringify({ ok: true, user: null }));
    }
    return res.status(400).end(JSON.stringify({ error: 'unknown action' }));
  }

  const user = getSessionUser(req);
  return res.status(200).end(JSON.stringify({
    user,
    kakaoEnabled,
    googleEnabled,
    redirectUris: {
      kakao: `${origin}/api/auth/kakao`,
      google: `${origin}/api/auth/google`
    }
  }));
};
