import { useState } from 'react';
import { showUpdatePrompt, useUpdateStore } from '../lib/pwaUpdate';
import { Button } from './Button';

/** Bottom toast shown when a newer build has been downloaded: one tap activates it and reloads. */
export function UpdatePrompt() {
  const needRefresh = useUpdateStore((s) => s.needRefresh);
  const apply = useUpdateStore((s) => s.apply);
  const hold = useUpdateStore((s) => s.hold);
  const [busy, setBusy] = useState(false);
  // Never during a journey: the toast would cover the Drive controls and a tap would reload.
  if (!showUpdatePrompt(needRefresh, hold)) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="update-prompt"
      className="fixed inset-x-3 bottom-3 z-[70] mx-auto flex max-w-md items-center justify-between gap-3 rounded-[2px] border border-ink-900 bg-white p-3 pl-4 shadow-lift"
    >
      <span className="text-[15px] text-ink-900">New version available</span>
      <Button
        size="md"
        data-testid="update-button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          if (apply) void apply();
          else window.location.reload();
        }}
      >
        Update
      </Button>
    </div>
  );
}
