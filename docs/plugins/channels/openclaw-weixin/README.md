# Tencent Weixin channel integration

## Decision and ownership

JustDo bundles the official Tencent OpenClaw channel plugin
`@tencent-weixin/openclaw-weixin` at the exact stable version `2.4.10`.
The package is MIT-licensed and declares OpenClaw peer dependency
`>=2026.5.12`; the repository currently pins OpenClaw `2026.12.10`.
Do not substitute the beta 3.x line without a separate compatibility review.

The plugin owns the Weixin transport, QR authorization, credential storage,
long polling, media conversion, channel pairing and native channel session
routing. JustDo must not reimplement the Weixin protocol or automate the
desktop WeChat UI. Messages enter the existing OpenClaw Gateway and continue
through the native JustDo session/runtime. This preserves OpenClaw's channel
and per-peer session isolation rather than creating a second transcript store
or a parallel Agent runtime.

## Build and packaging

The root `package.json` declares the exact plugin package and version under
`openclaw.plugins`. The existing `openclaw:plugins` preparation step downloads
it into `vendor/openclaw-plugins/openclaw-weixin` and copies it into
`vendor/openclaw-runtime/current/dist/extensions/openclaw-weixin`.
The runtime extension prune policy keeps this extension. The installer verifies the npm package name and exact version, then verifies the extension manifest ID and declared channel before copying both fresh downloads and cache hits into the runtime. A malformed or stale cache therefore fails closed instead of silently producing a partially registered channel. Keep the package
declaration and prune policy in sync; the pruning regression test verifies
that every preinstalled plugin is not listed for removal.

The package is installed after the OpenClaw runtime is assembled and before
runtime pruning. Do not add it as an application dependency or vendor its
source into the Electron renderer. The installer uses npm's package integrity
and the exact version in the package declaration; the plugin's own runtime
dependencies are installed by the existing installer.

## First-time login on Windows

1. Build/prepare the OpenClaw runtime using the repository's existing
   `npm run openclaw:runtime:win-x64` workflow (or the matching target).
2. From the JustDo repository root, run:

   ```powershell
   node vendor\openclaw-runtime\current\openclaw.mjs channels login --channel openclaw-weixin
   ```

3. Scan the displayed QR code with WeChat and approve the login.
4. Start/restart JustDo's normal Gateway lifecycle and verify the channel
   through the native OpenClaw channel status command.

Credentials are local runtime state. Never commit account tokens, QR payloads,
session files, or user profile data. Re-login only when the stored authorization
expires or is revoked; do not make QR login part of every application startup.

## Configuration and user controls

The channel is enabled by default when bundled. It is marked user-toggleable,
and configuration projection must preserve an explicit user disablement and
existing channel configuration across syncs. Do not overwrite account
credentials or channel-specific settings during config projection.

For multiple accounts, use the upstream plugin's account-aware session
isolation guidance. Keep direct-message scope at account + channel + peer;
never flatten messages from different Weixin accounts or peers into one
conversation.

## Message delivery and subagents

Inbound and outbound channel delivery remains owned by the official plugin
and OpenClaw Gateway. Parent and child Agent execution remains owned by
JustDo's existing native Gateway session lifecycle. A child Agent must not
send a message to an arbitrary chat based on display name or a process-local
queue. Any future progress bridge must carry the originating native session,
channel account and peer identity, and must reject ambiguous or stale
identities. This initial integration does not introduce a separate subagent
message transport.

## Validation and acceptance boundary

Repository-level checks cover the pinned package declaration, default enable
policy, preservation of user opt-out/configuration, and retention through
runtime pruning. The build installer path is the same cross-platform plugin
installer used by the existing bundled plugin.

A successful QR login command proves authorization only. Before declaring
end-to-end acceptance, validate on Windows with the actual packaged runtime:
inbound text, outbound reply, two-peer isolation, restart/reconnect, duplicate
delivery behavior, media handling, and a child-Agent result returning through
the originating conversation. These device/network-dependent checks are not
claimed by source-only tests.

## Upstream references

- [Tencent OpenClaw Weixin plugin](https://github.com/Tencent/openclaw-weixin)
- [npm package and stable release](https://www.npmjs.com/package/@tencent-weixin/openclaw-weixin)
