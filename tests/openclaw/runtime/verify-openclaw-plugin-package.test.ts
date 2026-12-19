import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

const { verifyOpenClawPluginPackage } = require('../../../scripts/openclaw/verify-openclaw-plugin-package.cjs') as {
  verifyOpenClawPluginPackage: (plugin: { id: string; npm: string; version: string }, packageRoot: string) => Record<string, string>;
};

const roots: string[] = [];
const createPackage = (packageJson: Record<string, unknown>, pluginManifest: Record<string, unknown> | null) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-plugin-package-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(packageJson));
  if (pluginManifest) fs.writeFileSync(path.join(root, 'openclaw.plugin.json'), JSON.stringify(pluginManifest));
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const pinned = {
  id: 'openclaw-weixin',
  npm: '@tencent-weixin/openclaw-weixin',
  version: '2.4.10',
};

test('accepts the pinned Tencent Weixin package and channel manifest', () => {
  const root = createPackage(
    { name: pinned.npm, version: pinned.version },
    { id: pinned.id, version: pinned.version, channels: [pinned.id] },
  );
  expect(verifyOpenClawPluginPackage(pinned, root)).toEqual({
    packageName: pinned.npm,
    version: pinned.version,
    manifestId: pinned.id,
  });
});

test.each([
  [{ name: 'unexpected-package', version: pinned.version }, { id: pinned.id, channels: [pinned.id] }],
  [{ name: pinned.npm, version: '2.4.9' }, { id: pinned.id, channels: [pinned.id] }],
  [{ name: pinned.npm, version: pinned.version }, { id: 'another-plugin', channels: [pinned.id] }],
  [{ name: pinned.npm, version: pinned.version }, { id: pinned.id, channels: ['another-channel'] }],
] as const)('rejects a package or manifest identity mismatch', (packageJson, pluginManifest) => {
  const root = createPackage(packageJson, pluginManifest);
  expect(() => verifyOpenClawPluginPackage(pinned, root)).toThrow();
});

test('requires a plugin manifest for the Tencent Weixin channel', () => {
  const root = createPackage({ name: pinned.npm, version: pinned.version }, null);
  expect(() => verifyOpenClawPluginPackage(pinned, root)).toThrow(/missing openclaw\.plugin\.json/u);
});
