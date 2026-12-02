import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapSccInventoryResponse } from '../../src/backends/scc/inventory-map.ts';
import { mapSccResponse } from '../../src/backends/scc/map.ts';
import { parseRfc3339Timestamp } from '../../src/backends/shared/certificate-time.ts';

const TUNNEL = [{ tunnelId: 't1', tunnelName: 'tunnel-one', tunnelState: 'TUNNEL_UP' }];

function entry(extra: Record<string, unknown>) {
  return {
    startTime: '2026-01-01T10:00:00Z',
    endTime: '2026-01-01T10:05:00Z',
    s2sVpnTunnelHealthMetrics: TUNNEL,
    ...extra,
  };
}

test('two health entries with the same uid and the same (empty) name are not silently merged — the second is dropped with a parse error', () => {
  for (const name of ['', undefined, '   ']) {
    const result = mapSccResponse([
      entry({ deviceUid: 'shared', ...(name !== undefined && { deviceName: name }) }),
      entry({
        deviceUid: 'shared',
        ...(name !== undefined && { deviceName: name }),
        s2sVpnTunnelHealthMetrics: [{ ...TUNNEL[0], tunnelState: 'TUNNEL_DOWN' }],
      }),
    ]);
    assert.equal(result.snapshots.length, 1, JSON.stringify(name));
    assert.equal(
      result.snapshots[0]?.s2sTunnels?.[0]?.tunnelState,
      'TUNNEL_UP',
      'the first entry wins',
    );
    assert.equal(result.parseErrors.length, 1, JSON.stringify(name));
    assert.match(result.parseErrors[0]?.message ?? '', /duplicate health entry/);
  }
});

test('HA peers (same deviceUid, different names) are NOT treated as duplicates', () => {
  const result = mapSccResponse([
    entry({ deviceUid: 'ha-pair', deviceName: 'peer-a' }),
    entry({ deviceUid: 'ha-pair', deviceName: 'peer-b' }),
  ]);
  assert.equal(result.snapshots.length, 2);
  assert.deepEqual(result.parseErrors, []);
});

test('a whitespace-only deviceName is the placeholder, like an empty one', () => {
  const result = mapSccResponse([entry({ deviceUid: 'u1', deviceName: ' \t ' })]);
  assert.equal(result.snapshots[0]?.deviceName, '<unknown>');
});

test('parseRfc3339Timestamp accepts the live ...Z shape, fractional seconds and numeric offsets', () => {
  const expected = '2026-12-13T05:15:44.000Z';
  for (const value of [
    '2026-12-13T05:15:44Z',
    '2026-12-13T05:15:44.000Z',
    '2026-12-13T05:15:44.0000000Z',
    '2026-12-13T05:15:44+00:00',
    '2026-12-13T07:15:44+02:00',
    '2026-12-13T00:15:44-05:00',
  ]) {
    assert.equal(parseRfc3339Timestamp(value)?.toISOString(), expected, value);
  }
  assert.equal(parseRfc3339Timestamp('2026-12-13T05:15:44.5Z')?.getUTCMilliseconds(), 500);
});

test('parseRfc3339Timestamp rejects calendar overflow, bad offsets, missing seconds, non-UTC-less forms and pre-1970 placeholders', () => {
  for (const value of [
    '2026-02-30T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-12-13T24:00:00Z',
    '2026-12-13T05:15Z',
    '2026-12-13T05:15:44',
    '2026-12-13T05:15:44+24:00',
    '2026-12-13T05:15:44+02:60',
    '2026-12-13 05:15:44Z',
    '0000-01-01T00:00:00Z',
    '1969-12-31T23:59:59Z',
    '',
    'not a date',
  ]) {
    assert.equal(parseRfc3339Timestamp(value), undefined, value);
  }
});

test('raVpnCertificateExpiryDate with fractional seconds or an offset now yields the series instead of a parse error', () => {
  for (const value of ['2026-12-13T05:15:44.000Z', '2026-12-13T05:15:44+00:00']) {
    const result = mapSccInventoryResponse({
      items: [
        {
          name: 'h',
          uid: 'u1',
          deviceType: 'CDFMC_MANAGED_FTD',
          raVpnCertificateExpiryDate: value,
        },
      ],
    });
    assert.deepEqual(result.parseErrors, [], value);
    assert.equal(
      result.snapshots[0]?.raVpnCertificateExpiresAt?.toISOString(),
      '2026-12-13T05:15:44.000Z',
    );
  }
});

test('a whitespace-only deviceRecordOnFmc.uid falls back to uidOnFmc instead of becoming the join key', () => {
  const result = mapSccInventoryResponse({
    items: [
      {
        name: 'h',
        uid: 'u1',
        deviceType: 'CDFMC_MANAGED_FTD',
        uidOnFmc: 'old-uid',
        deviceRecordOnFmc: { uid: '   ' },
      },
    ],
  });
  assert.equal(result.snapshots[0]?.uidOnFmc, 'old-uid');
});
