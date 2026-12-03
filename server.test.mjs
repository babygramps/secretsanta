import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAppHandler } from './server.mjs';

async function withServer(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ss-woops-test-'));
  const handler = createAppHandler({ dataFile: join(dir, 'state.json') });
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}

test('serves static pages, cutouts, and healthz', async () => {
  await withServer(async (base) => {
    for (const p of ['/healthz', '/secretsanta', '/secretsanta/', '/secretsanta/woops', '/secretsanta/woops/', '/secretsanta/host-left.png', '/secretsanta/host-right.png']) {
      const res = await fetch(`${base}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
    }
  });
});

test('deduces host missing match without leaking any other pairings', async () => {
  await withServer(async (base) => {
    // Valid derangement of 4 people:
    // Rick (p_1, host) -> Maya (p_2)
    // Maya (p_2) -> Liam (p_3)
    // Liam (p_3) -> Clara (p_4)
    // Clara (p_4) -> Rick (p_1)
    const setupRes = await fetch(`${base}/secretsanta/woops/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventTitle: 'Family Santa',
        participants: [
          { name: 'Rick', wishlist: 'Coffee' },
          { name: 'Maya', wishlist: 'Matcha' },
          { name: 'Liam', wishlist: 'Board games' },
          { name: 'Clara', wishlist: 'Watercolors' },
        ],
        hostIndex: 0,
      }),
    });
    assert.equal(setupRes.status, 200);
    const { hostKey, state: initial } = await setupRes.json();
    assert.ok(hostKey);
    assert.equal(initial.hostId, 'p_1');
    assert.equal(initial.myMatch, null);

    // Non-host cannot overwrite active setup
    const hijack = await fetch(`${base}/secretsanta/woops/api/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventTitle: 'Evil', participants: ['A', 'B', 'C'], hostIndex: 0 }),
    });
    assert.equal(hijack.status, 403);

    // Maya and Liam check in
    await fetch(`${base}/secretsanta/woops/api/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ giverId: 'p_2', recipientId: 'p_3' }),
    });
    await fetch(`${base}/secretsanta/woops/api/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ giverId: 'p_3', recipientId: 'p_4' }),
    });

    // Still 1 missing -> myMatch still null even for host
    const midHost = await (await fetch(`${base}/secretsanta/woops/api/state`, {
      headers: { 'x-host-key': hostKey },
    })).json();
    assert.equal(midHost.myMatch, null);
    assert.deepEqual(midHost.checkedInIds, ['p_2', 'p_3']);
    assert.equal('submissions' in midHost, false);

    // Suppose Clara accidentally picks Liam (p_3 -> collision!)
    await fetch(`${base}/secretsanta/woops/api/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ giverId: 'p_4', recipientId: 'p_3' }),
    });
    const collided = await (await fetch(`${base}/secretsanta/woops/api/state`, {
      headers: { 'x-host-key': hostKey },
    })).json();
    assert.equal(collided.hasCollision, true);
    assert.equal(collided.myMatch, null);

    // Clara fixes her check-in to Rick (p_1)
    await fetch(`${base}/secretsanta/woops/api/checkin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ giverId: 'p_4', recipientId: 'p_1' }),
    });

    // Public viewer does NOT get myMatch!
    const pubDone = await (await fetch(`${base}/secretsanta/woops/api/state`)).json();
    assert.equal(pubDone.isHost, false);
    assert.equal(pubDone.myMatch, null);

    // Host viewer DOES get ONLY Maya (p_2) + Maya's wishlist!
    const hostDone = await (await fetch(`${base}/secretsanta/woops/api/state`, {
      headers: { 'x-host-key': hostKey },
    })).json();
    assert.equal(hostDone.isHost, true);
    assert.equal(hostDone.hasCollision, false);
    assert.deepEqual(hostDone.myMatch, { id: 'p_2', name: 'Maya', wishlist: 'Matcha' });
  });
});
