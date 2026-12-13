// Zero-dependency Vercel Serverless API for 1-Time Event Pass Management
// Uses Upstash Redis / Vercel KV when connected; returns cloudEnabled: false otherwise.

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const SUPERADMIN_PIN = process.env.SUPERADMIN_PIN || '7028';
const PASS_HASH_KEY = 'pa:pro:passes';

async function redisPipeline(commands) {
  const res = await fetch(`${REDIS_URL}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commands)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Redis error ${res.status}: ${txt.slice(0, 120)}`);
  }
  return res.json();
}

function arrayToHashObj(arr) {
  const out = {};
  if (!Array.isArray(arr)) return out;
  for (let i = 0; i < arr.length; i += 2) {
    out[arr[i]] = arr[i + 1];
  }
  return out;
}

function sendJson(res, status, data) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).end(JSON.stringify(data));
}

function generatePassCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (n) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `PA-${part(4)}-${part(4)}`;
}

function computeStatus(passObj, now) {
  if (passObj.revoked) return 'revoked';
  if (passObj.expiresAt && now > passObj.expiresAt) return 'expired';
  if (passObj.activatedAt) return 'active';
  return 'unused';
}

module.exports = async function handler(req, res) {
  const cloudEnabled = Boolean(REDIS_URL && REDIS_TOKEN);

  if (req.method === 'GET') {
    const action = req.query.action || 'status';
    if (action === 'status') {
      return sendJson(res, 200, { cloudEnabled });
    }
    return sendJson(res, 400, { error: 'unknown GET action' });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = body.action;

  // Verify Superadmin PIN (works even before Redis is connected!)
  if (action === 'admin_auth') {
    const ok = String(body.pin || '').trim() === SUPERADMIN_PIN;
    return sendJson(res, ok ? 200 : 401, { ok, cloudEnabled });
  }

  if (!cloudEnabled) {
    return sendJson(res, 200, { cloudEnabled: false, ok: false, message: 'Upstash Redis not connected' });
  }

  try {
    const now = Date.now();

    if (action === 'create') {
      if (String(body.pin || '').trim() !== SUPERADMIN_PIN) {
        return sendJson(res, 401, { ok: false, error: '슈퍼 관리자 PIN이 올바르지 않습니다.' });
      }
      const plan = String(body.plan || 'standard');
      const maxPlayers = Math.max(3, Math.min(500, Number(body.maxPlayers || 100)));
      const maxTeams = Math.max(2, Math.min(15, Number(body.maxTeams || 15)));
      const durationHours = Math.max(1, Math.min(8760, Number(body.durationHours || 48)));
      const eventTitle = String(body.eventTitle || '파티 아케이드 PRO').trim().slice(0, 40);
      const buyerNote = String(body.buyerNote || '').trim().slice(0, 60);
      const code = generatePassCode();

      const passObj = {
        code,
        plan,
        maxPlayers,
        maxTeams,
        durationHours,
        eventTitle,
        buyerNote,
        createdAt: now,
        activatedAt: null,
        activatedBy: null,
        expiresAt: null,
        revoked: false
      };

      await redisPipeline([
        ['HSET', PASS_HASH_KEY, code, JSON.stringify(passObj)]
      ]);
      return sendJson(res, 200, { ok: true, cloudEnabled: true, pass: { ...passObj, status: 'unused' } });
    }

    if (action === 'list') {
      if (String(body.pin || '').trim() !== SUPERADMIN_PIN) {
        return sendJson(res, 401, { ok: false, error: '권한이 없습니다.' });
      }
      const results = await redisPipeline([['HGETALL', PASS_HASH_KEY]]);
      const rawMap = arrayToHashObj(results[0]?.result);
      const list = Object.values(rawMap).map(str => {
        try {
          const p = JSON.parse(str);
          return { ...p, status: computeStatus(p, now) };
        } catch (_) { return null; }
      }).filter(Boolean).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      return sendJson(res, 200, { ok: true, cloudEnabled: true, passes: list });
    }

    if (action === 'revoke') {
      if (String(body.pin || '').trim() !== SUPERADMIN_PIN) {
        return sendJson(res, 401, { ok: false, error: '권한이 없습니다.' });
      }
      const code = String(body.code || '').trim().toUpperCase();
      const resGet = await redisPipeline([['HGET', PASS_HASH_KEY, code]]);
      if (!resGet[0]?.result) return sendJson(res, 404, { ok: false, error: '코드를 찾을 수 없습니다.' });
      const passObj = JSON.parse(resGet[0].result);
      passObj.revoked = !passObj.revoked;
      await redisPipeline([['HSET', PASS_HASH_KEY, code, JSON.stringify(passObj)]]);
      return sendJson(res, 200, { ok: true, cloudEnabled: true, pass: { ...passObj, status: computeStatus(passObj, now) } });
    }

    if (action === 'verify') {
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return sendJson(res, 400, { ok: false, error: '이용권 코드를 입력해주세요.' });

      const resGet = await redisPipeline([['HGET', PASS_HASH_KEY, code]]);
      if (!resGet[0]?.result) {
        return sendJson(res, 404, { ok: false, error: '존재하지 않는 이용권 코드입니다.' });
      }

      const passObj = JSON.parse(resGet[0].result);
      if (passObj.revoked) {
        return sendJson(res, 403, { ok: false, error: '사용이 중지된 이용권 코드입니다.' });
      }

      // First activation starts the validity countdown (48h / 300d / 365d)!
      if (!passObj.activatedAt) {
        passObj.activatedAt = now;
        passObj.expiresAt = now + (passObj.durationHours || 48) * 60 * 60 * 1000;
        if (body.userEmail || body.userName) {
          passObj.activatedBy = String(body.userName || body.userEmail).slice(0, 40);
        }
        await redisPipeline([['HSET', PASS_HASH_KEY, code, JSON.stringify(passObj)]]);
      } else if (passObj.expiresAt && now > passObj.expiresAt) {
        return sendJson(res, 403, { ok: false, error: '유효기간이 만료된 이용권입니다.' });
      }

      return sendJson(res, 200, {
        ok: true,
        cloudEnabled: true,
        pass: {
          code: passObj.code,
          plan: passObj.plan,
          maxPlayers: passObj.maxPlayers,
          maxTeams: Math.max(2, Math.min(15, Number(passObj.maxTeams || 15))),
          durationHours: passObj.durationHours,
          eventTitle: passObj.eventTitle,
          activatedAt: passObj.activatedAt,
          activatedBy: passObj.activatedBy || null,
          expiresAt: passObj.expiresAt,
          status: 'active'
        }
      });
    }

    return sendJson(res, 400, { error: 'unknown POST action' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, cloudEnabled: true, error: err.message });
  }
};
