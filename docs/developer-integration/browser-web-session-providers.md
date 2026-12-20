# Browser-backed Web Session Providers

## Status

This document defines the implementation contract for reusing an already-authenticated
DeepSeek, Qwen, or ChatGPT webpage as a model transport.

DeepSeek and Qwen are implemented as the built-in browser tool `action=webchat`
(`plugins/extensions/browser-control`). The adapter reuses the embedded Electron
browser profile, so the login state of that profile is reused without QR login and
without exporting cookies. ChatGPT is not implemented.

The implementation is source-complete and covered by repository tests, but it has not
been accepted against live provider pages on Windows. Until the acceptance list below
passes, these providers are not advertised as available model providers.

The existing `@deepseek-ai/dsh` ACP harness is an API-backed provider. It requires an
explicit API key and base URL and must remain labelled as such. It must not be used as
a fallback for a browser-session request or described as reusing a logged-in webpage.

## Ownership boundaries

- The Browser subsystem owns Electron persistent partitions, WebContents lifecycle,
  authentication state, navigation policy, proxy policy, and guest ownership.
- The provider adapter owns one supported site's page contract: prompt submission,
  response extraction, completion detection, timeout, cancellation, and site-specific
  error classification.
- The Agent runtime owns orchestration, model selection, tool permissions, parent and
  child session lineage, and the final response to the originating channel.
- The Weixin plugin owns Weixin transport and channel routing. A web provider must not
  read Weixin credentials or send channel messages itself.

A provider may only operate on a Browser profile and tab explicitly bound to that
provider. It must not enumerate and choose an arbitrary user tab, navigate a user's
unrelated tab, copy cookies to a CLI process, or export browser credentials. Existing
Browser session identity and guest ownership checks are mandatory admission controls.

## Provider contract

Each provider adapter must expose the same host-facing lifecycle:

1. `inspect`: report whether the bound profile is open, authenticated, and on a
   supported page. Never infer login from a cached boolean alone.
2. `submit`: accept a unique request ID, parent session identity, prompt, and
   cancellation signal. Confirm the target tab and active conversation before sending.
3. `wait`: correlate the response with the submitted turn, wait for a terminal UI
   state, and return only the response belonging to that request.
4. `cancel`: stop waiting and, when the site supports it, stop generation. A cancelled
   request must not later be surfaced as a successful answer.
5. `dispose`: release only adapter-owned listeners and resources; do not clear the
   user's browser profile or authentication state.

The adapter result must distinguish `completed`, `authentication-required`,
`rate-limited`, `site-error`, `timeout`, `cancelled`, and `ambiguous-output`.
Unknown or ambiguous UI states fail closed. They must never be converted into an
empty successful answer.

The implemented adapter returns exactly that classified result. It adds
`unsupported-page` for an unrecognized provider layout and `ambiguous-target`
for an unbound or multiply bound tab, and the browser tool reports the status in
its details instead of returning an empty answer.

## Completion and response correlation

A single button class or color transition is not sufficient evidence of completion.
For example, a DeepSeek stop-generation control becoming a send control is a useful
signal, but it can also occur during navigation, failed submission, or a stale page.
The adapter must combine independent evidence:

- the expected conversation and submitted user turn are present;
- a response node is associated with that turn and has non-empty text;
- the generation control has returned to its idle state;
- the response content has remained stable for a bounded settling interval;
- no site error, authentication challenge, or rate-limit surface is visible.

Use accessible roles and labels where available; isolate selectors in the site adapter.
Do not scatter CSS selectors through the Agent runtime. Keep a small, versioned selector
contract with fixture pages and tests. If the page structure changes, fail with a
specific unsupported-page result instead of reading an unrelated message.

Every submitted turn has an idempotency key and a captured pre-submit conversation
boundary. A retry must not accidentally return the previous answer. The adapter must
reject duplicate request IDs, stale responses, multiple candidate response nodes, and
responses whose turn cannot be correlated.

## Security and privacy

- Keep cookies, local storage, tokens, and profile databases inside the existing
  Electron persistent partition.
- Do not log prompt text, response text, cookies, page storage, or authentication
  challenges. Diagnostics should use request IDs and redacted error categories.
- Do not send browser content to a different provider without an explicit routing
  decision.
- Do not bypass login, MFA, CAPTCHAs, rate limits, access controls, or site usage rules.
  If the user must sign in, pause and report `authentication-required`.
- Do not expose a browser provider as an API-compatible model endpoint. It is a
  browser-mediated session with different reliability, latency, and policy limits.

## Channel and Subagent routing

A Weixin inbound turn is first admitted by the official channel plugin and OpenClaw
Gateway. The Gateway's requester session remains the source of truth. Browser provider
calls receive that session identity as correlation context but cannot choose or rewrite
the destination chat.

Native Subagent children remain linked to their parent through OpenClaw session
ancestry. Completion delivery uses the native requester-session announce route. If a
future feature sends intermediate child progress to Weixin, it must be a separate,
explicit notification service with parent-child ownership checks, account/peer
identity, run ID, monotonic event sequence, idempotency, and delivery receipts. It
must not create a second transcript or use display names as routing keys.

## Initial site adapters

### DeepSeek

Reuse the user's existing authenticated Browser profile and conversation page.
The stop-generation-to-idle control transition is one completion signal, not the
sole signal. Do not call `@deepseek-ai/dsh` from this adapter.

### Qwen

Use a separate adapter and explicit Qwen profile binding. Do not assume DeepSeek
selectors, DOM structure, login state, or response semantics are compatible.

The implementation keeps one site adapter per provider. Each adapter owns its own
entry URL, authorized hosts, answer selectors, composer and send-control patterns,
and its own login, rate-limit and site-error phrases. A provider tab is only
accepted when its host matches that provider, so a DeepSeek conversation can never
satisfy a Qwen request.

### ChatGPT

Use a separate adapter and explicit ChatGPT profile binding. Do not infer access to
a ChatGPT webpage from the existence of an OpenAI API credential or Codex OAuth
credential.

## Acceptance tests

A provider is not production-ready until the following are covered with deterministic
fixtures and a Windows Electron integration test:

- an already-authenticated profile is reused without QR login or cookie export;
- an unauthenticated profile returns `authentication-required` without sending;
- prompt submission is correlated to the correct conversation and response;
- a stale previous response cannot satisfy a new request;
- a stop-button transition without a completed response does not report success;
- a response that continues changing is not returned before the settle condition;
- timeout, cancellation, page navigation, renderer crash, and app restart are handled;
- two simultaneous requests cannot cross-deliver responses;
- one provider's rate limit or site error does not silently fall back to another provider;
- a Weixin parent session receives only the result of its own request;
- credentials and message content are absent from logs and persisted diagnostics.

Until these checks pass, browser-backed DeepSeek/Qwen/ChatGPT sessions remain
unimplemented and must not be advertised as available model providers.

Repository tests already cover the deterministic parts of this list: an
authenticated profile is reused without a new login, an unauthenticated page
returns `authentication-required` without typing into a login field, the
provider tabs are bound per site, a foreign or non-HTTPS tab is refused, a
timeout is reported as `timeout`, a cancelled request is reported as
`cancelled`, a rate-limited page is reported as `rate-limited`, and a tab that
leaves the authorized site is reported as `unsupported-page`. The
Windows Electron integration checks against the live pages, including the
response-settle behaviour and the two simultaneous-request rule, still have to
be run on a real installation.
