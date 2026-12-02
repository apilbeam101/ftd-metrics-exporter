import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapSccResponse, UNKNOWN_DEVICE_NAME } from '../../src/backends/scc/map.ts';
import { createTestRenderer } from './support/render.ts';

/**
 * SCC can return tunnel-only health entries carrying a valid `deviceUid` and
 * an empty `deviceName`, whose uid no other endpoint (inventory, per-device
 * or per-manager lookup, certificates, license) can resolve to a device. They
 * used to be dropped as parse errors, hiding real tunnels from every count;
 * they are now reported as `<unknown>` (DESIGN.md §4.6.4).
 */

const TUNNELS = [
  { tunnelId: 't1', tunnelName: 'tunnel-one', tunnelState: 'TUNNEL_UP' },
  { tunnelId: 't2', tunnelName: 'tunnel-two', tunnelState: 'TUNNEL_DOWN' },
];

function entry(extra: Record<string, unknown>) {
  return {
    startTime: '2026-01-01T10:00:00Z',
    endTime: '2026-01-01T10:05:00Z',
    s2sVpnTunnelHealthMetrics: TUNNELS,
    ...extra,
  };
}

test('an empty deviceName is reported as <unknown> with its tunnels intact and no parse error', () => {
  const result = mapSccResponse([entry({ deviceUid: 'uid-1', deviceName: '' })]);
  assert.deepEqual(result.parseErrors, []);
  assert.equal(result.snapshots.length, 1);
  assert.equal(result.snapshots[0]?.deviceUid, 'uid-1');
  assert.equal(result.snapshots[0]?.deviceName, UNKNOWN_DEVICE_NAME);
  assert.equal(result.snapshots[0]?.deviceName, '<unknown>');
  assert.equal(result.snapshots[0]?.s2sTunnels?.length, 2);
});

test('an absent deviceName is treated the same as an empty one', () => {
  const result = mapSccResponse([entry({ deviceUid: 'uid-1' })]);
  assert.deepEqual(result.parseErrors, []);
  assert.equal(result.snapshots[0]?.deviceName, UNKNOWN_DEVICE_NAME);
});

test('a deviceName of the wrong type is still a parse error and the entry is skipped', () => {
  for (const bad of [42, null, true, ['x'], { a: 1 }]) {
    const result = mapSccResponse([entry({ deviceUid: 'uid-1', deviceName: bad })]);
    assert.equal(result.snapshots.length, 0, JSON.stringify(bad));
    assert.equal(result.parseErrors.length, 1, JSON.stringify(bad));
    assert.equal(result.parseErrors[0]?.group, 'root', JSON.stringify(bad));
  }
});

test('a missing or empty deviceUid is still skipped, whatever the name — the placeholder never stands in for identity', () => {
  for (const deviceUid of [undefined, '', 7]) {
    const result = mapSccResponse([
      entry({ deviceName: 'ftd-1', ...(deviceUid !== undefined && { deviceUid }) }),
    ]);
    assert.equal(result.snapshots.length, 0, String(deviceUid));
    assert.equal(result.parseErrors.length, 1, String(deviceUid));
  }
});

test('a real device name is passed through untouched, including one that merely looks like the placeholder', () => {
  const result = mapSccResponse([
    entry({ deviceUid: 'uid-1', deviceName: 'ftd-1' }),
    entry({ deviceUid: 'uid-2', deviceName: 'unknown' }),
  ]);
  assert.deepEqual(
    result.snapshots.map((s) => s.deviceName),
    ['ftd-1', 'unknown'],
  );
});

test('two nameless devices with different uids render as two distinct sets of tunnel series, each under device_name="<unknown>"', async () => {
  const result = mapSccResponse([
    entry({ deviceUid: 'uid-1', deviceName: '' }),
    entry({ deviceUid: 'uid-2', deviceName: '' }),
    entry({ deviceUid: 'uid-3', deviceName: 'ftd-3' }),
  ]);
  const renderer = createTestRenderer();
  renderer.render(result.snapshots);
  const text = await renderer.text();
  const stateLines = text
    .split('\n')
    .filter((line) => line.startsWith('ftd_s2s_tunnel_state{') && line.includes('state="up"'));
  assert.equal(stateLines.length, 6, '3 devices x 2 tunnels');
  assert.equal(stateLines.filter((l) => l.includes('device_name="<unknown>"')).length, 4);
  assert.equal(
    new Set(
      stateLines
        .filter((l) => l.includes('<unknown>'))
        .map((l) => /device_uid="([^"]*)"/.exec(l)?.[1]),
    ).size,
    2,
    'the two placeholder-named devices stay distinguishable by device_uid',
  );
});
