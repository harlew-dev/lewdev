// Source: ui.harlew.com
// Component: field-lock
// Version: 0.12.0

import { forwardRef, type FocusEventHandler, type MouseEvent } from "react";
import { cx } from "@/lib/lewui/cx";
import { useInteractive } from "@/lib/lewui/interactive";
import { HitArea } from "@/components/ui/lewui/hit-area";
import { Icon } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";
import type { FieldLock } from "@/components/ui/fieldset";

// The box shared by an Input's action buttons and its lock marker: 32px on a
// phone, 28px from sm, with a 44px hit area on coarse pointers.
export const fieldActionClasses = cx(
  "relative flex size-8 shrink-0 items-center justify-center rounded-tag select-none sm:size-7",
  "text-muted-foreground",
  "*:data-[slot=icon]:size-5 *:data-[slot=icon]:shrink-0 sm:*:data-[slot=icon]:size-4",
  "focus-visible:focus-ring focus-visible:outline-offset-0",
);

// Keys that would change a value: a printable character, a deletion, a paste
// or a cut. Tab, arrows and read-only shortcuts are not attempts.
export function isEdit(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}) {
  if (event.key === "Backspace" || event.key === "Delete") return true;
  if (event.ctrlKey || event.metaKey) return /^[vx]$/i.test(event.key);
  return event.key.length === 1;
}

type LockIconProps = {
  label: string;
  shield: boolean;
  className?: string;
  onFocus?: FocusEventHandler<HTMLSpanElement>;
  onBlur?: FocusEventHandler<HTMLSpanElement>;
  onMouseEnter?: (event: MouseEvent<HTMLSpanElement>) => void;
  onMouseLeave?: (event: MouseEvent<HTMLSpanElement>) => void;
  id?: string;
  "aria-describedby"?: string;
};

const LockIcon = forwardRef<HTMLSpanElement, LockIconProps>(function LockIcon(
  { label, shield, className, onFocus, onBlur, ...props },
  ref,
) {
  const interactive = useInteractive<HTMLSpanElement>({ onFocus, onBlur });
  return (
    <span
      ref={ref}
      role="img"
      data-slot="input-lock"
      aria-label={label}
      tabIndex={0}
      {...props}
      {...interactive}
      onClick={(event) => event.currentTarget.focus()}
      className={cx(fieldActionClasses, className)}
    >
      <HitArea>
        {shield ? <Icon name="shield-check" /> : <Icon name="lock" />}
      </HitArea>
    </span>
  );
});

// A locked Field's lock (or a guarded Field's shield). Its label says why, in
// the tooltip and as the icon's accessible name. Focusable, so the tooltip
// also opens from the keyboard; the field's hidden reason carries the same
// text in the control's description.
export function FieldLockMarker({
  lock,
  className,
}: {
  lock: FieldLock;
  className?: string;
}) {
  return (
    <Tooltip content={lock.label} open={lock.open}>
      <LockIcon
        label={lock.label}
        shield={!lock.readOnly}
        className={className}
      />
    </Tooltip>
  );
}
