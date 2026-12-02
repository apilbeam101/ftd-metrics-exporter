import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Counter, Registry } from 'prom-client';
import { mapDeviceCertificatesResponse } from '../../src/backends/shared/certificate-map.ts';
import type { DeviceCertificateEntry } from '../../src/domain/certificate-status.ts';
import { CERTIFICATE_STATUS_VALUES } from '../../src/domain/enums.ts';
import { renderCertificateMetrics } from '../../src/metrics/certificate-collector.ts';
import { createCertificateMetrics } from '../../src/metrics/certificate-metrics.ts';
import { classifyCertificateStatus } from '../../src/metrics/enum-render.ts';

/**
 * `NOT_AVAILABLE` + the "-" sentinel: seen live on PKCS12 enrollments whose
 * expiry FMC could not read. Previously rejected as a parse error on every
 * poll cycle; now rendered as a status-only series so
 * the blind spot is visible (DESIGN.md §4.6.4).
 */

const DEVICE = { deviceUid: 'device-uid-1', deviceName: 'ftd-01' };
const lookup = (rawId: string) => (rawId === 'wire-id-1' ? DEVICE : undefined);

function mapOne(cert: Record<string, unknown>) {
  return mapDeviceCertificatesResponse(
    { items: [{ id: 'wire-id-1', enrolledCertificates: [cert] }] },
    lookup,
  );
}

test('mapper: NOT_AVAILABLE with the "-" sentinel yields an entry with NO expiresAt — no parse error, no placeholder date', () => {
  const result = mapDeviceCertificatesResponse(
    {
      items: [
        {
          id: 'wire-id-1',
          enrolledCertificates: [
            {
              certificate: { name: 'pkcs12-cert' },
              enrollmentType: 'PKCS12',
              caCertificateStatus: 'AVAILABLE',
              caCertExpiryDate: '2027-12-16T11:46Z',
              identityCertificateStatus: 'NOT_AVAILABLE',
              identityCertExpiryDate: '-',
            },
          ],
        },
      ],
    },
    lookup,
  );
  assert.deepEqual(result.parseErrors, []);
  assert.equal(result.snapshots.length, 2);
  const identity = result.snapshots.find((entry) => entry.certType === 'identity');
  assert.equal(identity?.status, 'NOT_AVAILABLE');
  assert.equal(identity?.certName, 'pkcs12-cert');
  assert.equal(identity !== undefined && 'expiresAt' in identity, false);
  const ca = result.snapshots.find((entry) => entry.certType === 'ca');
  assert.equal(ca?.expiresAt?.toISOString(), '2027-12-16T11:46:00.000Z');
});

test('mapper: NOT_AVAILABLE with a missing expiry is still an inconsistency parse error', () => {
  const result = mapOne({
    certificate: { name: 'c' },
    identityCertificateStatus: 'NOT_AVAILABLE',
  });
  assert.equal(result.snapshots.length, 0);
  assert.match(result.parseErrors[0]?.message ?? '', /inconsistently present/);
});

test('mapper: the "-" sentinel on AVAILABLE or an unrecognized status is still a contradiction', () => {
  for (const status of ['AVAILABLE', 'SOMETHING_NEW']) {
    const result = mapOne({
      certificate: { name: 'c' },
      identityCertificateStatus: status,
      identityCertExpiryDate: '-',
    });
    assert.equal(result.snapshots.length, 0, status);
    assert.match(result.parseErrors[0]?.message ?? '', /sentinel/, status);
  }
});

test('mapper: NOT_APPLICABLE is unchanged — still dropped entirely, not rendered as an unavailable entry', () => {
  const result = mapOne({
    certificate: { name: 'c' },
    caCertificateStatus: 'NOT_APPLICABLE',
    caCertExpiryDate: '-',
  });
  assert.deepEqual(result.parseErrors, []);
  assert.deepEqual(result.snapshots, []);
});

test('mapper: two NOT_AVAILABLE components rendering to the same (cert_name, cert_type) are deduped like any other collision', () => {
  const unavailable = {
    certificate: { name: '' },
    identityCertificateStatus: 'NOT_AVAILABLE',
    identityCertExpiryDate: '-',
  };
  const result = mapDeviceCertificatesResponse(
    { items: [{ id: 'wire-id-1', enrolledCertificates: [unavailable, unavailable] }] },
    lookup,
  );
  assert.equal(result.snapshots.length, 1);
  assert.equal(result.parseErrors.length, 1);
});

test('enum: NOT_AVAILABLE is a recognized certificate status (renders "not_available", no unknown-enum flag)', () => {
  assert.ok((CERTIFICATE_STATUS_VALUES as readonly string[]).includes('NOT_AVAILABLE'));
  assert.deepEqual(classifyCertificateStatus('NOT_AVAILABLE'), { label: 'not_available' });
  assert.deepEqual(classifyCertificateStatus('BRAND_NEW'), {
    label: 'unknown',
    unrecognizedRawValue: 'BRAND_NEW',
  });
});

test('collector: a NOT_AVAILABLE entry renders status="not_available" and NO expiry series; the AVAILABLE sibling is unaffected', async () => {
  const registry = new Registry();
  const metrics = createCertificateMetrics(registry);
  const unknownEnumTotal = new Counter({
    name: 'test_unknown_enum_total',
    help: 'test-only',
    labelNames: ['metric', 'value'],
    registers: [],
  });
  const entries: DeviceCertificateEntry[] = [
    {
      deviceUid: 'u1',
      deviceName: 'ftd-01',
      certName: 'pkcs12-cert',
      certType: 'identity',
      status: 'NOT_AVAILABLE',
    },
    {
      deviceUid: 'u1',
      deviceName: 'ftd-01',
      certName: 'pkcs12-cert',
      certType: 'ca',
      status: 'AVAILABLE',
      expiresAt: new Date('2028-01-13T14:15:00Z'),
    },
  ];
  const result = renderCertificateMetrics({ metrics, unknownEnumTotal }, entries);
  assert.equal(result.seriesCount, 3, 'one expiry (ca) + two status_info');

  const expiry = await metrics.expiryTimestampSeconds.get();
  assert.deepEqual(
    expiry.values.map((v) => v.labels.cert_type),
    ['ca'],
    'the unavailable identity component must have no expiry series at all, not a zero',
  );
  const status = await metrics.statusInfo.get();
  const identityStatus = status.values.find((v) => v.labels.cert_type === 'identity');
  assert.equal(identityStatus?.labels.status, 'not_available');
  assert.equal(identityStatus?.value, 1);
  assert.equal((await unknownEnumTotal.get()).values.length, 0);
});
