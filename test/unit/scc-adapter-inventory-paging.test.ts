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
 * Spec v1.23.0: `GET /v1/inventory/devices` defaults to `limit=50` (max 200).
 * The adapter used to send no query string, so a tenant with more than 50
 * devices of any type silently lost the rest. These tests pin the paging
 * loop's request shape and each of its independent termination signals
 * (DESIGN.md §4.6.4).
 */

const SECRET_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.super-secret-scc-token.signature';

function jsonOk(res: ServerResponse, body: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function device(index: number, deviceType = 'CDFMC_MANAGED_FTD') {
  return { name: `dev-${index}`, uid: `uid-${index}`, deviceType, connectivityState: 'ONLINE' };
}

function queryOf(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? '', 'http://x').searchParams;
}

function routed(inventory: (req: IncomingMessage, res: ServerResponse) => void) {
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.url?.startsWith('/v1/inventory/devices')) {
      inventory(req, res);
    } else {
      jsonOk(res, []);
    }
  };
}

async function runAdapter(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  hooks: { onParseError?: (e: ParseError) => void; onInventoryError?: () => void } = {},
) {
  const server = await startTestHttpServer(handler);
  const adapter = createSccAdapter({
    baseUrl: `http://127.0.0.1:${server.port}`,
    apiToken: new Secret(SECRET_TOKEN),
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
  const inventoryRequests = server.requests.filter((r) =>
    r.url.startsWith('/v1/inventory/devices'),
  );
  return {
    adapter,
    inventoryRequests,
    close: async () => {
      await adapter.close();
      await server.close();
    },
  };
}

test('SCC inventory paging: the first request asks for limit=200 offset=0, not the server default of 50', async () => {
  const run = await runAdapter(
    routed((_req, res) => jsonOk(res, { count: 1, limit: 200, offset: 0, items: [device(1)] })),
  );
  try {
    assert.equal(run.inventoryRequests.length, 1);
    const params = new URL(run.inventoryRequests[0]?.url ?? '', 'http://x').searchParams;
    assert.equal(params.get('limit'), '200');
    assert.equal(params.get('offset'), '0');
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: 450 devices are fetched across three pages and all of them are returned', async () => {
  const all = Array.from({ length: 450 }, (_, i) => device(i));
  const run = await runAdapter(
    routed((req, res) => {
      const q = queryOf(req);
      const offset = Number(q.get('offset'));
      const limit = Number(q.get('limit'));
      jsonOk(res, { count: all.length, limit, offset, items: all.slice(offset, offset + limit) });
    }),
  );
  try {
    assert.equal(run.inventoryRequests.length, 3);
    assert.deepEqual(
      run.inventoryRequests.map((r) => new URL(r.url, 'http://x').searchParams.get('offset')),
      ['0', '200', '400'],
    );
    const inventory = run.adapter.getDeviceInventory();
    assert.equal(inventory.length, 450);
    assert.equal(new Set(inventory.map((d) => d.deviceUid)).size, 450);
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: non-FTD rows count towards the offset, so an FTD on page two is not skipped or re-read', async () => {
  const all = [
    ...Array.from({ length: 200 }, (_, i) => device(i, 'MERAKI_MX')),
    device(900),
    device(901),
  ];
  const run = await runAdapter(
    routed((req, res) => {
      const q = queryOf(req);
      const offset = Number(q.get('offset'));
      const limit = Number(q.get('limit'));
      jsonOk(res, { count: all.length, limit, offset, items: all.slice(offset, offset + limit) });
    }),
  );
  try {
    assert.equal(run.inventoryRequests.length, 2);
    assert.deepEqual(
      run.adapter.getDeviceInventory().map((d) => d.deviceUid),
      ['uid-900', 'uid-901'],
    );
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: no "count" in the response — a short page ends paging after one request', async () => {
  const run = await runAdapter(
    routed((_req, res) => jsonOk(res, { items: [device(1), device(2)] })),
  );
  try {
    assert.equal(run.inventoryRequests.length, 1);
    assert.equal(run.adapter.getDeviceInventory().length, 2);
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: a server-reported "count" larger than reality ends on the first zero-item page, not at the safety cap', async () => {
  const run = await runAdapter(
    routed((req, res) => {
      const offset = Number(queryOf(req).get('offset'));
      jsonOk(res, {
        count: 100_000,
        limit: 200,
        offset,
        items: offset === 0 ? [device(1), device(2)] : [],
      });
    }),
  );
  try {
    assert.equal(run.inventoryRequests.length, 2);
    assert.equal(run.adapter.getDeviceInventory().length, 2);
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: a server ignoring "offset" (replaying page one) stops after one repeat, reports it, and does not duplicate devices', async () => {
  const page = Array.from({ length: 200 }, (_, i) => device(i));
  const errors: ParseError[] = [];
  const run = await runAdapter(
    routed((_req, res) => jsonOk(res, { count: 1000, limit: 200, offset: 0, items: page })),
    { onParseError: (e) => errors.push(e) },
  );
  try {
    assert.equal(run.inventoryRequests.length, 2);
    assert.equal(run.adapter.getDeviceInventory().length, 200);
    assert.ok(
      errors.some((e) => e.group === 'inventory' && /not honoring "offset"/.test(e.message)),
      'the replay must be reported, not silent',
    );
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: the 20-page safety cap stops an endless listing and reports the truncation', async () => {
  const errors: ParseError[] = [];
  const run = await runAdapter(
    routed((req, res) => {
      const offset = Number(queryOf(req).get('offset'));
      jsonOk(res, {
        count: 10_000_000,
        limit: 200,
        offset,
        items: Array.from({ length: 200 }, (_, i) => device(offset + i)),
      });
    }),
    { onParseError: (e) => errors.push(e) },
  );
  try {
    assert.equal(run.inventoryRequests.length, 20);
    assert.equal(run.adapter.getDeviceInventory().length, 4000);
    assert.ok(errors.some((e) => /safety cap/.test(e.message)));
  } finally {
    await run.close();
  }
});

test('SCC inventory paging: a failure on page two fails the whole refresh — no truncated list is banked', async () => {
  let inventoryErrors = 0;
  const run = await runAdapter(
    routed((req, res) => {
      const offset = Number(queryOf(req).get('offset'));
      if (offset === 0) {
        jsonOk(res, {
          count: 400,
          limit: 200,
          offset: 0,
          items: Array.from({ length: 200 }, (_, i) => device(i)),
        });
        return;
      }
      res.writeHead(500);
      res.end();
    }),
    {
      onInventoryError: () => {
        inventoryErrors += 1;
      },
    },
  );
  try {
    assert.equal(inventoryErrors, 1);
    assert.deepEqual(
      run.adapter.getDeviceInventory(),
      [],
      'page one alone must not be exposed as if it were the complete fleet',
    );
  } finally {
    await run.close();
  }
});
