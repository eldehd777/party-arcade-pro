// Google OAuth 2.0 Login & Callback Endpoint
// Register Redirect URI in Google Cloud Console: https://<your-domain>/api/auth/google
// Required Vercel Env Vars: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET

const { setSessionCookie, getOrigin, safeNextPath } = require('../_authUtil');

module.exports = async function handler(req, res) {
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const origin = getOrigin(req);
  const redirectUri = `${origin}/api/auth/google`;

  if (!clientId || !clientSecret) {
    res.status(503).setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({
      ok: false,
      configured: false,
      error: 'GOOGLE_CLIENT_ID 또는 GOOGLE_CLIENT_SECRET 환경변수가 설정되지 않았습니다.',
      redirectUri
    }));
  }

  const code = req.query.code;
  const error = req.query.error;

  if (error) {
    return res.redirect(302, `/host?auth_error=${encodeURIComponent(String(error))}`);
  }

  // Step 1: Redirect to Google OAuth consent screen
  if (!code) {
    const nextPath = safeNextPath(req.query.next || '/host');
    const state = Buffer.from(JSON.stringify({ next: nextPath })).toString('base64url');
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('prompt', 'select_account');
    authUrl.searchParams.set('state', state);
    return res.redirect(302, authUrl.toString());
  }

  // Step 2: Exchange code for access token & fetch Google profile
  try {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code: String(code)
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Google token exchange failed');
    }

    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const userData = await userRes.json();
    if (!userRes.ok || !userData.id) {
      throw new Error('Failed to fetch Google user profile');
    }

    setSessionCookie(res, {
      id: `google_${userData.id}`,
      provider: 'google',
      name: userData.name || userData.email || 'Google 사용자',
      email: userData.email || '',
      avatar: userData.picture || ''
    });

    let nextPath = '/host';
    if (req.query.state) {
      try {
        const parsed = JSON.parse(Buffer.from(String(req.query.state), 'base64url').toString('utf8'));
        nextPath = safeNextPath(parsed.next);
      } catch (_) {}
    }
    return res.redirect(302, nextPath);
  } catch (err) {
    return res.redirect(302, `/host?auth_error=${encodeURIComponent(err.message || 'google_auth_failed')}`);
  }
};
