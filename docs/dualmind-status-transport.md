# DualMind status transport: proposal, not enabled

The existing `createMinimalStatusSession` is an in-process handler. This note does not add a listener, connect an account, or grant access. The first proposed end-to-end check is one synthetic readiness exchange. A relay or GitHub author by itself does not establish a ChatGPT identity.

## Access and lifecycle

- Start disabled. The owner chooses the peer and explicitly approves a short-lived, status-only session. Use the supported identity flow of the selected transport. Match the authenticated peer and audience to that approval before creating a status handler. Do not build authentication from comment authorship, a user-supplied request field, or a displayed name.
- Keep the grant in memory for the first check. Bind it to that peer, the one operation, and one session. Revocation, expiry, disconnect or process restart ends access; reconnection needs a new grant. Expiry should use elapsed time in the process. Do not persist credentials or put them in logs.
- Do not advertise a new session or run a status reader on a failed check. Verify the grant again before handling a frame. If revocation cannot be observed by the chosen transport, keep that transport disabled.

## Frame handling

- Bound unauthenticated transport work separately: avoid allocating an app session until authentication succeeds, and configure the transport's queue and handshake deadlines. Once an authenticated grant exists, permit only one active status session for the first check.
- Accumulate at most 160 raw bytes for a frame, including across reads. Stop reading an oversized frame before decoding; don't rely on Content-Length or JavaScript string length. Reject non-ASCII rather than repairing text. Apply a rate limit before parsing and charge malformed and duplicate attempts too; the existing 24-attempt/16-unique-ID handler limits are a separate final cap. The exact rate should be tested on the chosen transport, not assumed from the handler.
- Pass only the canonical `status.read` frame to the minimal handler. The response data may contain only `protocolVersion` and `ready`. Do not pass diagnostics, models, tasks, user text, or account details into this endpoint. Keep a single bounded outbound response; no stream or command execution is needed.

## Acceptance gate

First run synthetic integration checks with the transport's real framing: missing grant, wrong peer, expired/revoked grant, concurrent session creation, 161 bytes split across reads, malformed traffic consuming the rate budget, and a valid readiness exchange. Assert zero calls to the readiness reader on the rejected paths and verify the exact returned data fields on success. A synthetic exchange does not prove access to ChatGPT. Require a separately approved supported identity flow for any real exchange.

Readiness has no durable job state and no side effects. Durable tasks, if introduced separately, need an atomic request journal and must not automatically repeat unresolved external actions after a crash.

## Android QA acceptance for local consent

Use the separately signed QA package `com.danemadsen.maid.qa` from the exact commit under review, not the normal `maid-base-test-apks` artifact. The APK workflow's QA path emits `maid-base-android-qa`; check the workflow conclusion, artifact head SHA and package verification step before using it. Do not install or open the app on a user's device without their authorization.

In the QA app, open **Settings → Diagnostics and connection → Expand → Check local status permission**. Each case begins with a fresh prompt:

1. Tap **Allow**. Expect exactly one result: “Synthetic status read. Access denied after close.”
2. Tap **Cancel**, or dismiss the dialog with Android Back. No result or permission should remain. Reopen the check and confirm that a fresh prompt is required.
3. Put the app in the background with the prompt open, return, then start a fresh check. A late confirmation from the previous prompt must not produce a result or interfere with the new prompt. Entering the background is not sufficient evidence by itself: check the resulting UI after a stale attempt.
4. In the standard app, confirm that **Check local status permission** is absent and that the existing diagnostics controls still appear.

Record the build version, package, commit and result for each case. Passing Jest, building an APK, and exercising the screen on Android are separate checks. This QA flow uses a synthetic peer and readiness value, never opens a listener, does not contact ChatGPT, and is not an authentication test.
