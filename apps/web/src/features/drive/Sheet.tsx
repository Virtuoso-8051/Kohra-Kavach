import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

/** Full-height bottom sheet (modal dialog) for Drive mode; Escape and the close button dismiss it. */
export function Sheet({
  title,
  onClose,
  children,
  footer,
  testId,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  testId: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40"
      data-testid={testId}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="flex max-h-[94svh] w-full max-w-xl flex-col rounded-t-[10px] border border-d-border bg-d-bg text-d-text outline-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-d-border px-4 py-3">
          <h2 className="text-[20px] font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex size-12 items-center justify-center rounded-[4px] border border-d-border bg-d-surface"
          >
            <X className="size-6" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer && <div className="border-t border-d-border px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}
