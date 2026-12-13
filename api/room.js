// Zero-dependency Vercel Serverless API for 100~300+ simultaneous players
// Respects per-room maxPlayers from verified 1-time pass (or 5 in free trial).

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const ROOM_TTL = 60 * 60 * 6; // 6 hours
const ROUND_TTL = 60 * 60 * 2; // 2 hours
const HARD_MAX_PLAYERS = 350;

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

function parseScoreEntry(raw) {
  if (!raw) return { score: 0, detail: '' };
  if (typeof raw === 'string' && raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      return { score: Number(obj.s || 0), detail: String(obj.d || '') };
    } catch (_) {}
  }
  return { score: Number(raw || 0), detail: '' };
}

function sendJson(res, status, data, cacheSeconds = 0) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (cacheSeconds > 0) {
    res.setHeader('Cache-Control', `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds}`);
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.status(status).end(JSON.stringify(data));
}

function sanitizeRoomCode(raw) {
  return String(raw || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 8);
}

module.exports = async function handler(req, res) {
  const cloudEnabled = Boolean(REDIS_URL && REDIS_TOKEN);

  if (req.method === 'GET') {
    const action = req.query.action || 'status';
    if (action === 'status') {
      return sendJson(res, 200, { cloudEnabled, maxPlayers: HARD_MAX_PLAYERS }, 10);
    }
    if (!cloudEnabled) {
      return sendJson(res, 200, { cloudEnabled: false });
    }

    const roomCode = sanitizeRoomCode(req.query.roomCode);
    if (!roomCode) return sendJson(res, 400, { error: 'roomCode required' });

    try {
      if (action === 'poll_host') {
        const roundId = String(req.query.roundId || '0');
        const results = await redisPipeline([
          ['GET', `pa:room:${roomCode}:meta`],
          ['HGETALL', `pa:room:${roomCode}:players`],
          ['HGETALL', `pa:room:${roomCode}:r:${roundId}`]
        ]);

        const meta = results[0]?.result ? JSON.parse(results[0].result) : null;
        const playersRaw = arrayToHashObj(results[1]?.result);
        const scoresRaw = arrayToHashObj(results[2]?.result);

        const players = {};
        for (const [pid, jsonStr] of Object.entries(playersRaw)) {
          try {
            const p = JSON.parse(jsonStr);
            const parsed = parseScoreEntry(scoresRaw[pid]);
            p.roundScore = parsed.score;
            p.roundDetail = parsed.detail;
            players[pid] = p;
          } catch (_) {}
        }

        return sendJson(res, 200, { cloudEnabled: true, meta, players });
      }

      if (action === 'room_state') {
        const results = await redisPipeline([
          ['GET', `pa:room:${roomCode}:meta`],
          ['HLEN', `pa:room:${roomCode}:players`]
        ]);

        const meta = results[0]?.result ? JSON.parse(results[0].result) : null;
        const totalPlayers = Number(results[1]?.result || 0);

        let ranks = {};
        if (meta && meta.roundId && (meta.status === 'playing' || meta.status === 'ended')) {
          const scoreRes = await redisPipeline([
            ['HGETALL', `pa:room:${roomCode}:r:${meta.roundId}`]
          ]);
          const scoresRaw = arrayToHashObj(scoreRes[0]?.result);
          const sorted = Object.entries(scoresRaw)
            .map(([pid, raw]) => [pid, parseScoreEntry(raw).score])
            .sort((a, b) => b[1] - a[1]);
          sorted.forEach(([pid], idx) => { ranks[pid] = idx + 1; });
        }

        return sendJson(res, 200, { cloudEnabled: true, meta, totalPlayers, ranks }, 1);
      }

      return sendJson(res, 400, { error: 'unknown GET action' });
    } catch (err) {
      return sendJson(res, 500, { cloudEnabled: true, error: err.message });
    }
  }

  if (req.method === 'POST') {
    if (!cloudEnabled) {
      return sendJson(res, 200, { cloudEnabled: false });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = body.action;
    const roomCode = sanitizeRoomCode(body.roomCode);
    if (!roomCode) return sendJson(res, 400, { error: 'roomCode required' });

    try {
      if (action === 'host_sync') {
        const meta = {
          ...(body.meta || {}),
          updatedAt: Date.now()
        };
        await redisPipeline([
          ['SET', `pa:room:${roomCode}:meta`, JSON.stringify(meta), 'EX', ROOM_TTL]
        ]);
        return sendJson(res, 200, { ok: true, cloudEnabled: true });
      }

      if (action === 'join') {
        const playerId = String(body.playerId || '').slice(0, 32);
        const name = String(body.name || '참가자').trim().slice(0, 12) || '참가자';
        if (!playerId) return sendJson(res, 400, { error: 'playerId required' });

        const pre = await redisPipeline([
          ['HEXISTS', `pa:room:${roomCode}:players`, playerId],
          ['HLEN', `pa:room:${roomCode}:players`],
          ['GET', `pa:room:${roomCode}:meta`]
        ]);
        const exists = Number(pre[0]?.result || 0) === 1;
        const count = Number(pre[1]?.result || 0);
        const meta = pre[2]?.result ? JSON.parse(pre[2].result) : null;
        const roomCap = Math.min(HARD_MAX_PLAYERS, Math.max(3, Number(meta?.maxPlayers || 3)));

        if (!exists && count >= roomCap) {
          return sendJson(res, 409, {
            ok: false,
            error: `⛔ 방 최대 인원(${roomCap}명) 초과로 입장이 차단되었습니다. (이용권 업그레이드 필요)`
          });
        }

        const playerObj = {
          id: playerId,
          name,
          emoji: String(body.emoji || '🏃').slice(0, 4),
          color: String(body.color || '#f59e0b').slice(0, 16),
          teamId: String(body.teamId || 'lion').slice(0, 16),
          joinedAt: Date.now()
        };

        await redisPipeline([
          ['HSET', `pa:room:${roomCode}:players`, playerId, JSON.stringify(playerObj)],
          ['EXPIRE', `pa:room:${roomCode}:players`, ROOM_TTL]
        ]);
        return sendJson(res, 200, {
          ok: true,
          cloudEnabled: true,
          playerCount: exists ? count : count + 1,
          meta
        });
      }

      if (action === 'score') {
        const playerId = String(body.playerId || '').slice(0, 32);
        const roundId = String(body.roundId || '0');
        const score = Math.max(0, Math.min(999999, Math.round(Number(body.score || 0))));
        const detail = String(body.detail || '').slice(0, 64);
        if (!playerId) return sendJson(res, 400, { error: 'playerId required' });

        const payload = detail ? JSON.stringify({ s: score, d: detail }) : String(score);
        await redisPipeline([
          ['HSET', `pa:room:${roomCode}:r:${roundId}`, playerId, payload],
          ['EXPIRE', `pa:room:${roomCode}:r:${roundId}`, ROUND_TTL]
        ]);
        return sendJson(res, 200, { ok: true });
      }

      if (action === 'clear_players') {
        await redisPipeline([['DEL', `pa:room:${roomCode}:players`]]);
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 400, { error: 'unknown POST action' });
    } catch (err) {
      return sendJson(res, 500, { cloudEnabled: true, error: err.message });
    }
  }

  return sendJson(res, 405, { error: 'Method not allowed' });
};
