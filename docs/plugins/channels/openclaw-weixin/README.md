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

Credentials are local OpenClaw state, separate from the plugin package cache and the Git worktree. Rebuilding or replacing the plugin must not delete the OpenClaw state directory. Never commit account tokens, QR payloads, session files, or user profile data. If an existing installation has already completed this command successfully, retain its authorization; do not rescan merely because the application or plugin is upgraded. Re-login only when the stored authorization expires or is revoked; QR login is not part of every application startup.

## Configuration and user controls

The channel is enabled by default when bundled. It is marked user-toggleable,
and configuration projection must preserve an explicit user disablement and
existing channel configuration across syncs. Do not overwrite account
credentials or channel-specific settings during config projection.

The host's managed session projection already sets `session.dmScope` to `per-account-channel-peer`; keep this invariant. OpenClaw therefore scopes direct messages by account, channel, and peer. Never flatten messages from different Weixin accounts or peers into one conversation. This is also the upstream plugin's recommended scope for multiple accounts.

## Message delivery and subagents

Inbound and outbound channel delivery remains owned by the official plugin and OpenClaw Gateway. The Gateway creates the requester session for each Weixin peer; JustDo's existing native Subagent lifecycle records child sessions against that requester. Completion announcements must use the native requester-session route, not a guessed chat ID, display name, process-local queue, or a second transcript store. The native `session.dmScope` invariant keeps account/channel/peer conversations isolated.

The verified outbound path is the Gateway `send` RPC. It targets one channel, account
and peer, requires an idempotency key, and resolves to a delivery payload that carries
the platform message id. The official plugin returns a message id for every accepted
outbound message, so a successful send produces a real receipt; the plugin resolves the
stored reply context token for the account and peer itself and still delivers when no
context token is available. JustDo never reads Weixin credentials and never calls the
plugin internals directly.

Do not add a parallel `factQueue` transport for child completion: it would duplicate the Gateway's native announce path and could misroute or double-send results. JustDo's desktop subagent panel continues to read lifecycle and progress from native session lineage. A source-level progress bridge is now wired into the Gateway agent-event path: it forwards only incremental child assistant deltas, verifies parent/child rows and session incarnation through `sessions.describe`, requires the parent's persisted Weixin `deliveryContext`, and sends through the Gateway's supported `send` RPC with account, peer, optional thread, and an idempotency key. Missing or ambiguous route/ancestry data fails closed. Native OpenClaw announce remains the sole final-result delivery path. This source integration still requires live Windows/Weixin acceptance; see [Subagent progress delivery boundary](../../developer-integration/subagent-progress-delivery.md).

This separation also keeps the model transport distinct: the existing DeepSeek ACP harness uses `@deepseek-ai/dsh` and an API key/base URL. It is not a browser-session provider and does not reuse a logged-in DeepSeek webpage. DeepSeek/Qwen/ChatGPT web-session providers require a separate browser-backed adapter with explicit tab ownership, login-state checks, DOM readiness, cancellation, timeout, and output validation; do not silently route those requests through the API harness or claim web-login reuse.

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
