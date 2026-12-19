'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Validate a preinstalled OpenClaw extension before it is copied into the
 * runtime. The package cache is not trusted solely because its cache marker
 * matches: package and plugin manifests must agree with the repository pin.
 */
function verifyOpenClawPluginPackage(plugin, packageRoot) {
  const packagePath = path.join(packageRoot, 'package.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  } catch (error) {
    throw new Error(`Plugin ${plugin.id} has no readable package.json: ${error.message}`);
  }

  if (manifest.name !== plugin.npm) {
    throw new Error(`Plugin ${plugin.id} package name mismatch: expected ${plugin.npm}, received ${manifest.name || 'missing'}.`);
  }
  if (manifest.version !== plugin.version) {
    throw new Error(`Plugin ${plugin.id} package version mismatch: expected ${plugin.version}, received ${manifest.version || 'missing'}.`);
  }

  const pluginManifestPath = path.join(packageRoot, 'openclaw.plugin.json');
  if (!fs.existsSync(pluginManifestPath)) {
    if (plugin.id === 'openclaw-weixin') {
      throw new Error('Tencent Weixin package is missing openclaw.plugin.json.');
    }
    return { packageName: manifest.name, version: manifest.version };
  }

  let pluginManifest;
  try {
    pluginManifest = JSON.parse(fs.readFileSync(pluginManifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Plugin ${plugin.id} has an invalid openclaw.plugin.json: ${error.message}`);
  }
  if (pluginManifest.id !== plugin.id) {
    throw new Error(`Plugin ${plugin.id} manifest ID mismatch: received ${pluginManifest.id || 'missing'}.`);
  }
  if (plugin.id === 'openclaw-weixin' &&
      (!Array.isArray(pluginManifest.channels) || !pluginManifest.channels.includes('openclaw-weixin'))) {
    throw new Error('Tencent Weixin manifest does not register the openclaw-weixin channel.');
  }
  return { packageName: manifest.name, version: manifest.version, manifestId: pluginManifest.id };
}

module.exports = { verifyOpenClawPluginPackage };
