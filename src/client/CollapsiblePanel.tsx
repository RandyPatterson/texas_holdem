import { useState, type ReactNode } from 'react';

const STORAGE_PREFIX = 'holdem.panel.';

function readOpen(storageKey: string, defaultOpen: boolean): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_PREFIX + storageKey);
    return saved === null ? defaultOpen : saved === '1';
  } catch {
    return defaultOpen;
  }
}

/** A panel whose heading opens and closes it; the choice is remembered on this device. */
export function CollapsiblePanel({
  storageKey,
  title,
  label,
  className = '',
  defaultOpen = true,
  children,
}: {
  storageKey: string;
  title: ReactNode;
  label: string;
  className?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readOpen(storageKey, defaultOpen));
  return (
    <section className={`panel collapsible ${className}`.trim()} aria-label={label}>
      <details
        open={open}
        onToggle={(e) => {
          const now = e.currentTarget.open;
          if (now === open) return;
          setOpen(now);
          try {
            localStorage.setItem(STORAGE_PREFIX + storageKey, now ? '1' : '0');
          } catch {
            /* storage unavailable: the choice lasts for this page only */
          }
        }}
      >
        <summary className="collapsible-summary">
          <h2>{title}</h2>
        </summary>
        <div className="collapsible-body">{children}</div>
      </details>
    </section>
  );
}
