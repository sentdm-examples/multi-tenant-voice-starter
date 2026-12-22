import { Section } from '@/components/Layout';
import { RollLink } from '@/components/Roll';
import { Shell } from '@/components/Shell';

export default function Home() {
  return (
    <Shell>
      <section className="band pad stack">
        <p className="eyebrow">Open source starter for Sent voice</p>
        <h1>One phone number, agent and set of limits for each customer.</h1>
        <p className="lede" style={{ maxWidth: '62ch' }}>
          A platform owner, the operator, onboards business customers, the tenants. Each tenant gets its own Sent sender profile, its own voice agent or callback, its own phone number and its own limits: how many calls at once, which
          countries, how long a call may last.
        </p>
      </section>

      <section className="band pad" aria-label="Sign in">
        <div className="landing-grid">
          <div className="card entry">
            <h2>Operator</h2>
            <p>Create tenants, set their limits, watch live calls and see why a call was turned away.</p>
            <RollLink className="btn-primary" text="Operator sign in" href="/operator" />
          </div>
        </div>
      </section>

      <Section id="how" title="How it works">
        <ol className="steps">
          <li>
            <strong>Create a tenant.</strong> The operator adds a business such as Maple Street Dental. The platform creates a Sent sender profile, a voice agent with the tenant's limits, and a number bound to it.
          </li>
          <li>
            <strong>Calls arrive.</strong> Sent routes a call to the agent, or asks this app what to do with it. This app checks the signature, the tenant's country list and its concurrent call count, then answers.
          </li>
          <li>
            <strong>Events settle the count.</strong> Signed call webhooks arrive once for each call state. Each is attributed to a tenant by its sender profile and applied once, even when Sent delivers it twice.
          </li>
          <li>
            <strong>The operator watches.</strong> Live calls, calls turned away at a limit and usage show per tenant.
          </li>
        </ol>
      </Section>
    </Shell>
  );
}
