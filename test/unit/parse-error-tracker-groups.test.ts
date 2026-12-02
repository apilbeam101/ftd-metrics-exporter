import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createParseErrorTracker, feedsHealthParseTracker } from '../../src/poller/poller.ts';

/**
 * The health parse-error tracker answers "did this cycle's HEALTH fetch resolve
 * to zero devices only because parsing failed". Inventory, license and
 * certificate errors come from separate upstream calls and must never feed it:
 * otherwise an all-unreachable fleet (a legitimately empty health poll) plus a
 * certificate or license hiccup would be reported as a failed poll.
 */

test('inventory, license and certificate parse errors do not feed the health tracker', () => {
  for (const group of ['inventory', 'license', 'certificate']) {
    assert.equal(feedsHealthParseTracker({ group }), false, group);
  }
});

test('every health group, and the root group, does feed it', () => {
  for (const group of [
    'root',
    'cpu',
    'memory',
    'disk',
    'interfaces',
    'ha',
    'chassis',
    'raVpn',
    's2sVpn',
    'startTime',
    'endTime',
    'some-future-group',
  ]) {
    assert.equal(feedsHealthParseTracker({ group }), true, group);
  }
});

test('the tracker counts only what the predicate lets through, and resets per cycle', () => {
  const tracker = createParseErrorTracker();
  for (const group of ['root', 'certificate', 'license', 'inventory', 'cpu']) {
    if (feedsHealthParseTracker({ group })) {
      tracker.record();
    }
  }
  assert.equal(tracker.consumeSinceLastCycle(), 2);
  assert.equal(tracker.consumeSinceLastCycle(), 0);
});
