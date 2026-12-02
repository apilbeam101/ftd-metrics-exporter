/**
 * `devices/certificates`' expiry fields use a third timestamp shape,
 * distinct from both scc/time.ts and license-time.ts — confirmed live
 * (2026-08-14) on both backends: ISO 8601 but at *minute* precision, no
 * seconds field (`"2034-07-16T14:23Z"`), though a seconds-bearing value is
 * accepted too since nothing in the live samples rules it out. The literal
 * string `"-"` is a separate, expected sentinel meaning "no expiry to report"
 * (paired with a `NOT_APPLICABLE` or `NOT_AVAILABLE` status on the same
 * component) — that is
 * handled by the caller (certificate-map.ts), not this parser, since it is
 * not a timestamp-shape problem.
 */
const CERT_EXPIRY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/;

const RFC3339_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * RFC 3339 `date-time` (Cisco's OpenAPI `format: date-time`), as used by
 * inventory fields such as `raVpnCertificateExpiryDate`: seconds required,
 * optional fractional seconds, `Z` or a numeric offset. More permissive than
 * `parseCertificateExpiry` on purpose — that one pins the one shape
 * `devices/certificates` was observed to send, whereas a documented
 * `date-time` field may legitimately arrive in any RFC 3339 form, and
 * rejecting `.000Z` or `+00:00` would make the series vanish. Calendar
 * overflow is still rejected by round-tripping the wall-clock components, and
 * a year before 1970 is rejected as a placeholder/zero-value rather than a
 * real expiry (it would otherwise read as "expired for decades" and fire a
 * critical alert).
 */
export function parseRfc3339Timestamp(value: string): Date | undefined {
  const match = RFC3339_PATTERN.exec(value);
  if (match === null) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second, fraction, zone] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string | undefined,
    string,
  ];
  if (Number(year) < 1970) {
    return undefined;
  }
  const wallClockMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const wallClock = new Date(wallClockMs);
  if (
    wallClock.getUTCFullYear() !== Number(year) ||
    wallClock.getUTCMonth() + 1 !== Number(month) ||
    wallClock.getUTCDate() !== Number(day) ||
    wallClock.getUTCHours() !== Number(hour) ||
    wallClock.getUTCMinutes() !== Number(minute) ||
    wallClock.getUTCSeconds() !== Number(second)
  ) {
    return undefined;
  }
  let offsetMs = 0;
  if (zone !== 'Z') {
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) {
      return undefined;
    }
    offsetMs = (zone.startsWith('-') ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  const fractionMs = fraction === undefined ? 0 : Math.floor(Number(`0.${fraction}`) * 1000);
  return new Date(wallClockMs - offsetMs + fractionMs);
}

export function parseCertificateExpiry(value: string): Date | undefined {
  const match = CERT_EXPIRY_PATTERN.exec(value);
  if (match === null) {
    return undefined;
  }
  const [, year, month, day, hour, minute, second] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
    string | undefined,
  ];
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  // Round-trip the parsed UTC components against the matched input digits —
  // `new Date()` silently rolls a calendar-overflow field (e.g. day 30 in a
  // 28-day February) into the next month rather than rejecting it, verified
  // directly (Opus review finding, 2026-08-14). Same check as
  // license-time.ts's parser, applied to this format's own capture groups.
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() + 1 !== Number(month) ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second ?? '0')
  ) {
    return undefined;
  }
  return date;
}
