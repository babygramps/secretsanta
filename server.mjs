// Serves bigdogflip.com/secretsanta (static app + host cutouts) and
// bigdogflip.com/secretsanta/woops (spoiler-free missing-match rescue).
// Zero external npm dependencies (Node 22/24 built-ins only).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 64 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

const hashKey = (key) => createHash('sha256').update(String(key)).digest();

const verifyHostKey = (given, expectedHex) => {
  if (!given || !expectedHex) return false;
  const a = hashKey(given);
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};

const readBody = async (req, limit = MAX_BODY) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

export function createWoopsStore(dataFile) {
  let state = null;
  if (dataFile) {
    try {
      const raw = readFileSync(dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.active) state = parsed;
    } catch {
      // No existing state file yet
    }
  }

  const persist = () => {
    if (!dataFile) return;
    mkdirSync(dirname(dataFile), { recursive: true });
    const tmp = `${dataFile}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(state ?? { active: false }, null, 2), { mode: 0o600 });
    renameSync(tmp, dataFile);
  };

  const buildPublicView = (hostKey) => {
    if (!state || !state.active) {
      return { active: false };
    }
    const isHost = verifyHostKey(hostKey, state.hostKeyHash);
    const nonHost = state.participants.filter((p) => p.id !== state.hostId);
    const checkedInIds = nonHost
      .filter((p) => Object.prototype.hasOwnProperty.call(state.submissions, p.id))
      .map((p) => p.id);

    const chosenRecipients = checkedInIds.map((gid) => state.submissions[gid]);
    const uniqueRecipients = new Set(chosenRecipients);
    const hasCollision = uniqueRecipients.size !== chosenRecipients.length;
    const allCheckedIn = checkedInIds.length === nonHost.length && nonHost.length >= 1;

    let invalidSelfLeftover = false;
    let myMatch = null;

    if (allCheckedIn && !hasCollision) {
      const remaining = state.participants.filter((p) => !uniqueRecipients.has(p.id));
      if (remaining.length === 1) {
        if (remaining[0].id === state.hostId) {
          invalidSelfLeftover = true;
        } else if (isHost) {
          myMatch = {
            id: remaining[0].id,
            name: remaining[0].name,
            wishlist: remaining[0].wishlist || '',
          };
        }
      }
    }

    return {
      active: true,
      eventTitle: state.eventTitle,
      createdAt: state.createdAt,
      participants: state.participants.map((p) => ({ id: p.id, name: p.name })),
      hostId: state.hostId,
      checkedInIds,
      neededCount: nonHost.length,
      allCheckedIn,
      hasCollision,
      invalidSelfLeftover,
      isHost,
      myMatch,
    };
  };

  return {
    getView(hostKey) {
      return buildPublicView(hostKey);
    },

    setup({ eventTitle, participants, hostIndex }, existingHostKey) {
      if (state && state.active && !verifyHostKey(existingHostKey, state.hostKeyHash)) {
        return { status: 403, body: { error: 'A rescue session is already active. Use the host link to reset it first.' } };
      }
      if (!Array.isArray(participants) || participants.length < 3 || participants.length > 60) {
        return { status: 400, body: { error: 'Add at least 3 participants (up to 60).' } };
      }

      const cleaned = [];
      const seen = new Set();
      for (let i = 0; i < participants.length; i++) {
        const item = participants[i];
        const name = (typeof item === 'string' ? item : item?.name || '').trim().slice(0, 60);
        const wishlist = (typeof item === 'object' && typeof item?.wishlist === 'string' ? item.wishlist : '').trim().slice(0, 240);
        if (!name) continue;
        const lower = name.toLowerCase();
        if (seen.has(lower)) {
          return { status: 400, body: { error: `Duplicate participant name: ${name}` } };
        }
        seen.add(lower);
        cleaned.push({ id: `p_${i + 1}`, name, wishlist });
      }

      if (cleaned.length < 3) {
        return { status: 400, body: { error: 'Add at least 3 distinct participants.' } };
      }

      const idx = Number(hostIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cleaned.length) {
        return { status: 400, body: { error: 'Select which participant is you (the host).' } };
      }

      const hostKey = randomBytes(24).toString('base64url');
      state = {
        active: true,
        eventTitle: String(eventTitle || 'Family Secret Santa').trim().slice(0, 80) || 'Family Secret Santa',
        createdAt: new Date().toISOString(),
        hostKeyHash: hashKey(hostKey).toString('hex'),
        hostId: cleaned[idx].id,
        participants: cleaned,
        submissions: {},
      };
      persist();
      return {
        status: 200,
        body: {
          ok: true,
          hostKey,
          state: buildPublicView(hostKey),
        },
      };
    },

    checkin({ giverId, recipientId }, hostKey) {
      if (!state || !state.active) {
        return { status: 404, body: { error: 'No active rescue session right now.' } };
      }
      const giver = state.participants.find((p) => p.id === giverId);
      const recipient = state.participants.find((p) => p.id === recipientId);
      if (!giver || !recipient) {
        return { status: 400, body: { error: 'Please choose valid names from the list.' } };
      }
      if (giver.id === state.hostId) {
        return { status: 400, body: { error: 'That name is the person we are rescuing!' } };
      }
      if (giver.id === recipient.id) {
        return { status: 400, body: { error: "You couldn't have drawn yourself — pick who you got!" } };
      }

      state.submissions[giver.id] = recipient.id;
      persist();
      return {
        status: 200,
        body: {
          ok: true,
          state: buildPublicView(hostKey),
        },
      };
    },

    reset(hostKey) {
      if (!state || !state.active) {
        return { status: 200, body: { ok: true, state: { active: false } } };
      }
      if (!verifyHostKey(hostKey, state.hostKeyHash)) {
        return { status: 403, body: { error: 'Invalid host key. Open your private host link to reset.' } };
      }
      state = null;
      persist();
      return { status: 200, body: { ok: true, state: { active: false } } };
    },
  };
}

export function createAppHandler({ staticDir = here, dataFile = process.env.DATA_FILE || '/tmp/secretsanta-woops.json' } = {}) {
  const store = createWoopsStore(dataFile);

  const send = (req, res, status, headers, body) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(status, { ...headers, 'Content-Length': buf.length });
    res.end(req.method === 'HEAD' ? undefined : buf);
  };

  const sendJson = (req, res, status, value) =>
    send(
      req,
      res,
      status,
      {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
      JSON.stringify(value)
    );

  const serveFile = async (req, res, filename, contentType, cacheControl = 'no-cache') => {
    try {
      const data = await readFile(join(staticDir, filename));
      send(req, res, 200, { ...SECURITY_HEADERS, 'Content-Type': contentType, 'Cache-Control': cacheControl }, data);
    } catch {
      send(req, res, 404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found\n');
    }
  };

  return async function handler(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;

    if (path === '/healthz') {
      return send(req, res, 200, { 'Content-Type': 'text/plain; charset=utf-8' }, 'ok\n');
    }

    // API endpoints under /secretsanta/woops/api/* (also accept /woops/api/* for local testing)
    const apiMatch = path.match(/^(?:\/secretsanta)?\/woops\/api\/([a-z]+)$/);
    if (apiMatch) {
      const action = apiMatch[1];
      const hostKey = req.headers['x-host-key'] || '';

      if (req.method === 'GET' && action === 'state') {
        return sendJson(req, res, 200, store.getView(hostKey));
      }

      if (req.method === 'POST' && ['setup', 'checkin', 'reset'].includes(action)) {
        const raw = await readBody(req);
        if (raw == null) return sendJson(req, res, 413, { error: 'Request too large.' });
        let parsed = {};
        if (raw.trim()) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            return sendJson(req, res, 400, { error: 'Invalid JSON body.' });
          }
        }
        const out =
          action === 'setup'
            ? store.setup(parsed, hostKey)
            : action === 'checkin'
              ? store.checkin(parsed, hostKey)
              : store.reset(hostKey);
        return sendJson(req, res, out.status, out.body);
      }

      return sendJson(req, res, 405, { error: 'Method not allowed.' });
    }

    // Static HTML & image routes
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(req, res, 405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }, 'Method not allowed\n');
    }

    if (path === '/' || path === '/secretsanta' || path === '/secretsanta/') {
      return serveFile(req, res, 'index.html', 'text/html; charset=utf-8');
    }
    if (path === '/woops' || path === '/woops/' || path === '/secretsanta/woops' || path === '/secretsanta/woops/') {
      return serveFile(req, res, 'woops.html', 'text/html; charset=utf-8');
    }
    if (path === '/host-left.png' || path === '/secretsanta/host-left.png') {
      return serveFile(req, res, 'host-left.png', 'image/png', 'public, max-age=3600');
    }
    if (path === '/host-right.png' || path === '/secretsanta/host-right.png') {
      return serveFile(req, res, 'host-right.png', 'image/png', 'public, max-age=3600');
    }

    return send(req, res, 404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }, 'Not found\n');
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer(createAppHandler());
  server.listen(port, '0.0.0.0', () => {
    console.log(`Secret Santa '98 listening on http://0.0.0.0:${port}`);
  });
}
