'use client';

import type { SentVoice } from '@sentdm/voice-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/lib/client/format';
import type { TenantDetail } from '@/lib/client/types';
import { partnerLine, VOICE_LINES, type VoiceLine, voiceIdentity } from '@/lib/client/voice';
import { Section } from './Layout';

type VoiceCall = SentVoice.Call;
type Invite = SentVoice.CallInvite;

type Target = 'line' | 'phone' | 'own';
const E164 = /^\+[1-9]\d{6,14}$/;
const MAX_LOG = 14;

interface Entry {
  id: number;
  at: string;
  text: string;
}

const clock = () => new Date().toLocaleTimeString('en-US', { hour12: false });

// The SDK's errors carry a stable code, which says more than the sentence does.
const detail = (error: unknown): string => (error instanceof Error && 'code' in error && typeof error.code === 'string' ? `${error.code}. ${error.message}` : errorMessage(error));

// Calls from the operator's browser as the tenant's number. A token is minted for the signed in operator at the server, bound to
// the tenant's number, so every call placed here is asked about on the tenant's callback and decided like any call of the tenant.
export function BrowserCallPanel({ tenant }: { tenant: TenantDetail }) {
  const [line, setLine] = useState<VoiceLine>('a');
  const [target, setTarget] = useState<Target>('line');
  const [phone, setPhone] = useState('');
  const [phase, setPhase] = useState<'idle' | 'registering' | 'registered'>('idle');
  const [callState, setCallState] = useState<string | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [log, setLog] = useState<Entry[]>([]);
  const [secure, setSecure] = useState(true);
  const client = useRef<SentVoice | null>(null);
  const call = useRef<VoiceCall | null>(null);
  const serial = useRef(0);
  const note = useCallback((text: string) => setLog((entries) => [{ id: ++serial.current, at: clock(), text }, ...entries].slice(0, MAX_LOG)), []);

  useEffect(() => setSecure(window.isSecureContext), []);
  useEffect(
    () => () => {
      void client.current?.destroy();
    },
    [],
  );

  const base = `/api/operator/tenants/${encodeURIComponent(tenant.id)}`;

  // The SDK calls this for every token, at register and again before each expires. It must return the token as sent by Sent.
  const tokenProvider = useCallback(async () => {
    const response = await fetch(`${base}/voice-token`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line }) });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => ({}));
      const message = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' ? body.error : `The token request failed (${response.status}).`;
      throw new Error(message);
    }
    return response.text();
  }, [base, line]);

  const watch = (placed: VoiceCall) => {
    call.current = placed;
    setCallState(placed.state);
    for (const event of ['ringing', 'answered', 'connected', 'reconnecting', 'reconnected'] as const) {
      placed.on(event, () => {
        note(`Call ${event}.`);
        setCallState(event);
      });
    }
    placed.on('error', (error) => note(`Call error: ${error.code}. ${error.message}`));
    placed.on('disconnected', ({ state, error }) => {
      note(`Call ended as ${state}${error ? ` (${error.code})` : ''}.`);
      call.current = null;
      setCallState(null);
    });
  };

  const register = async () => {
    // Registering needs the notification permission, which is how a call placed to this tab reaches it. Without it the SDK fails with a
    // code that does not say why, so say it here.
    if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      note('Notifications are blocked for this site. Allow them in the browser\u2019s site settings, then register again.');
      return;
    }
    setPhase('registering');
    note(`Registering as ${voiceIdentity(tenant.id, line)}.`);
    try {
      // The SDK uses `window` and the service worker, so it is loaded on the click and never while the page renders on the server.
      const { default: Voice } = await import('@sentdm/voice-client');
      const created = new Voice({ tokenProvider, serviceWorker: { url: '/sw.js', scope: '/' } });
      created.on('registered', () => note(`Registered. Calls placed here go out from ${created.number ?? tenant.number}.`));
      created.on('offline', (reason) => note(`Offline (${reason.code}). The SDK tries again every 30 seconds.`));
      created.on('error', (error) => note(`Error: ${error.code}. ${error.message}`));
      created.on('incomingCall', (incoming) => {
        note(`Incoming call from ${incoming.from.kind === 'number' ? incoming.from.number : incoming.from.kind === 'user' ? incoming.from.identity : incoming.from.kind}.`);
        incoming.on('cancelled', () => {
          note('The caller hung up before the call was answered.');
          setInvite(null);
        });
        setInvite(incoming);
      });
      await created.register();
      client.current = created;
      setPhase('registered');
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      // Both causes seen live give UNKNOWN: a private window (Chrome has no push there) and Sent's limit of 5 new registrations an hour for one identity.
      const why =
        code === 'UNKNOWN'
          ? ' This happens in a private window, and after five new registrations of one line within an hour. Use a normal window, or pick another line.'
          : // Seen on 2026-12-17: the client sent the mock's token to api.sent.dm, which answered 401.
            code === 'TOKEN_INVALID'
            ? " Sent's voice service did not accept the token. In the offline demo this is expected, because the mock of Sent issues a stand in token that only the real service could check."
            : '';
      note(`Could not register: ${detail(error)}${why}`);
      setPhase('idle');
    }
  };

  const unregister = async () => {
    await client.current?.destroy();
    client.current = null;
    call.current = null;
    setPhase('idle');
    setCallState(null);
    setInvite(null);
    note('Signed off. This tab no longer receives calls.');
  };

  const destination = target === 'line' ? voiceIdentity(tenant.id, partnerLine(line)) : target === 'own' ? (tenant.number ?? '') : phone.trim();
  const destinationOk = target === 'line' ? true : E164.test(destination);

  const place = async () => {
    if (!client.current) return;
    note(`Calling ${target === 'line' ? `the partner browser line (${destination})` : destination}.`);
    try {
      watch(await client.current.connect({ to: destination }));
    } catch (error) {
      note(`The call was not placed: ${detail(error)}`);
    }
  };

  const accept = async () => {
    if (!invite) return;
    try {
      watch(await invite.accept());
      setInvite(null);
    } catch (error) {
      note(`Could not answer: ${detail(error)}`);
    }
  };

  const decline = async () => {
    await invite?.reject();
    setInvite(null);
    note('Declined the incoming call.');
  };

  const available = Boolean(tenant.number) && tenant.status !== 'failed' && !tenant.suspended;
  const registered = phase === 'registered';
  const inCall = callState !== null;

  return (
    <Section
      id="browser"
      title="Call from the browser"
      hint="Try this tenant's phone line from your browser, without a phone. Calls placed here go through the tenant's callback and limits, like any call of this tenant."
    >
      <div className="stack">
        {!available && <p className="muted">This tenant needs a number and has to be active before it can place calls.</p>}
        {!secure && (
          <div className="notice bad" role="alert">
            <strong>This page is not a secure context.</strong>
            <span>The browser hides the microphone and the service worker over plain http. Open the console over https, or over http://localhost.</span>
          </div>
        )}
        <div className="notice">
          <strong>How to use</strong>
          <ol className="steps">
            <li>
              <strong>Register this tab.</strong> This lets the tab place and receive calls. The browser asks for permission to show notifications.
            </li>
            <li>
              <strong>Choose who to call and press Call.</strong> The browser asks for the microphone. Use headphones if two tabs call each other.
            </li>
            <li>
              <strong>Press Hang up</strong> to end the call.
            </li>
          </ol>
          <span>To try a call between two tabs, open this tenant in a second tab, choose Browser line B there, and register it too. The first tab keeps Browser line A.</span>
        </div>

        <div className="chips">
          <div className="field">
            <label htmlFor="voice-line">Name of this tab</label>
            <select id="voice-line" value={line} disabled={phase !== 'idle'} onChange={(event) => setLine(VOICE_LINES.find((value) => value === event.target.value) ?? 'a')}>
              {VOICE_LINES.map((value) => (
                <option key={value} value={value}>
                  Browser line {value.toUpperCase()}
                </option>
              ))}
            </select>
            <small>
              A browser line is a name for this browser tab, so that two tabs can call each other. Use A in one tab and B in the other. C and D are a second pair, for trying two calls at once. The name can be changed only while the tab is not registered.
            </small>
          </div>
        </div>
        <div className="head-actions">
          {registered ? (
            <button type="button" className="btn btn-ghost btn-sm" disabled={inCall} onClick={() => void unregister()}>
              Sign off
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" disabled={!available || !secure || phase === 'registering'} onClick={() => void register()}>
              {phase === 'registering' ? 'Registering' : 'Register this tab'}
            </button>
          )}
        </div>
        <p className="muted">
          {registered
            ? 'Sign off stops this tab from receiving calls. It is disabled while a call is in progress.'
            : 'Register lets this tab place and receive calls. The browser asks for permission to show notifications, which is how an incoming call reaches the tab.'}
        </p>
        <p className="muted" role="status" aria-live="polite">
          {registered ? `Registered as ${voiceIdentity(tenant.id, line)}.` : 'Not registered.'}
        </p>

        <div className="chips">
          <div className="field">
            <label htmlFor="voice-target">Who to call</label>
            <select id="voice-target" value={target} disabled={inCall} onChange={(event) => setTarget(event.target.value === 'phone' ? 'phone' : event.target.value === 'own' ? 'own' : 'line')}>
              <option value="line">The other browser tab, Browser line {partnerLine(line).toUpperCase()} (billed by the minute, a few cents)</option>
              <option value="phone">A real phone number (billed by the minute, a leg to a phone costs more)</option>
              <option value="own">This tenant&apos;s own number (billed on both legs)</option>
            </select>
            <small>
              {target === 'line' &&
                `Rings the other tab, which has to be registered as Browser line ${partnerLine(line).toUpperCase()}. That tab shows an Answer button.`}
              {target === 'phone' && 'Rings a real phone from this tenant\u2019s number. Use a phone you hold.'}
              {target === 'own' && 'Calls this tenant\u2019s own number through the phone network, as an outside caller would, so it is billed on both legs.'}
            </small>
          </div>
          {target === 'phone' && (
            <div className="field">
              <label htmlFor="voice-phone">Phone number</label>
              <input id="voice-phone" value={phone} placeholder="+12125550100" inputMode="tel" autoComplete="off" disabled={inCall} onChange={(event) => setPhone(event.target.value)} />
              <small>E.164 format. A country outside this tenant&apos;s list is turned away by this app before anything rings.</small>
            </div>
          )}
        </div>
        <div className="head-actions">
          <button type="button" className="btn btn-primary btn-sm" disabled={!registered || inCall || !destinationOk || invite !== null} onClick={() => void place()}>
            Call
          </button>
          <button type="button" className="btn btn-ghost btn-danger btn-sm" disabled={!inCall} onClick={() => call.current?.hangup()}>
            Hang up
          </button>
          {invite && (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void accept()}>
                Answer
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void decline()}>
                Decline
              </button>
            </>
          )}
        </div>
        <p className="muted">
          Call is enabled once this tab is registered and a valid target is chosen. Hang up is enabled only while a call is in progress.
          {invite ? ' Another tab is calling this one: press Answer to take the call or Decline to refuse it.' : ''}
        </p>
        <p className="muted" role="status" aria-live="polite">
          {callState ? `Call: ${callState}.` : 'No call in progress.'}
        </p>

        {log.length > 0 && (
          <ul className="muted" aria-label="Call events">
            {log.map((entry) => (
              <li key={entry.id}>
                <span className="mono">{entry.at}</span> {entry.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
