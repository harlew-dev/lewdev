// Source: ui.harlew.com
// Component: textarea
// Version: 0.12.0

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type ComponentPropsWithoutRef,
} from "react";
import { cx } from "@/lib/lewui/cx";
import { joinDescribedBy } from "@/components/ui/lewui/described-by";
import { useField } from "@/components/ui/fieldset";
import { FieldLockMarker, isEdit } from "@/components/ui/lewui/field-lock";
import { useFieldsetDisabled } from "@/components/ui/lewui/fieldset-state";
import { controlClasses, fieldClasses } from "@/components/ui/input";

export type TextareaProps = Omit<
  ComponentPropsWithoutRef<"textarea">,
  "className" | "size"
> & {
  invalid?: boolean;
  // "vertical" lets the reader drag the height; "none" fixes it.
  resize?: "vertical" | "none";
  // Grow with the content from its `rows` height, without a resize handle.
  autoResize?: boolean;
  // With autoResize: scroll inside the box after this many lines.
  maxRows?: number;
  className?: string;
};

// Textarea is a native textarea in the shared field shell. Inside a Field it
// takes the control id, description and disabled state; a locked Field makes
// it read-only and puts the lock at its top inline-end corner. The box fills
// its wrapper, starts at `rows` and scrolls when the content is longer.
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea(
    {
      invalid = false,
      resize = "vertical",
      autoResize = false,
      maxRows,
      className,
      style,
      disabled,
      id,
      readOnly,
      onKeyDown,
      onBlur,
      onPaste,
      onDrop,
      onInput,
      ...props
    },
    ref,
  ) {
    const field = useField();
    const fieldsetDisabled = useFieldsetDisabled();
    const lock = field?.lock;
    const readOnlyLock = lock?.readOnly ? lock : undefined;
    const isDisabled =
      fieldsetDisabled || (disabled ?? field?.disabled ?? false);
    const inner = useRef<HTMLTextAreaElement | null>(null);
    useImperativeHandle(ref, () => inner.current as HTMLTextAreaElement);
    const fit = useCallback(() => {
      const element = inner.current;
      if (!element || !autoResize) return;
      element.style.height = "auto";
      const style = window.getComputedStyle(element);
      const lineHeight = Number.parseFloat(style.lineHeight) || 24;
      const verticalPadding =
        (Number.parseFloat(style.paddingTop) || 0) +
        (Number.parseFloat(style.paddingBottom) || 0);
      const limit = maxRows
        ? lineHeight * maxRows + verticalPadding
        : Number.POSITIVE_INFINITY;
      const height = Math.min(element.scrollHeight, limit);
      element.style.height = `${height}px`;
      element.style.overflowY = element.scrollHeight > limit ? "auto" : "hidden";
    }, [autoResize, maxRows]);
    useEffect(() => {
      fit();
    }, [fit, props.value]);
    return (
      <span
        data-slot="control"
        data-disabled={isDisabled ? "" : undefined}
        data-invalid={invalid ? "" : undefined}
        className={cx(
          controlClasses,
          "items-stretch rounded-panel",
          className,
        )}
      >
        <textarea
          data-slot="textarea"
          id={id ?? field?.id}
          {...props}
          // A passed aria-describedby is read after the Field's own ids.
          aria-describedby={joinDescribedBy(field?.describedBy, props["aria-describedby"])}
          disabled={isDisabled}
          readOnly={readOnly || Boolean(readOnlyLock)}
          ref={inner}
          aria-invalid={invalid || undefined}
          data-invalid={invalid ? "" : undefined}
          onPaste={(event) => {
            readOnlyLock?.show();
            onPaste?.(event);
          }}
          onDrop={(event) => {
            readOnlyLock?.show();
            onDrop?.(event);
          }}
          onKeyDown={(event) => {
            if (readOnlyLock && event.key === "Escape") readOnlyLock.hide();
            else if (readOnlyLock && isEdit(event)) readOnlyLock.show();
            onKeyDown?.(event);
          }}
          onBlur={(event) => {
            lock?.hide();
            onBlur?.(event);
          }}
          onInput={(event) => {
            fit();
            onInput?.(event);
          }}
          style={{ ...style, resize: autoResize ? "none" : resize }}
          className={cx(
            fieldClasses,
            "h-full min-h-0 w-full py-2.5 ps-3.5 pe-3.5 sm:py-1.5 sm:ps-3 sm:pe-3",
            lock && "pe-10 sm:pe-9",
            "overscroll-contain",
          )}
        />
        {lock && (
          <FieldLockMarker
            lock={lock}
            className="absolute top-2 end-2 z-10"
          />
        )}
      </span>
    );
  },
);
