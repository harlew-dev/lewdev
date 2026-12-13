// Source: ui.harlew.com
// Component: feedback
// Version: 0.12.0

import type { ReactNode } from "react";
import { cx } from "@/lib/lewui/cx";
import { Button } from "@/components/ui/button";
import { Subheading } from "@/components/ui/heading";
import { Icon } from "@/components/ui/icon";
import { Text } from "@/components/ui/text";
import { Skeleton } from "@/components/ui/skeleton";
// The last failure of a form or action, ready for <ErrorNotice>. `key`
// changes with each failure so a repeated message is announced again.
export type ActionError = { message: string; key: number; requestId?: string };

// How each kind of message is marked and announced: errors as alerts,
// successes and information as polite status updates. Notice and toast share
// these. A warning says what an action will do (in a confirmation), so it's a
// note, read with the dialog rather than announced.
export const messageVariants = {
  error: {
    icon: "error",
    role: "alert",
    iconColor: "*:data-[slot=icon]:text-destructive-content",
  },
  success: {
    icon: "success",
    role: "status",
    iconColor: "*:data-[slot=icon]:text-success-content",
  },
  info: {
    icon: "info",
    role: "status",
    iconColor: "*:data-[slot=icon]:text-info-content",
  },
  warning: {
    icon: "warning",
    role: "note",
    iconColor: "*:data-[slot=icon]:text-warning-content",
  },
} as const;
export type MessageVariant = keyof typeof messageVariants;
const noticeColors: Record<MessageVariant, string> = {
  error: "border-notice-error-border bg-notice-error-bg text-notice-error-fg",
  success:
    "border-notice-success-border bg-notice-success-bg text-notice-success-fg",
  info: "border-notice-info-border bg-notice-info-bg text-notice-info-fg",
  warning:
    "border-notice-warning-border bg-notice-warning-bg text-notice-warning-fg",
};
// The close button on a Notice or toast.
export function DismissButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" aria-label="Dismiss notification" onClick={onClick}>
      <Icon name="close" size={20} />
    </Button>
  );
}
// Inline message, next to the form or list it belongs to.
export function Notice({
  variant,
  children,
  onRetry,
  onDismiss,
  className,
}: {
  variant: MessageVariant;
  children: ReactNode;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  const { icon, role, iconColor } = messageVariants[variant];
  return (
    <div
      role={role}
      data-slot="notice"
      className={cx(
        // A 1px border rather than an inset ring, so the edge stays even at
        // a fractional zoom; the padding is a pixel less to make room.
        "flex items-center gap-3 rounded-panel border px-3.75 py-2.75 text-sm/6",
        "*:data-[slot=icon]:size-5 *:data-[slot=icon]:shrink-0",
        noticeColors[variant],
        iconColor,
        className,
      )}
    >
      <Icon name={icon} size={20} />
      <span className="flex-1">{children}</span>
      {onRetry && (
        <Button variant="ghost" onClick={onRetry}>
          Try again
        </Button>
      )}
      {onDismiss && <DismissButton onClick={onDismiss} />}
    </div>
  );
}
// The last failure of a form or action (useAction's `error`), or nothing.
// Keyed by the failure, so the same message failing twice is announced twice.
// `onRetry` adds "Try again", for a page or list that failed to load.
export function ErrorNotice({
  error,
  onRetry,
  className,
}: {
  error: ActionError;
  onRetry?: () => void;
  className?: string;
}) {
  if (!error.message) return null;
  return (
    <Notice
      key={error.key}
      variant="error"
      onRetry={onRetry}
      className={className}
    >
      {error.message}
      {error.requestId && <Reference requestId={error.requestId} />}
    </Notice>
  );
}
// A failure's reference (the request's ID from a 500), for a user to quote
// to support, who find its log line by it. Selecting it selects it whole.
export function Reference({
  requestId,
  className,
}: {
  requestId: string;
  className?: string;
}) {
  return (
    <span className={cx("block text-caption opacity-80", className)}>
      Reference: <span className="font-mono select-all">{requestId}</span>
    </span>
  );
}
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div
      data-slot="empty-state"
      className="flex flex-col items-center px-4 py-12 text-center"
    >
      <Icon
        name="folder-plus"
        className="size-10 text-shade-400 dark:text-shade-500"
        aria-hidden="true"
      />
      <Subheading className="mt-4">{title}</Subheading>
      <Text className="mt-1">{description}</Text>
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
// Placeholder rows while a list loads.
export function ListSkeleton({
  label,
  rows = 3,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      data-slot="list-skeleton"
      className="divide-y divide-foreground/5"
    >
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-4 py-4">
          <Skeleton className="size-8 rounded-tag" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-20" />
        </div>
      ))}
    </div>
  );
}
