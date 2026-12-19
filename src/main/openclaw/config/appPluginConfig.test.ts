import { expect, test } from 'vitest';

import { OpenClawExtensionId } from '../../../shared/plugins/nativeIds';

import { isUserToggleableBundledPlugin } from './plugins/extensionInventory';
import {
  buildDefaultOpenClawPluginEntries,
  mergeOpenClawPluginConfig,
} from './plugins/pluginProjection';

test.each([false, true])('preserves declared desktop user settings while replacing managed roster (enabled=%s)', enabled => {
  const id = 'example-desktop-owner';
  const existing = { entries: { [id]: { enabled, config: { limit: 7, availableAgentIds: ['retired'] } } } };
  const projected = { [id]: { config: { availableAgentIds: ['current'] } } };
  expect(mergeOpenClawPluginConfig(existing, projected, [], null, [id]).entries).toEqual({ [id]: { enabled, config: { limit: 7, availableAgentIds: ['current'] } } });
  const policies = { [id]: { defaultEnabled: true, userToggleable: true } };
  expect(buildDefaultOpenClawPluginEntries(() => true, policies)[id]).toEqual({ enabled: true });
  expect(isUserToggleableBundledPlugin(id, policies)).toBe(true);
  expect(isUserToggleableBundledPlugin(id)).toBe(false);
});


test('preinstalled Weixin channel defaults on and preserves an explicit opt-out', () => {
  const id = OpenClawExtensionId.WEIXIN;
  const defaults = buildDefaultOpenClawPluginEntries(candidate => candidate === id);
  expect(defaults[id]).toEqual({ enabled: true });
  expect(isUserToggleableBundledPlugin(id)).toBe(true);
  expect(mergeOpenClawPluginConfig(
    { entries: { [id]: { enabled: false, config: { botAgent: 'custom' } } } },
    {}, [], [id],
  ).entries).toMatchObject({ [id]: { enabled: false, config: { botAgent: 'custom' } } });
});
