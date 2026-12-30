import { KeyboardEvent, ReactNode, useEffect, useId, useRef } from 'react';
import { LoaderCircle } from 'lucide-react';
import './ConfirmDialog.css';

interface Props {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  icon: ReactNode;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}

// A confirmation for an action that cannot be undone. Cancel has the focus, Escape and a click
// outside cancel, and Tab stays between the two buttons.
export default function ConfirmDialog({ title, children, confirmLabel, busyLabel, icon, busy, error, onCancel, onConfirm }: Props) {
  const id = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { cancelRef.current?.focus(); }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !busy) { event.stopPropagation(); onCancel(); }
    if (event.key !== 'Tab') return;
    const first = cancelRef.current; const last = confirmRef.current;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  return (
    <div className="confirm-backdrop" onClick={() => { if (!busy) onCancel(); }}>
      <section
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-text`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <h2 id={`${id}-title`}>{title}</h2>
        <div id={`${id}-text`} className="confirm-dialog-text">{children}</div>
        {error && <p className="error confirm-dialog-error" role="alert">{error}</p>}
        <div className="confirm-dialog-actions">
          <button type="button" ref={cancelRef} onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" ref={confirmRef} className="danger" onClick={onConfirm} disabled={busy}>
            {busy ? <LoaderCircle size={16} className="confirm-dialog-spin" /> : icon}{busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
