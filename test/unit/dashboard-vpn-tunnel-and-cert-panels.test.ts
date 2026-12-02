import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { UNKNOWN_DEVICE_NAME } from '../../src/backends/scc/map.ts';

/**
 * Regression guards for the VPN-row rework: the dashboard could
 * not show how many tunnels were configured/up/down, and on a fleet with every
 * tunnel up it showed "No VPN data -- expected unless VPN is configured"
 * because the only count was `count(ftd_s2s_tunnel_state{state="down"} == 1)`,
 * which is an EMPTY result (not 0) when nothing is down. These tests check the
 * construct, not Grafana's rendering -- the rendering itself is verified live.
 */

interface Panel {
  title: string;
  type: string;
  targets?: Array<{ expr?: string; instant?: boolean }>;
  transformations?: Array<{ id: string; options?: Record<string, unknown> }>;
  fieldConfig?: {
    defaults?: { thresholds?: { steps?: Array<{ value: number | null; color: string }> } };
  };
  panels?: Panel[];
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const dashboard = JSON.parse(readFileSync(`${repoRoot}dashboards/ftd-health.json`, 'utf8')) as {
  panels: Panel[];
};
const alertsYaml = readFileSync(`${repoRoot}alerts/ftd-health.yaml`, 'utf8');

function allPanels(panels: Panel[]): Panel[] {
  return panels.flatMap((panel) => [panel, ...allPanels(panel.panels ?? [])]);
}

function panelByTitle(title: string): Panel {
  const matches = allPanels(dashboard.panels).filter((panel) => panel.title === title);
  assert.equal(matches.length, 1, `expected exactly one panel titled "${title}"`);
  return matches[0] as Panel;
}

const TUNNEL_COUNT_PANELS = [
  'Tunnels configured',
  'Tunnels up',
  'Tunnels down',
  'Tunnels unknown',
  'S2S tunnels down',
];

describe('VPN tunnel count panels', () => {
  it('no tunnel count is built on `count(... == 1)`, which is empty rather than 0 when nothing matches', () => {
    for (const title of TUNNEL_COUNT_PANELS) {
      const expr = panelByTitle(title).targets?.[0]?.expr ?? '';
      assert.ok(expr.includes('ftd_s2s_tunnel_state'), title);
      assert.doesNotMatch(expr, /==\s*1/, `${title}: ${expr}`);
    }
  });

  it('the stats count DISTINCT tunnels by tunnel_id: configured is a count, up is min-across-ends, down is max-across-ends', () => {
    const expr = (title: string) => panelByTitle(title).targets?.[0]?.expr ?? '';
    assert.ok(expr('Tunnels configured').startsWith('count(max by (tunnel_id) ('));
    assert.ok(expr('Tunnels up').startsWith('sum(min by (tunnel_id) ('));
    assert.ok(expr('Tunnels up').includes('state="up"'));
    for (const title of ['Tunnels down', 'S2S tunnels down']) {
      assert.ok(expr(title).startsWith('sum(max by (tunnel_id) ('), title);
      assert.ok(expr(title).includes('state="down"'), title);
    }
    const unknown = expr('Tunnels unknown');
    assert.ok(
      unknown.includes(expr('Tunnels configured')) &&
        unknown.includes(expr('Tunnels up')) &&
        unknown.includes(expr('Tunnels down')),
      'unknown must be configured - up - down so the four stats always partition the tunnels',
    );
  });

  it('no stat aggregates over per-device series, which would count a two-ended tunnel twice', () => {
    for (const title of TUNNEL_COUNT_PANELS) {
      const expr = panelByTitle(title).targets?.[0]?.expr ?? '';
      assert.ok(
        !expr.includes('by (device_uid, device_name, tunnel_id'),
        `${title} must aggregate by tunnel_id alone: ${expr}`,
      );
    }
  });

  it('every dashboard tunnel-count expression is the one promtool exercises in alerts/ftd-health.test.yaml', () => {
    const testYaml = readFileSync(`${repoRoot}alerts/ftd-health.test.yaml`, 'utf8');
    const substitute = (e: string) =>
      e.replaceAll('$job', '.+').replaceAll('$instance', '.+').replaceAll('$device', '.+');
    for (const title of TUNNEL_COUNT_PANELS) {
      const expr = substitute(panelByTitle(title).targets?.[0]?.expr ?? '');
      assert.ok(
        testYaml.includes(expr.replaceAll("'", "''")),
        `the promql_expr_test cases do not cover "${title}" as currently generated -- regenerate them (.scratch/gen-promql-tests.mjs pattern): ${expr}`,
      );
    }
  });

  it('the per-device table pivots state into columns with joinByLabels before deriving Configured, and Configured sums exactly up/down/unknown', () => {
    const panel = panelByTitle('S2S tunnels per device');
    const ids = panel.transformations?.map((t) => t.id) ?? [];
    assert.ok(ids.indexOf('joinByLabels') >= 0, 'must pivot with joinByLabels');
    assert.ok(
      ids.indexOf('joinByLabels') < ids.indexOf('calculateField'),
      'Configured is derived from the pivoted columns, so the pivot must come first',
    );
    assert.equal(
      ids.includes('merge'),
      false,
      '"merge" concatenates frames; it does not join them',
    );
    const join = panel.transformations?.find((t) => t.id === 'joinByLabels')?.options;
    assert.equal(join?.value, 'state');
    assert.deepEqual(join?.join, ['device_name', 'device_uid']);
    const calc = panel.transformations?.find((t) => t.id === 'calculateField')?.options;
    assert.deepEqual((calc?.reduce as { include?: string[] } | undefined)?.include, [
      'up',
      'down',
      'unknown',
    ]);
    assert.equal(calc?.alias, 'Configured');
    assert.equal(panel.targets?.length, 1, 'one target keeps every state on one query');
  });

  it('the per-device table fits its five columns in a half-width panel without a horizontal scrollbar', () => {
    // Grafana's default minimum column width is 150px; five of them overflow a
    // 12-column panel (~700px) and the last column (Unknown) scrolls out of
    // view. Invisible in a headless capture (no scrollbar), found only in a
    // real non-headless browser.
    const panel = panelByTitle('S2S tunnels per device') as Panel & {
      gridPos?: { w: number };
      fieldConfig?: {
        defaults?: { custom?: { minWidth?: number } };
        overrides?: Array<{
          matcher: { options: string };
          properties: Array<{ id: string; value: number }>;
        }>;
      };
    };
    const countMin = panel.fieldConfig?.defaults?.custom?.minWidth;
    const deviceMin = panel.fieldConfig?.overrides
      ?.find((o) => o.matcher.options === 'Device')
      ?.properties.find((p) => p.id === 'custom.minWidth')?.value;
    assert.ok(countMin !== undefined && countMin < 150, `count columns minWidth was ${countMin}`);
    assert.ok(deviceMin !== undefined, 'the Device column needs its own minWidth');
    const usableWidthPx = ((panel.gridPos?.w ?? 24) / 24) * 1500;
    assert.ok(
      deviceMin + 4 * countMin <= usableWidthPx,
      `${deviceMin} + 4 x ${countMin} overflows a ${usableWidthPx}px panel`,
    );
  });

  it('the per-device table lists identified devices only, while the problem list keeps the nameless far ends', () => {
    // A tunnel SCC reports without a device name (rendered as the placeholder
    // device) is the far end of a tunnel already counted on the named device at
    // the other end, so a healthy-state row for it only repeats a tunnel. It must
    // still be visible when it is the end that is down: the not-up table is not
    // filtered, and the distinct-tunnel stats include it.
    const perDevice = panelByTitle('S2S tunnels per device').targets?.[0]?.expr ?? '';
    assert.ok(perDevice.includes(`device_name!="${UNKNOWN_DEVICE_NAME}"`), perDevice);
    const notUp = panelByTitle('S2S tunnels not up').targets?.[0]?.expr ?? '';
    assert.ok(!notUp.includes(UNKNOWN_DEVICE_NAME), notUp);
    for (const title of TUNNEL_COUNT_PANELS) {
      const expr = panelByTitle(title).targets?.[0]?.expr ?? '';
      assert.ok(
        !expr.includes(UNKNOWN_DEVICE_NAME),
        `${title} must count the nameless far ends: ${expr}`,
      );
    }
  });

  it('the promtool cases cover the per-device and not-up expressions as currently generated', () => {
    const testYaml = readFileSync(`${repoRoot}alerts/ftd-health.test.yaml`, 'utf8');
    for (const title of ['S2S tunnels per device', 'S2S tunnels not up']) {
      const expr = (panelByTitle(title).targets?.[0]?.expr ?? '')
        .replaceAll('$job', '.+')
        .replaceAll('$instance', '.+')
        .replaceAll('$device', '.+');
      assert.ok(
        testYaml.includes(expr.replaceAll("'", "''")),
        `promql_expr_test does not cover "${title}" as generated -- regenerate the cases: ${expr}`,
      );
    }
  });

  it('the old "Tunnels currently down" count(... == 1) panel is gone, not left beside its replacement', () => {
    const titles = allPanels(dashboard.panels).map((panel) => panel.title);
    assert.equal(titles.includes('Tunnels currently down'), false);
  });
});

describe('RA VPN certificate expiry panel and alerts', () => {
  const DAY = 86400;

  it('the panel subtracts time() from the expiry timestamp so negative means already expired', () => {
    const expr = panelByTitle('RA VPN certificate expiry').targets?.[0]?.expr ?? '';
    assert.match(expr, /ftd_ravpn_certificate_expiry_timestamp_seconds\{.*\}\)? - time\(\)/);
  });

  it('the panel thresholds are red below 7 days, orange below 30, green above — the same horizons the alerts use', () => {
    const steps =
      panelByTitle('RA VPN certificate expiry').fieldConfig?.defaults?.thresholds?.steps ?? [];
    assert.deepEqual(
      steps.map((step) => [step.color, step.value]),
      [
        ['red', null],
        ['orange', 7 * DAY],
        ['green', 30 * DAY],
      ],
    );
    const warning = /FtdRaVpnCertificateExpiringSoon[\s\S]*?< 30 \* 86400/.exec(alertsYaml);
    const critical = /FtdRaVpnCertificateExpiryImminent[\s\S]*?< 7 \* 86400/.exec(alertsYaml);
    assert.ok(warning, 'the warning alert must use the 30-day horizon the panel shows');
    assert.ok(critical, 'the critical alert must use the 7-day horizon the panel shows');
  });

  it('both alerts are present, with the critical one also covering an already-expired certificate', () => {
    assert.match(alertsYaml, /alert: FtdRaVpnCertificateExpiringSoon/);
    assert.match(alertsYaml, /alert: FtdRaVpnCertificateExpiryImminent/);
    const critical = alertsYaml.slice(
      alertsYaml.indexOf('alert: FtdRaVpnCertificateExpiryImminent'),
    );
    assert.match(critical, /< 7 \* 86400/);
    assert.doesNotMatch(
      critical.slice(0, critical.indexOf('annotations:')),
      />\s*0/,
      'a lower bound would stop the alert firing once the certificate has expired',
    );
  });
});
