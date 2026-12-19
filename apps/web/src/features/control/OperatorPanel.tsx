/**
 * Operator sign-in chip and dialog for the Control Room header. Signed-in operators (Cognito group
 * "operators") get an Acknowledge button on open and escalated incidents.
 */
import { LogIn, LogOut, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { tiltHandlers } from '../../components/Button';
import { cn } from '../../lib/cn';
import { useRuntimeConfig } from '../../lib/hooks';
import {
  CognitoError,
  completeNewPassword,
  isOperator,
  poolFrom,
  signIn,
  useOperatorStore,
  type PoolConfig,
} from './operator';

export function usePool(): PoolConfig | null {
  const cfg = useRuntimeConfig();
  return poolFrom(cfg.status === 'ready' ? cfg.config : null);
}

export function OperatorChip() {
  const pool = usePool();
  const session = useOperatorStore((s) => s.session);
  const setSession = useOperatorStore((s) => s.setSession);
  const openDialog = useOperatorStore((s) => s.openDialog);
  if (!pool) return null;
  const signedIn = session && session.expiresMs > Date.now();
  if (!signedIn) {
    return (
      <button
        type="button"
        data-testid="operator-signin"
        onClick={() => openDialog(true)}
        className="btn3d btn3d-glass inline-flex min-h-8 items-center gap-2 rounded-full px-3 text-[13px] font-semibold"
        {...tiltHandlers}
      >
        <LogIn className="size-4" aria-hidden /> Operator sign in
      </button>
    );
  }
  const ok = isOperator(session);
  return (
    <span
      data-testid="operator-chip"
      className="glass inline-flex min-h-8 items-center gap-2 rounded-full pl-3 pr-1 text-[13px] font-medium text-ink-900"
    >
      <ShieldCheck className={cn('size-4', ok ? 'text-safe-strong' : 'text-warning')} aria-hidden />
      {session.name}
      {!ok && <span className="text-warning">(not an operator)</span>}
      <button
        type="button"
        data-testid="operator-signout"
        onClick={() => setSession(null)}
        className="inline-flex min-h-7 items-center gap-1 rounded-full px-2 text-ink-600 hover:bg-white/70 hover:text-ink-900"
        aria-label="Sign out"
        title="Sign out"
      >
        <LogOut className="size-4" aria-hidden />
      </button>
    </span>
  );
}

const inputClass =
  'mt-1 block min-h-11 w-full rounded-[8px] border border-mist-300 bg-white/90 px-3 text-[15px] text-ink-900';

export function OperatorDialog() {
  const pool = usePool();
  const open = useOperatorStore((s) => s.dialogOpen);
  const openDialog = useOperatorStore((s) => s.openDialog);
  const setSession = useOperatorStore((s) => s.setSession);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [challenge, setChallenge] = useState<{ session: string; username: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const t = setTimeout(() => firstField.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && openDialog(false);
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, challenge, openDialog]);

  if (!open || !pool) return null;

  const close = () => {
    openDialog(false);
    setPassword('');
    setNewPassword('');
    setChallenge(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = challenge
        ? await completeNewPassword(pool, challenge, newPassword)
        : await signIn(pool, email, password);
      if (r.kind === 'new-password') {
        setChallenge({ session: r.session, username: r.username });
      } else {
        setSession(r.session);
        close();
      }
    } catch (err) {
      setError(
        err instanceof CognitoError
          ? err.message
          : 'Sign-in failed. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/30 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="op-h"
        data-testid="operator-dialog"
        className="glass w-full max-w-sm rounded-[16px] bg-white/95 p-5 shadow-[0_30px_60px_-30px_rgb(40_70_130/0.6)]"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="op-h" className="text-[20px] font-medium text-ink-900">
            {challenge ? 'Set a new password' : 'Operator sign in'}
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="inline-flex size-9 items-center justify-center rounded-full text-ink-600 hover:bg-mist-100"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <p className="mt-1 text-[13px] text-ink-600">
          {challenge
            ? 'First sign-in: choose your own password (12+ characters, upper and lower case, a number and a symbol).'
            : 'For Control Room operators. Use the email and the temporary password from your invitation email.'}
        </p>
        <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
          {!challenge ? (
            <>
              <label className="text-[13px] font-medium text-ink-800">
                Email
                <input
                  ref={firstField}
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                  data-testid="operator-email"
                />
              </label>
              <label className="text-[13px] font-medium text-ink-800">
                Password
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                  data-testid="operator-password"
                />
              </label>
            </>
          ) : (
            <label className="text-[13px] font-medium text-ink-800">
              New password
              <input
                ref={firstField}
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className={inputClass}
                data-testid="operator-new-password"
              />
            </label>
          )}
          {error && (
            <p
              role="alert"
              className="text-[13px] text-critical-strong"
              data-testid="operator-error"
            >
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            data-testid="operator-submit"
            className="btn3d btn3d-primary mt-1 inline-flex min-h-11 items-center justify-center rounded-[10px] px-5 text-[15px] font-semibold disabled:opacity-60"
            {...tiltHandlers}
          >
            {busy ? 'Signing in' : challenge ? 'Save and sign in' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
