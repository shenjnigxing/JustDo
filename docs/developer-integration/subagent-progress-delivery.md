# Subagent progress delivery boundary

OpenClaw owns child-session ancestry and terminal completion. A child result must
continue to use the native requester-session announce path. Progress notifications
must never duplicate the final answer.

## Implemented path

The main-process Gateway event handler now forwards normalized native agent events
to `SubagentProgressGatewayDelivery`. The delivery adapter:

1. accepts only `agent` events with `stream: "assistant"` and a non-empty
   incremental `data.delta`; it never forwards cumulative snapshots, thinking,
   tool output, `session.tool`, or terminal chat/announce events;
2. requires native `sessionKey`, `sessionId`, `runId`, `agentSeq`, and
   `spawnedBy` identity;
3. resolves the exact parent and child rows through `sessions.describe`, checks
   the child session incarnation and its persisted `spawnedBy` /
   `parentSessionKey` ancestry, and resolves the display label from that row;
4. accepts only a parent `deliveryContext` whose channel is
   `openclaw-weixin` and which contains both `accountId` and `to`;
5. sends through the Gateway's supported `send` RPC, preserving account, peer,
   and optional thread, with a SHA-256 idempotency key derived from the native
   event identity; and
6. retires the progress run when its native lifecycle reaches `end` or `error`.

The code does not parse recipients from session-key suffixes or model output.
If the parent delivery context or child ancestry is missing, stale, or ambiguous,
the event is dropped. No separate Weixin protocol implementation is introduced.

### Verified Gateway contracts

The route and receipt rules were checked against the pinned OpenClaw runtime and
the official Tencent Weixin channel plugin:

- `sessions.describe` resolves to the session row itself. The inbound route is
  read from the persisted `deliveryContext` (`channel`, `accountId`, `to`,
  optional `threadId`). The conversation type comes from the row's
  `chatType`, then `route.target.chatType`, then `origin.chatType`;
  `peerKind` is only the last fallback because it carries the route peer
  shape, not the conversation type.
- The `send` RPC is the direct outbound-delivery method. Its request is a
  closed object: `to` is required, `message`, `channel`, `accountId`,
  `threadId` are optional, and `idempotencyKey` is required. The Gateway
  resolves the method result to the delivery payload
  (`runId`, `messageId`, `channel`). A receipt without a message id, or a
  receipt reported for a different channel, is not evidence of delivery and the
  send is treated as failed.
- The Tencent plugin returns `messageId` for every accepted outbound message
  (its own client id, plus the server message id when the platform supplies
  one), so a successful `send` produces a real receipt. The plugin resolves
  the stored reply context token per account and peer itself and still sends
  when no context token is available.

## Admission and retry primitives

- \`createSubagentProgressGate\` validates exact requester and child-session
  identities, run IDs, event kinds, content bounds, and monotonic sequence numbers.
- Duplicate, out-of-order, replacement-session, and retired-run events are rejected.
- \`createSubagentProgressDispatcher\` binds an immutable channel/account/peer route.
  It deduplicates concurrent and delivered events, passes an idempotency key to the
  transport, and requires a message receipt.
- A failed transport attempt can be retried with the same admitted envelope.
  Successful delivery cannot be replayed through the same dispatcher.
- The display prefix is \`🤖 [子 Agent · name]\`.

## Delivery boundary

Only incremental child commentary is sent as progress. The final result remains
owned by OpenClaw's native requester-session announce path. Do not add a second
completion send, duplicate SQLite transcript, or parallel \`factQueue\` authority.

The implementation is source-wired but has not yet been verified against a live
Windows Gateway and Weixin account. Acceptance still requires:

- run the focused Vitest files and the relevant Electron TypeScript build;
- verify the installed Gateway grants the desktop client the required \`send\`
  permission and returns the expected message receipt;
- exercise two Weixin peers and multiple accounts to prove no cross-recipient
  delivery;
- verify long-running child tasks, repeated deltas, send failures, retries,
  cancellation, Gateway reconnect, and parent-session reset;
- confirm Tencent's current context-token behavior for direct outbound sends.

Until those checks pass, this is an implemented integration path, not a
production-acceptance claim.
