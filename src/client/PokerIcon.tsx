type PokerIconName = 'fold' | 'check' | 'call' | 'allIn' | 'raise' | 'sitOut' | 'leave' | 'deal' | 'end' | 'players' | 'observe';

export function PokerIcon({ action }: { action: PokerIconName }) {
  return (
    <svg
      className="action-icon"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {action === 'fold' && (
        <>
          <path d="M7 5 4 6a2 2 0 0 0-1.3 2.5L6 19a2 2 0 0 0 2.5 1.3L12 19" />
          <rect x="8" y="3" width="12" height="16" rx="2" />
          <path d="m11 7 6 8m0-8-6 8" />
        </>
      )}
      {action === 'check' && (
        <>
          <rect x="4" y="2" width="16" height="20" rx="2" />
          <path d="M8 5h1M15 19h1m-8-7 3 3 6-6" />
        </>
      )}
      {action === 'call' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <circle cx="12" cy="12" r="5" />
          <path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8m0-12.8-2.8 2.8m-7.2 7.2-2.8 2.8" />
        </>
      )}
      {action === 'allIn' && (
        <>
          <ellipse cx="8" cy="13" rx="5" ry="2.5" />
          <path d="M3 13v5c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5v-5M3 15.5C3 16.9 5.2 18 8 18s5-1.1 5-2.5" />
          <ellipse cx="16" cy="5" rx="5" ry="2.5" />
          <path d="M11 5v4m10-4v12c0 1.1-1.6 2.1-4 2.4M11 8c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5m-6 5.5c3.2.3 6-.9 6-2.5m-6 5.5c3.2.3 6-.9 6-2.5" />
        </>
      )}
      {action === 'raise' && (
        <>
          <ellipse cx="9" cy="12" rx="6" ry="3" />
          <path d="M3 12v6c0 1.7 2.7 3 6 3s6-1.3 6-3v-6M3 15c0 1.7 2.7 3 6 3s6-1.3 6-3M19 13V3m-3 3 3-3 3 3" />
        </>
      )}
      {action === 'sitOut' && (
        <>
          <rect x="4" y="2" width="16" height="20" rx="2" />
          <path d="M8 5h1M15 19h1M10 9v6m4-6v6" />
        </>
      )}
      {action === 'leave' && (
        <>
          <path d="M13 5V4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-1M7 6h1M7 18h1M10 12h11m-4-4 4 4-4 4" />
        </>
      )}
      {action === 'deal' && (
        <>
          <path d="m7 5-3 1a2 2 0 0 0-1.3 2.5L6 19a2 2 0 0 0 2.5 1.3L12 19" />
          <rect x="8" y="2" width="13" height="18" rx="2" />
          <path d="m14.5 7-3 5h6l-3-5Zm0 5v4" />
        </>
      )}
      {action === 'end' && (
        <>
          <rect x="3" y="5" width="12" height="16" rx="2" />
          <path d="M8 5V3a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-5" />
          <path d="m9 9 3 4-3 4-3-4 3-4ZM8 2l13 17" />
        </>
      )}
      {action === 'players' && (
        <>
          <rect x="3" y="7" width="18" height="10" rx="5" />
          <path d="M7 10h10M6 3h2m8 0h2M6 21h2m8 0h2M1 11v2m22-2v2" />
          <circle cx="9" cy="13" r="1" />
          <circle cx="15" cy="13" r="1" />
        </>
      )}
      {action === 'observe' && (
        <>
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}
