// Source: ui.harlew.com
// Component: checkbox
// Version: 0.12.0

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { cx } from "@/lib/lewui/cx";
import { checkPath, checkboxBoxClasses } from "@/components/ui/lewui/choice-marks";

export type CheckboxProps = {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  // Some but not all of a group is checked, as in a table's select-all box:
  // a dash, and "mixed" to assistive tech. Checking it is the caller's call.
  indeterminate?: boolean;
  // The visible label. Leave it out only with aria-label, e.g. in a table row.
  children?: ReactNode;
  "aria-label"?: string;
  // A line under the label, read with the box.
  description?: ReactNode;
  // A form error under the row; it marks the box invalid and is announced.
  error?: ReactNode;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  "aria-describedby"?: string;
  className?: string;
};

const rowClasses =
  "group flex cursor-default items-start gap-3 data-disabled:opacity-50";

const boxClasses = checkboxBoxClasses;

const indicatorClasses = [
  "flex items-center justify-center text-primary-foreground",
  "transition-[opacity,scale] duration-(--ui-duration-press) ease-out",
  "data-starting-style:opacity-0 data-ending-style:opacity-0",
  "motion-safe:data-starting-style:scale-90 motion-safe:data-ending-style:scale-90",
].join(" ");

const labelClasses =
  "min-w-0 text-base/6 text-foreground select-none sm:text-sm/6";

const errorClasses =
  "mt-2 ms-7.5 text-base/6 text-destructive-content sm:ms-7 sm:text-sm/6";

// The current Fieldset is a plain <fieldset>; native disabled reaches the
// hidden input but not the visible role=checkbox. Watch the enclosing one so
// the visible box and its row follow it too.
function useFieldsetDisabled(row: RefObject<HTMLElement | null>) {
  const [disabled, setDisabled] = useState(false);
  useEffect(() => {
    const fieldset = row.current?.closest("fieldset");
    if (!(fieldset instanceof HTMLFieldSetElement)) return;
    const update = () => setDisabled(fieldset.disabled);
    update();
    const observer = new MutationObserver(update);
    observer.observe(fieldset, {
      attributes: true,
      attributeFilter: ["disabled"],
    });
    return () => observer.disconnect();
  }, [row]);
  return disabled;
}

export function Checkbox({
  checked,
  defaultChecked,
  onCheckedChange,
  indeterminate = false,
  children,
  "aria-label": ariaLabel,
  description,
  error,
  name,
  required = false,
  disabled = false,
  invalid = false,
  "aria-describedby": ariaDescribedBy,
  className,
}: CheckboxProps) {
  const id = useId();
  const row = useRef<HTMLLabelElement>(null);
  const fieldsetDisabled = useFieldsetDisabled(row);
  const rowDisabled = disabled || fieldsetDisabled;
  const invalidState = invalid || Boolean(error);
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  const describedBy =
    [
      description ? descriptionId : undefined,
      ariaDescribedBy,
      error ? errorId : undefined,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <>
      <label
        ref={row}
        data-slot="checkbox-row"
        data-disabled={rowDisabled ? "" : undefined}
        className={cx(rowClasses, className)}
      >
        <BaseCheckbox.Root
          data-slot="checkbox"
          checked={checked}
          defaultChecked={defaultChecked}
          indeterminate={indeterminate}
          aria-label={ariaLabel}
          onCheckedChange={(next) => {
            if (rowDisabled) return;
            onCheckedChange?.(next);
          }}
          disabled={rowDisabled}
          name={name}
          required={required}
          aria-describedby={describedBy}
          aria-invalid={invalidState || undefined}
          data-invalid={invalidState ? "" : undefined}
          className={boxClasses}
        >
          <BaseCheckbox.Indicator
            data-slot="checkbox-indicator"
            className={indicatorClasses}
          >
            <svg
              viewBox="0 0 14 14"
              aria-hidden="true"
              className="size-3.5 sm:size-3"
              fill="none"
            >
              <path
                d={indeterminate ? "M3.5 7h7" : checkPath}
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </BaseCheckbox.Indicator>
        </BaseCheckbox.Root>
        {(children != null || description) && (
          <span data-slot="checkbox-label" className={labelClasses}>
            <span className={description ? "font-medium" : undefined}>
              {children}
            </span>
            {description && (
              <span id={descriptionId} className="block text-muted-foreground">
                {description}
              </span>
            )}
          </span>
        )}
      </label>
      {error && (
        <p id={errorId} role="alert" data-slot="checkbox-error" className={errorClasses}>
          {error}
        </p>
      )}
    </>
  );
}

