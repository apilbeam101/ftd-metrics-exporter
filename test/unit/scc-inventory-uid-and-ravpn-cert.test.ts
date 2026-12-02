import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Counter, Registry } from 'prom-client';
import { mapSccInventoryResponse } from '../../src/backends/scc/inventory-map.ts';
import type { DeviceInventoryEntry } from '../../src/domain/device-inventory.ts';
import { KNOWN_INTERFACE_TYPE_VALUES } from '../../src/domain/enums.ts';
import { classifyInterfaceType } from '../../src/metrics/enum-render.ts';
import { renderDeviceInventoryMetrics } from '../../src/metrics/inventory-collector.ts';
import { createDeviceInventoryMetrics } from '../../src/metrics/inventory-metrics.ts';

/**
 * DESIGN.md §4.6.4: `deviceRecordOnFmc.uid` preferred over the deprecated
 * `uidOnFmc` (spec v1.23.0), and `raVpnCertificateExpiryDate` exposed as
 * `ftd_ravpn_certificate_expiry_timestamp_seconds`.
 */

function ftd(extra: Record<string, unknown>) {
  return { name: 'ftd-01', uid: 'u1', deviceType: 'CDFMC_MANAGED_FTD', ...extra };
}

test('deviceRecordOnFmc.uid is preferred over uidOnFmc when both are present and differ', () => {
  const result = mapSccInventoryResponse({
    items: [ftd({ uidOnFmc: 'old-uid', deviceRecordOnFmc: { uid: 'new-uid', link: 'https://x' } })],
  });
  assert.equal(result.snapshots[0]?.uidOnFmc, 'new-uid');
  assert.deepEqual(result.parseErrors, []);
});

test('uidOnFmc is the fallback when deviceRecordOnFmc is absent, has no uid, or has an empty uid', () => {
  for (const deviceRecordOnFmc of [undefined, {}, { uid: '' }]) {
    const result = mapSccInventoryResponse({
      items: [
        ftd({
          uidOnFmc: 'old-uid',
          ...(deviceRecordOnFmc !== undefined && { deviceRecordOnFmc }),
        }),
      ],
    });
    assert.equal(result.snapshots[0]?.uidOnFmc, 'old-uid', JSON.stringify(deviceRecordOnFmc));
    assert.deepEqual(result.parseErrors, [], JSON.stringify(deviceRecordOnFmc));
  }
});

test('a malformed deviceRecordOnFmc is reported but falls back to uidOnFmc, so the certificate join key is not lost', () => {
  for (const bad of ['a-string', 42, ['x'], { uid: 7 }]) {
    const result = mapSccInventoryResponse({
      items: [ftd({ uidOnFmc: 'old-uid', deviceRecordOnFmc: bad })],
    });
    assert.equal(result.snapshots[0]?.uidOnFmc, 'old-uid', JSON.stringify(bad));
    assert.equal(result.parseErrors.length, 1, JSON.stringify(bad));
    assert.match(result.parseErrors[0]?.message ?? '', /deviceRecordOnFmc/);
  }
});

test('deviceRecordOnFmc.uid alone (no uidOnFmc on the wire at all) still yields the join key', () => {
  const result = mapSccInventoryResponse({
    items: [ftd({ deviceRecordOnFmc: { uid: 'only-new' } })],
  });
  assert.equal(result.snapshots[0]?.uidOnFmc, 'only-new');
});

test('raVpnCertificateExpiryDate (live shape, ISO ...Z) parses to a Date; absent leaves the field unset', () => {
  const result = mapSccInventoryResponse({
    items: [
      ftd({ raVpnCertificateExpiryDate: '2026-12-13T05:15:44Z' }),
      { name: 'plain', uid: 'u2', deviceType: 'CDFMC_MANAGED_FTD' },
    ],
  });
  assert.equal(
    result.snapshots[0]?.raVpnCertificateExpiresAt?.toISOString(),
    '2026-12-13T05:15:44.000Z',
  );
  assert.equal('raVpnCertificateExpiresAt' in (result.snapshots[1] ?? {}), false);
  assert.deepEqual(result.parseErrors, []);
});

test('an unparseable or wrong-typed raVpnCertificateExpiryDate is a parse error, leaves the field unset, and keeps the device', () => {
  for (const bad of ['13/12/2026', '2026-02-30T00:00:00Z', 1_800_000_000, null]) {
    const result = mapSccInventoryResponse({ items: [ftd({ raVpnCertificateExpiryDate: bad })] });
    assert.equal(result.snapshots.length, 1, JSON.stringify(bad));
    assert.equal(
      'raVpnCertificateExpiresAt' in (result.snapshots[0] ?? {}),
      false,
      JSON.stringify(bad),
    );
    assert.equal(result.parseErrors.length, 1, JSON.stringify(bad));
    assert.match(result.parseErrors[0]?.message ?? '', /raVpnCertificateExpiryDate/);
  }
});

function harness() {
  const registry = new Registry();
  const metrics = createDeviceInventoryMetrics(registry);
  const unknownEnumTotal = new Counter({
    name: 'test_unknown_enum_total',
    help: 'test-only',
    labelNames: ['metric', 'value'],
    registers: [],
  });
  return { metrics, unknownEnumTotal };
}

test('collector: ftd_ravpn_certificate_expiry_timestamp_seconds renders only for a device with an expiry, in epoch seconds, and re-render resets it', async () => {
  const { metrics, unknownEnumTotal } = harness();
  const withExpiry: DeviceInventoryEntry = {
    deviceUid: 'u1',
    deviceName: 'headend',
    raVpnCertificateExpiresAt: new Date('2026-12-13T05:15:44Z'),
  };
  const plain: DeviceInventoryEntry = { deviceUid: 'u2', deviceName: 'plain' };

  const both = renderDeviceInventoryMetrics({ metrics, unknownEnumTotal }, [withExpiry, plain]);
  const expiry = await metrics.raVpnCertificateExpiryTimestampSeconds.get();
  assert.equal(expiry.values.length, 1, 'a non-headend device must have no series, not a zero');
  assert.deepEqual(expiry.values[0]?.labels, { device_uid: 'u1', device_name: 'headend' });
  assert.equal(expiry.values[0]?.value, new Date('2026-12-13T05:15:44Z').getTime() / 1000);

  const without = renderDeviceInventoryMetrics({ metrics, unknownEnumTotal }, [
    { deviceUid: 'u1', deviceName: 'headend' },
    plain,
  ]);
  assert.equal(
    both.seriesCount - without.seriesCount,
    1,
    'the expiry series counts toward the cardinality tripwire',
  );
  assert.equal(
    (await metrics.raVpnCertificateExpiryTimestampSeconds.get()).values.length,
    0,
    'a re-render without the expiry must remove the stale series',
  );
});

test('interface types seen live on hardware appliances (Internal-Control, Internal-Data, GigabitEthernet) are recognized', () => {
  for (const type of ['Internal-Control', 'Internal-Data', 'GigabitEthernet']) {
    assert.ok(KNOWN_INTERFACE_TYPE_VALUES.includes(type), type);
    assert.deepEqual(classifyInterfaceType(type), { label: type }, type);
  }
  assert.deepEqual(classifyInterfaceType('Brand-New'), {
    label: 'Brand-New',
    unrecognizedRawValue: 'Brand-New',
  });
});
