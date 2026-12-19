# Subagent progress delivery boundary

This document records the implementation boundary for forwarding intermediate
subagent progress to an external requester such as a Weixin conversation.

## Current behavior

OpenClaw owns child-session ancestry and terminal completion. A child result must
continue to use the native requester-session announce path. Do not send a second
copy of the final result through a progress notification service.

Intermediate progress forwarding is a separate capability. The shared
`createSubagentProgressGate` helper provides the admission and deduplication
boundary for a future dispatcher:

- the requester session key is fixed when the gate is created;
- each event must name that exact parent and a distinct child session;
- child session key, child session ID, and run ID are correlated together;
- sequence numbers must be safe integers and strictly increase per child/run;
- replacement child-session identities, duplicate events, stale events, empty
  content, and oversized messages are rejected;
- accepted events carry an idempotency key and the display prefix
  `🤖 [子 Agent · name]`;
- callers can retire a completed run or clear the gate when its parent session
  ends.

The helper does not send messages, select a Weixin account, resolve a peer, or
claim delivery. It is deliberately not wired to a channel transport until the
Gateway's supported outbound channel API and the exact original account/peer
identity are available at the integration boundary.

## Required dispatcher contract

A production dispatcher must additionally:

1. obtain parent/child ancestry from native Gateway session records, never from
   display names or message text;
2. capture the original channel account ID, peer ID, and conversation type from
   the inbound requester context;
3. bind the notification to the exact child session ID and run ID;
4. preserve the per-child monotonic sequence and the gate's idempotency key;
5. reject stale parent sessions, replaced child sessions, and retired runs;
6. send only non-terminal progress events through the channel's supported
   outbound API and record a delivery receipt;
7. leave final result delivery exclusively to native OpenClaw announce;
8. avoid storing a duplicate transcript in JustDo's SQLite or inventing a
   second `factQueue` transcript authority.

## Status

The shared admission/deduplication primitive and unit tests are implemented.
The Gateway event subscription, channel outbound dispatch, delivery receipt,
and end-to-end Weixin integration are not implemented. This document must not
be interpreted as evidence that progress messages already reach Weixin.
