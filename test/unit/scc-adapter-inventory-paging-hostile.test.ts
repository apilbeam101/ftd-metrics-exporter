import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { Agent } from 'undici';
import { createSccAdapter } from '../../src/backends/scc/adapter.ts';
import { Secret } from '../../src/config/secret.ts';
import type { ParseError } from '../../src/domain/diagnostics.ts';
import { createLogger } from '../../src/log/logger.ts';
import { createFakeClock } from './support/fake-clock.ts';
import { startTestHttpServer } from './support/http-server.ts';

/**
 * Hostile-server cases for the inventory pager, from the adversarial review of
 * the v1.23.0 change set (DESIGN.md §4.6.4). The invariant under test: a page
 * that is not a usable listing, on ANY page, fails the whole refresh rather
 * than ending the loop quietly and banking the pages gathered so far.
 */

function jsonOk(res: ServerResponse, body: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function device(index: number, deviceType = 'CDFMC_MANAGED_FTD') {
  return { name: `dev-${index}`, uid: `uid-${index}`, deviceType, connectivityState: 'ONLINE' };
}

function pageOf(all: unknown[], req: IncomingMessage, count?: number) {
  const q = new URL(req.url ?? '', 'http://x').searchParams;
  const offset = Number(q.get('offset'));
  const limit = Number(q.get('limit'));
  return {
    ...(count !== undefined && { count }),
    limit,
    offset,
    items: all.slice(offset, offset + limit),
  };
}

async function run(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  hooks: { onParseError?: (e: ParseError) => void; onInventoryError?: () => void } = {},
) {
  const server = await startTestHttpServer((req, res) => {
    if (req.url?.startsWith('/v1/inventory/devices')) {
      handler(req, res);
    } else {
      jsonOk(res, []);
    }
  });
  const adapter = createSccAdapter({
    baseUrl: `http://127.0.0.1:${server.port}`,
    apiToken: new Secret('eyJhbGciOiJIUzI1NiJ9.super-secret-scc-token.signature'),
    fmcUid: 'fmc-uid-1',
    timeRange: '5m',
    clock: createFakeClock(),
    logger: createLogger({ level: 'debug', sink: () => {} }),
    minSpacingMs: 0,
    dispatcher: new Agent({ connect: { rejectUnauthorized: true } }),
    inventoryPollIntervalSeconds: 300,
    ...hooks,
  });
  await adapter.init();
  await adapter.fetchSnapshot();
  return {
    adapter,
    requests: server.requests.filter((r) => r.url.startsWith('/v1/inventory/devices')),
    close: async () => {
      await adapter.close();
      await server.close();
    },
  };
}

const FIRST_PAGE = Array.from({ length: 200 }, (_, i) => device(i));

test('a malformed page two (items not an array / null body / empty object / all non-object items) fails the whole refresh — page one is NOT banked as the full fleet', async () => {
  const badBodies: Array<[string, unknown]> = [
    ['items is a string', { count: 400, limit: 200, items: 'nope' }],
    ['null body', null],
    ['empty object', {}],
    [
      'all items non-objects',
      { count: 400, limit: 200, items: Array.from({ length: 200 }, () => 7) },
    ],
  ];
  for (const [label, bad] of badBodies) {
    let inventoryErrors = 0;
    const run1 = await run(
      (req, res) => {
        const offset = Number(new URL(req.url ?? '', 'http://x').searchParams.get('offset'));
        if (offset === 0) {
          jsonOk(res, { count: 400, limit: 200, offset: 0, items: FIRST_PAGE });
        } else {
          jsonOk(res, bad);
        }
      },
      {
        onInventoryError: () => {
          inventoryErrors += 1;
        },
      },
    );
    try {
      assert.equal(run1.requests.length, 2, label);
      assert.equal(inventoryErrors, 1, `${label}: the refresh must be reported as failed`);
      assert.deepEqual(run1.adapter.getDeviceInventory(), [], `${label}: nothing may be banked`);
    } finally {
      await run1.close();
    }
  }
});

test('an empty page that contradicts the server-reported count is reported, not silently accepted', async () => {
  const errors: ParseError[] = [];
  const r = await run(
    (req, res) => {
      const offset = Number(new URL(req.url ?? '', 'http://x').searchParams.get('offset'));
      jsonOk(res, {
        count: 400,
        limit: 200,
        offset,
        items: offset === 0 ? FIRST_PAGE : [],
      });
    },
    { onParseError: (e) => errors.push(e) },
  );
  try {
    assert.equal(r.requests.length, 2);
    assert.ok(
      errors.some((e) => e.group === 'inventory' && /may be truncated/.test(e.message)),
      JSON.stringify(errors),
    );
  } finally {
    await r.close();
  }
});

test('the server-reported limit is what ends a count-less listing: a server capping at 50 and echoing limit 50 pages through all 120 devices', async () => {
  const all = Array.from({ length: 120 }, (_, i) => device(i));
  const r = await run((req, res) => {
    const q = new URL(req.url ?? '', 'http://x').searchParams;
    const offset = Number(q.get('offset'));
    jsonOk(res, { limit: 50, offset, items: all.slice(offset, offset + 50) });
  });
  try {
    assert.equal(r.adapter.getDeviceInventory().length, 120);
    assert.equal(
      r.requests.length,
      3,
      '50 + 50 + 20: a short page against the REPORTED limit ends it',
    );
  } finally {
    await r.close();
  }
});

test('a server replaying a page of non-FTD rows is detected as non-advancing, instead of spending the whole page cap', async () => {
  const meraki = Array.from({ length: 200 }, (_, i) => device(i, 'MERAKI_MX'));
  const errors: ParseError[] = [];
  const r = await run((_req, res) => jsonOk(res, { limit: 200, items: meraki }), {
    onParseError: (e) => errors.push(e),
  });
  try {
    assert.ok(r.requests.length <= 2, `made ${r.requests.length} requests`);
    assert.ok(errors.some((e) => /not honoring "offset"/.test(e.message)));
  } finally {
    await r.close();
  }
});

test('a page of NEW non-FTD rows plus one repeated FTD is not mistaken for a replay', async () => {
  const all = [
    ...FIRST_PAGE,
    ...Array.from({ length: 199 }, (_, i) => device(1000 + i, 'MERAKI_MX')),
    device(0),
    device(5000),
  ];
  const r = await run((req, res) => jsonOk(res, pageOf(all, req, all.length)));
  try {
    assert.equal(r.requests.length, 3);
    assert.equal(
      r.adapter.getDeviceInventory().filter((d) => d.deviceUid === 'uid-5000').length,
      1,
      'the new FTD on the last page must not be lost to a false replay stop',
    );
  } finally {
    await r.close();
  }
});
