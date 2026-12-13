// Kakao OAuth 2.0 Login & Callback Endpoint
// Register Redirect URI in Kakao Developers: https://<your-domain>/api/auth/kakao
// Required Vercel Env Var: KAKAO_REST_API_KEY (optional: KAKAO_CLIENT_SECRET)

const { setSessionCookie, getOrigin, safeNextPath } = require('../_authUtil');

module.exports = async function handler(req, res) {
  const clientId = process.env.KAKAO_REST_API_KEY || '';
  const clientSecret = process.env.KAKAO_CLIENT_SECRET || '';
  const origin = getOrigin(req);
  const redirectUri = `${origin}/api/auth/kakao`;

  if (!clientId) {
    res.status(503).setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({
      ok: false,
      configured: false,
      error: 'KAKAO_REST_API_KEY 환경변수가 설정되지 않았습니다.',
      redirectUri
    }));
  }

  const code = req.query.code;
  const error = req.query.error;

  if (error) {
    return res.redirect(302, `/host?auth_error=${encodeURIComponent(String(error))}`);
  }

  // Step 1: Redirect to Kakao OAuth consent screen
  if (!code) {
    const nextPath = safeNextPath(req.query.next || '/host');
    const state = Buffer.from(JSON.stringify({ next: nextPath })).toString('base64url');
    const authUrl = new URL('https://kauth.kakao.com/oauth/authorize');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('state', state);
    return res.redirect(302, authUrl.toString());
  }

  // Step 2: Exchange authorization code for access token & fetch Kakao profile
  try {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code: String(code)
    });
    if (clientSecret) params.set('client_secret', clientSecret);

    const tokenRes = await fetch('https://kauth.kakao.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: params.toString()
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Kakao token exchange failed');
    }

    const userRes = await fetch('https://kapi.kakao.com/v2/user/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const userData = await userRes.json();
    if (!userRes.ok || !userData.id) {
      throw new Error('Failed to fetch Kakao user profile');
    }

    const account = userData.kakao_account || {};
    const profile = account.profile || {};
    setSessionCookie(res, {
      id: `kakao_${userData.id}`,
      provider: 'kakao',
      name: profile.nickname || '카카오 사용자',
      email: account.email || '',
      avatar: profile.thumbnail_image_url || profile.profile_image_url || ''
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
    return res.redirect(302, `/host?auth_error=${encodeURIComponent(err.message || 'kakao_auth_failed')}`);
  }
};
