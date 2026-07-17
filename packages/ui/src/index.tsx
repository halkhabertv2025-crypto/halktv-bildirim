'use client';

import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

function classes(...values: readonly (string | false | null | undefined)[]): string {
  return values.filter(Boolean).join(' ');
}

export interface EnvironmentBadgeProps {
  readonly children: ReactNode;
  readonly environment?: string | undefined;
}

export function EnvironmentBadge({ children, environment = 'development' }: EnvironmentBadgeProps) {
  return (
    <strong className={`environment-badge environment-${environment}`} aria-label="Çalışma ortamı">
      {children}
    </strong>
  );
}

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    readonly variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
    readonly size?: 'sm' | 'md';
  }
>(function Button({ className, variant = 'primary', size = 'md', type = 'button', ...props }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={classes('button', `button-${variant}`, `button-${size}`, className)}
      {...props}
    />
  );
});

export function Card({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { readonly children: ReactNode }) {
  return <section className={classes('card', className)} {...props} />;
}

export function StatusBadge({
  status,
  children,
}: {
  readonly status: string;
  readonly children?: ReactNode;
}) {
  return (
    <span className={`status-badge status-${status}`} aria-label={`Durum: ${status}`}>
      <span aria-hidden="true" className="status-dot" />
      {children ?? status}
    </span>
  );
}

export function Field({
  label,
  description,
  error,
  required,
  children,
}: {
  readonly label: string;
  readonly description?: string | undefined;
  readonly error?: string | undefined;
  readonly required?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </span>
      {description ? (
        <span id={`${id}-description`} className="field-description">
          {description}
        </span>
      ) : null}
      {children}
      {error ? (
        <span role="alert" className="field-error">
          {error}
        </span>
      ) : null}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return <input ref={ref} className={classes('input', className)} {...props} />;
  },
);

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={classes('textarea', className)} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, ...props }, ref) {
    return <select ref={ref} className={classes('select', className)} {...props} />;
  },
);

export function Skeleton({ className }: { readonly className?: string | undefined }) {
  return <span className={classes('skeleton', className)} aria-label="Yükleniyor" />;
}

export function EmptyState({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode | undefined;
}) {
  return (
    <Card className="empty-state">
      <div className="empty-state-icon" aria-hidden="true">
        ◌
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </Card>
  );
}

export function ErrorState({
  title = 'Bir sorun oluştu',
  message,
  requestId,
  onRetry,
}: {
  readonly title?: string | undefined;
  readonly message: string;
  readonly requestId?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <Card className="error-state" role="alert">
      <h2>{title}</h2>
      <p>{message}</p>
      {requestId ? <small>İstek kimliği: {requestId}</small> : null}
      {onRetry ? <Button onClick={onRetry}>Yeniden dene</Button> : null}
    </Card>
  );
}

export function MetricCard({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly detail?: ReactNode | undefined;
}) {
  return (
    <Card className="metric-card">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail ? <small>{detail}</small> : null}
    </Card>
  );
}

export function Dialog({
  open,
  title,
  description,
  children,
  onClose,
  closeLabel = 'Kapat',
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string | undefined;
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly closeLabel?: string | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      aria-labelledby="dialog-title"
      aria-describedby={description ? 'dialog-description' : undefined}
    >
      <div className="dialog-header">
        <div>
          <h2 id="dialog-title">{title}</h2>
          {description ? <p id="dialog-description">{description}</p> : null}
        </div>
        <Button variant="ghost" aria-label={closeLabel} onClick={onClose}>
          ×
        </Button>
      </div>
      {children}
    </dialog>
  );
}

export function DataTable({
  caption,
  headers,
  children,
  rows,
}: {
  readonly caption: string;
  readonly headers: readonly string[];
  readonly children?: ReactNode | undefined;
  readonly rows?: readonly (readonly ReactNode[])[] | undefined;
}) {
  return (
    <div className="table-scroll" tabIndex={0}>
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {children ??
            rows?.map((row, rowIndex) => (
              <tr key={String(rowIndex)}>
                {row.map((cell, cellIndex) => (
                  <td key={String(cellIndex)}>{cell}</td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
