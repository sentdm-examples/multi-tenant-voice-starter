# How do I place a call from the browser as a customer's number?

Mint a short lived voice token on your server for one tenant's number, register the page with `@sentdm/voice-client`, and call. This starter does that from the operator console: the server calls `POST /v3/voice/tokens` with the organization key and the tenant's `x-profile-id`, so the call is asked about on the tenant's callback and decided by the same limits as every other call.

## What you need

- A secure context: `https://`, or `http://localhost`. Over plain http the browser hides the microphone and the service worker.
- The service worker `public/sw.js`, a copy of the one the SDK ships (a test checks that they match).
- Notification permission, which is how a call placed to a tab reaches it.
- A normal browser window. A private window cannot register, and Sent refused the sixth new registration of one identity within an hour.

## Checked on 2026-12-16 against a real Sent account

Registration, a call turned away for its country, calls between two browser lines that completed with a price, a call turned away at the concurrent call limit, a call to the tenant's own number with a test agent connected, and Sent's `agent_busy`. Two headless browsers with test tones measured the audio in both directions at the right pitch. On 2026-12-20 a person listened to a call between two lines on the Vercel demo and heard both voices in both directions. The voices were synthesized speech played by each window's fake microphone, not a human voice into a real microphone, and no call went to a phone. The details and the click by click steps are in [Calling from the browser](browser-calling.md).
