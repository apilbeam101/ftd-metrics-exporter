import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapDeviceCertificatesResponse } from '../../src/backends/shared/certificate-map.ts';

const DEVICE = { deviceUid: 'device-uid-1', deviceName: 'ftd-01' };
const lookup = (rawId: string) => (rawId === 'wire-id-1' ? DEVICE : undefined);

const UNREADABLE = {
  certificate: { name: '' },
  identityCertificateStatus: 'NOT_AVAILABLE',
  identityCertExpiryDate: '-',
};
const READABLE = {
  certificate: { name: '' },
  identityCertificateStatus: 'AVAILABLE',
  identityCertExpiryDate: '2027-01-01T00:00Z',
};

function map(certs: unknown[]) {
  return mapDeviceCertificatesResponse(
    { items: [{ id: 'wire-id-1', enrolledCertificates: certs }] },
    lookup,
  );
}

test('two unnamed certificates colliding on one label set: the one with a readable expiry is kept, whichever order they arrive in', () => {
  for (const [label, certs] of [
    ['unreadable first', [UNREADABLE, READABLE]],
    ['readable first', [READABLE, UNREADABLE]],
  ] as const) {
    const result = map([...certs]);
    assert.equal(result.snapshots.length, 1, label);
    assert.equal(result.snapshots[0]?.status, 'AVAILABLE', label);
    assert.equal(result.snapshots[0]?.expiresAt?.toISOString(), '2027-01-01T00:00:00.000Z', label);
    assert.equal(result.parseErrors.length, 1, `${label}: the collision must still be reported`);
  }
});

test('two unreadable certificates colliding keep the first; two readable ones keep the first', () => {
  const unreadable = map([UNREADABLE, UNREADABLE]);
  assert.equal(unreadable.snapshots.length, 1);
  assert.equal(unreadable.parseErrors.length, 1);

  const later = { ...READABLE, identityCertExpiryDate: '2030-06-01T00:00Z' };
  const readable = map([READABLE, later]);
  assert.equal(readable.snapshots.length, 1);
  assert.equal(readable.snapshots[0]?.expiresAt?.toISOString(), '2027-01-01T00:00:00.000Z');
});

test('NOT_AVAILABLE with a real date (not the "-" sentinel) is a contradiction parse error, matching the documented rule', () => {
  const result = map([
    {
      certificate: { name: 'c' },
      identityCertificateStatus: 'NOT_AVAILABLE',
      identityCertExpiryDate: '2027-01-01T00:00Z',
    },
  ]);
  assert.equal(result.snapshots.length, 0);
  assert.equal(result.parseErrors.length, 1);
  assert.match(result.parseErrors[0]?.message ?? '', /NOT_AVAILABLE but/);
});
