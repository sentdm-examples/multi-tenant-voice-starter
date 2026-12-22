import type { Check, SetupItem } from '@/lib/client/types';
import { CheckStatePill } from './Pill';

const ICON = { done: '\u2713', pending: '\u2026', blocked: '\u00d7' } as const;

// The rows of a checklist: a tenant's checks, or the items of Platform setup. `next` is what to do about an open item.
export function ChecklistRows({ items }: { items: (Check | SetupItem)[] }) {
  return (
    <ol className="checks-list">
      {items.map((item) => (
        <li key={item.key} className={`check-item ${item.state}`}>
          <span className="check-icon" aria-hidden="true">
            {ICON[item.state]}
          </span>
          <div className="check-body">
            <div className="check-title">
              <strong>{item.label}</strong>
              <CheckStatePill state={item.state} />
            </div>
            <p className="muted">{item.detail}</p>
            {'next' in item && item.next && (
              <p className="check-fix">
                <strong>Next step: </strong>
                <span className="mono">{item.next}</span>
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
