import { cn } from '../../../lib/cn';
import { useRealtimeStore, type RealtimeStatus } from '../../../lib/realtime';

const TEXT: Record<RealtimeStatus, { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' }> = {
  idle: { label: 'Not connected', tone: 'idle' },
  connecting: { label: 'Connecting', tone: 'warn' },
  connected: { label: 'Live feed connected', tone: 'ok' },
  reconnecting: { label: 'Reconnecting', tone: 'warn' },
  offline: { label: 'Offline', tone: 'bad' },
  error: { label: 'Connection error', tone: 'bad' },
};

const DOT = {
  ok: 'bg-safe',
  warn: 'bg-warning',
  bad: 'bg-critical',
  idle: 'bg-ink-400',
  info: 'bg-brand-500',
} as const;

export function ConnectionChip({ mock }: { mock: boolean }) {
  const status = useRealtimeStore((s) => s.status);
  const attempt = useRealtimeStore((s) => s.attempt);
  const info = mock
    ? { label: 'Test feed (offline demo data)', tone: 'info' as const }
    : TEXT[status];
  return (
    <span
      data-testid="conn-chip"
      data-state={mock ? 'mock' : status}
      role="status"
      className="kk-chip-pill"
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          DOT[info.tone],
          info.tone === 'ok' && 'animate-ping-soft',
        )}
      />
      {info.label}
      {!mock && status === 'reconnecting' && attempt > 1 && (
        <span className="text-ink-600">(try {attempt})</span>
      )}
    </span>
  );
}
