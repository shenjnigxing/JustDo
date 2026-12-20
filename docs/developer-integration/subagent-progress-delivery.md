# Subagent progress delivery boundary

OpenClaw owns child-session ancestry and terminal completion. A child result must
continue to use the native requester-session announce path. Progress notifications
must never duplicate the final answer.

## Implemented primitives

- \`createSubagentProgressGate\` validates exact requester and child-session
  identities, run IDs, event kinds, content bounds, and monotonic sequence numbers.
- Duplicate, out-of-order, replacement-session, and retired-run events are rejected.
- \`createSubagentProgressDispatcher\` binds an immutable channel/account/peer route
  captured from trusted inbound context. It deduplicates concurrent and delivered
  events, passes an idempotency key to the transport, and requires a delivery receipt.
- A failed transport attempt can be retried; a successful delivery cannot be
  replayed through the same dispatcher.
- The display prefix is \`🤖 [子 Agent · name]\`.

## Integration requirements still outstanding

The primitives are transport-neutral. They do not subscribe to Gateway events,
resolve channel routing from an inbound message, or invoke a Weixin outbound
adapter. Production wiring must:

1. obtain ancestry and child session identity from native Gateway session records;
2. capture account ID, peer ID, and conversation type from the original inbound
   Weixin context, never from model output;
3. supply a supported Weixin outbound sender that returns the actual message ID;
4. retire each run when the native child lifecycle ends and clear state when the
   parent session ends;
5. send only non-terminal progress; native OpenClaw announce remains the only
   final-result delivery path.

No duplicate SQLite transcript or parallel \`factQueue\` authority should be added.
This document does not claim that progress currently reaches Weixin.
