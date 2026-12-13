// Source: ui.harlew.com
// Component: fieldset
// Version: 0.12.0

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { cx } from "@/lib/lewui/cx";
import { FieldsetDisabledContext } from "@/components/ui/lewui/fieldset-state";
// A locked field's value can't be changed. `label` says why: the lock's tooltip
// and the control's description. `open` while the tooltip answers an attempt to
// edit the value (`show`), for a few seconds after the last one.
export type FieldLock = {
  label: string;
  // A locked field's input can't be edited. A guarded one's can: the lock
  // only says what saving the change will ask for.
  readOnly: boolean;
  open: boolean;
  show: () => void;
  hide: () => void;
};
// Field wires its label, description and error message to the control inside it.
type FieldContextValue = {
  id: string;
  labelId: string;
  describedBy: string | undefined;
  disabled: boolean;
  lock: FieldLock | undefined;
  register: (part: "description" | "error", present: boolean) => void;
  descriptionId: string;
  errorId: string;
};
const FieldContext = createContext<FieldContextValue | null>(null);
export function useField() {
  return useContext(FieldContext);
}
// Spacing between a field's label, control, description and error. The one
// exception is a description directly under the label: it belongs to the
// label (4px), not the control (12px). A visually hidden label is absolutely
// positioned, so it adds no gap of its own.
const fieldClasses = cx(
  "flex flex-col gap-3",
  "[&>[data-slot=label]+[data-slot=description]]:-mt-2",
);
// A fieldset stacks a legend, optional body text, then the first field block.
const fieldsetClasses = cx(
  "flex flex-col",
  "[&>legend+p]:mt-1",
  "[&>legend+[data-slot=field]]:mt-6",
  "[&>legend+[data-slot=field-group]]:mt-6",
  "[&>p+[data-slot=field]]:mt-6",
  "[&>p+[data-slot=field-group]]:mt-6",
  // A group of checkboxes or radios laid out with Stack.
  "[&>legend+[data-slot=stack]]:mt-3 [&>p+[data-slot=stack]]:mt-4",
);
export function Fieldset({
  className,
  disabled = false,
  ...props
}: ComponentPropsWithoutRef<"fieldset">) {
  return (
    <FieldsetDisabledContext.Provider value={disabled}>
      <fieldset
        data-slot="fieldset"
        data-disabled={disabled ? "" : undefined}
        aria-disabled={disabled || undefined}
        {...props}
        disabled={disabled}
        className={cx(fieldsetClasses, className)}
      />
    </FieldsetDisabledContext.Provider>
  );
}
export function Legend({
  className,
  ...props
}: ComponentPropsWithoutRef<"legend">) {
  const disabled = useContext(FieldsetDisabledContext);
  return (
    <legend
      data-slot="legend"
      data-disabled={disabled ? "" : undefined}
      {...props}
      className={cx(
        "text-field font-heading font-(--ui-heading-weight) text-foreground data-disabled:opacity-50",
        className,
      )}
    />
  );
}
export function FieldGroup({
  className,
  ...props
}: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      data-slot="field-group"
      {...props}
      className={cx("space-y-8", className)}
    />
  );
}
const lockShownFor = 3000;
function useLock(
  locked: boolean | string,
  guarded: string | undefined,
): FieldLock | undefined {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, []);
  const show = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(true);
    timer.current = window.setTimeout(() => setOpen(false), lockShownFor);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return useMemo(() => {
    if (locked !== false) {
      const label = locked === true ? "Can’t be changed" : locked;
      return { label, readOnly: true, open, show, hide };
    }
    if (guarded) return { label: guarded, readOnly: false, open, show, hide };
    return undefined;
  }, [locked, guarded, open, show, hide]);
}
// `locked` (true, or why: "Your email can’t be changed") makes the
// control read-only, puts a lock at the end of it, and shows the lock's
// tooltip when someone tries to type in it. `guarded` (the reason: "Confirming
// it’s you is required to change this") keeps the control editable but puts the
// same marker at the end of it, whose tooltip opens on hover and focus only.
export function Field({
  className,
  disabled = false,
  locked = false,
  guarded,
  children,
  ...props
}: {
  disabled?: boolean;
  locked?: boolean | string;
  guarded?: string;
} & ComponentPropsWithoutRef<"div">) {
  const fieldsetDisabled = useContext(FieldsetDisabledContext);
  const isDisabled = disabled || fieldsetDisabled;
  const id = useId();
  const lock = useLock(locked, guarded);
  const [parts, setParts] = useState({ description: false, error: false });
  // Stable, so Description/ErrorMessage register once rather than on every change.
  const register = useCallback(
    (part: "description" | "error", present: boolean) =>
      setParts((current) =>
        current[part] === present ? current : { ...current, [part]: present },
      ),
    [],
  );
  const value = useMemo<FieldContextValue>(() => {
    const descriptionId = `${id}-description`;
    const errorId = `${id}-error`;
    const describedBy = [
      parts.description && descriptionId,
      parts.error && errorId,
      lock && `${id}-lock`,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      id: `${id}-control`,
      labelId: `${id}-label`,
      descriptionId,
      errorId,
      describedBy: describedBy || undefined,
      disabled: isDisabled,
      lock,
      register,
    };
  }, [id, parts, isDisabled, lock, register]);
  return (
    <FieldContext.Provider value={value}>
      {/* A visually hidden label (sr-only) adds no space above the control. */}
      <div
        data-slot="field"
        {...props}
        data-disabled={isDisabled ? "" : undefined}
        className={cx(fieldClasses, className)}
      >
        {children}
        {/* Why it's locked, read with the control. The lock icon itself
            can't carry the id: BaseUI's Tooltip sets the id of its child. */}
        {lock && (
          <span id={`${id}-lock`} hidden>
            {lock.label}
          </span>
        )}
      </div>
    </FieldContext.Provider>
  );
}
export function Label({
  className,
  ...props
}: ComponentPropsWithoutRef<"label">) {
  const field = useField();
  const fieldsetDisabled = useContext(FieldsetDisabledContext);
  const disabled = field?.disabled ?? fieldsetDisabled;
  return (
    <label
      data-slot="label"
      id={field?.labelId}
      htmlFor={field?.id}
      data-disabled={disabled ? "" : undefined}
      {...props}
      className={cx(
        "text-field select-none text-foreground font-medium data-disabled:opacity-50",
        className,
      )}
    />
  );
}
function useRegister(part: "description" | "error") {
  const register = useField()?.register;
  useEffect(() => {
    register?.(part, true);
    return () => register?.(part, false);
  }, [register, part]);
}
export function Description({
  className,
  ...props
}: ComponentPropsWithoutRef<"p">) {
  const field = useField();
  useRegister("description");
  return (
    <p
      data-slot="description"
      id={field?.descriptionId}
      data-disabled={field?.disabled ? "" : undefined}
      {...props}
      className={cx(
        "text-field text-muted-foreground data-disabled:opacity-50",
        className,
      )}
    />
  );
}
export function ErrorMessage({
  className,
  ...props
}: ComponentPropsWithoutRef<"p">) {
  const field = useField();
  useRegister("error");
  return (
    <p
      data-slot="error"
      id={field?.errorId}
      data-disabled={field?.disabled ? "" : undefined}
      {...props}
      className={cx(
        "text-field text-destructive-content data-disabled:opacity-50",
        className,
      )}
    />
  );
}
