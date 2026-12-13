// Source: ui.harlew.com
// Component: select
// Version: 0.12.0

import {
  Children,
  isValidElement,
  useId,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { Select as BaseSelect } from "@base-ui/react/select";
import { LayoutGroup } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { popoverPanel } from "@/lib/lewui/transitions";
import { useField } from "@/components/ui/fieldset";
import { useFieldsetDisabled } from "@/components/ui/lewui/fieldset-state";
import { usePinnedHighlightGroup } from "@/components/ui/lewui/pinned-highlight";
import {
  checkColumnClasses,
  chevronClasses,
  controlShellClasses,
  optionClasses,
  popupClasses,
} from "@/components/ui/lewui/control-shell";
import { Highlight } from "@/components/ui/highlight";
import { Icon } from "@/components/ui/icon";

// The strips at the list's top and bottom edges while there is more to scroll
// to: hovering one scrolls the list. Base UI shows them only for a mouse. The
// panel is translucent, so the list fades its rows out under a strip rather
// than the strip covering them.
const scrollArrowClasses = cx(
  "inset-x-0 z-30 flex h-6 cursor-default items-center justify-center text-foreground",
  "data-[direction=up]:top-0 data-[direction=down]:bottom-0",
);
const listFadeClasses = cx(
  "group-has-[[data-slot=select-scroll-arrow][data-direction=up]]/select:mask-t-from-[calc(100%-2.5rem)]",
  "group-has-[[data-slot=select-scroll-arrow][data-direction=up]]/select:mask-t-to-[calc(100%-1.5rem)]",
  "group-has-[[data-slot=select-scroll-arrow][data-direction=down]]/select:mask-b-from-[calc(100%-2.5rem)]",
  "group-has-[[data-slot=select-scroll-arrow][data-direction=down]]/select:mask-b-to-[calc(100%-1.5rem)]",
);

export type SelectOptionProps<T extends string> = {
  value: T;
  children: ReactNode;
};
export type SelectProps<T extends string> = {
  value: T;
  onChange: (value: T) => void;
  children: ReactNode;
  placeholder?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  "aria-label"?: string;
};
// Declarative only: Select reads this option's props and renders the row.
export function SelectOption<T extends string>(
  _props: SelectOptionProps<T>,
): null {
  return null;
}
// The label cell of an option. It truncates so a long option never widens the
// control.
export function SelectLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<"span">) {
  return (
    <span
      data-slot="select-label"
      {...props}
      className={cx("block truncate", className)}
    />
  );
}
function isOption<T extends string>(
  child: ReactNode,
): child is ReactElement<SelectOptionProps<T>> {
  return isValidElement(child) && child.type === SelectOption;
}
// Select is one choice from a list, on Base UI's Select. The trigger shows the
// chosen option's rich children (not its raw value); a value that matches no
// option shows the placeholder. Inside a Field it takes the label, description
// and disabled state, unless `disabled` is given explicitly.
export function Select<T extends string>({
  value,
  onChange,
  children,
  placeholder,
  disabled,
  invalid = false,
  className,
  "aria-label": ariaLabel,
}: SelectProps<T>) {
  const field = useField();
  const fieldsetDisabled = useFieldsetDisabled();
  const layout = useId();
  const suppress = useRef(false);
  const pinned = usePinnedHighlightGroup();
  const options = Children.toArray(children).filter(isOption<T>);
  const chosen = options.find((option) => option.props.value === value);
  const isDisabled = fieldsetDisabled || (disabled ?? field?.disabled ?? false);
  return (
    <div className={cx("relative block w-full", className)}>
      <BaseSelect.Root<T>
        id={field?.id}
        value={chosen ? value : null}
        onValueChange={(next) => {
          if (next == null) return;
          if (suppress.current) {
            suppress.current = false;
            return;
          }
          onChange(next);
        }}
        disabled={isDisabled}
      >
        <BaseSelect.Trigger
          data-slot="control"
          data-invalid={invalid ? "" : undefined}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabel ? undefined : field?.labelId}
          aria-describedby={field?.describedBy}
          aria-invalid={invalid || undefined}
          className={cx(
            controlShellClasses,
            // The shell's ring shows focus; a button's own outline would
            // draw a second ring around it.
            "outline-hidden",
            "ps-control-3.5 pe-control-7 text-start sm:ps-control-3 sm:pe-control-6",
            "py-[calc(10px*var(--ui-density)-1px)] sm:py-[calc(6px*var(--ui-density)-1px)]",
            "[&_[data-slot=icon]]:size-5 [&_[data-slot=icon]]:shrink-0 [&_[data-slot=icon]]:text-muted-foreground sm:[&_[data-slot=icon]]:size-4",
          )}
        >
          {/* Base UI's Value and each option's ItemText are what it measures to
              open the list with the chosen option over this text. */}
          <BaseSelect.Value
            data-slot="select-value"
            className={cx(
              "min-w-0 flex-1 truncate text-start",
              !chosen && "text-shade-500",
            )}
          >
            {chosen ? chosen.props.children : placeholder}
          </BaseSelect.Value>
          <span data-slot="select-chevron" aria-hidden="true" className={chevronClasses}>
            <Icon name="chevron-up-down" className="size-5 sm:size-4" />
          </span>
        </BaseSelect.Trigger>
        <BaseSelect.Portal>
          <BaseSelect.Positioner
            sideOffset={4}
            alignItemWithTrigger
            className="z-(--ui-z-popover) outline-hidden"
          >
            <BaseSelect.Popup
              data-ui-popover=""
              onPointerEnter={() => pinned.setPointerInside(true)}
              onPointerLeave={() => {
                pinned.setPointerInside(false);
                pinned.clear();
              }}
              onKeyDownCapture={pinned.clear}
              className={cx(
                popoverPanel,
                popupClasses,
                // The list scrolls inside, under the scroll arrows, and holds
                // the panel's padding so rows scroll right to the border.
                "group/select relative flex flex-col overflow-hidden p-0",
                // Over the trigger, Base UI leaves the chosen option's text a
                // pixel above the trigger's.
                "data-[side=none]:translate-y-px",
                // Below or above the trigger the list stops at 20rem or the
                // room on that side; over it, Base UI sizes the panel to the
                // window's edge, and a cap would pull the chosen option off
                // the trigger.
                "max-h-[min(20rem,var(--available-height))] data-[side=none]:max-h-none",
                "min-w-[calc(var(--anchor-width)+1.75rem)] sm:min-w-[calc(var(--anchor-width)+1.5rem)]",
                "max-w-[calc(var(--available-width)-2rem)]",
              )}
            >
              <BaseSelect.ScrollUpArrow
                data-slot="select-scroll-arrow"
                className={scrollArrowClasses}
              >
                <Icon name="chevron-up" className="size-6" />
              </BaseSelect.ScrollUpArrow>
              {/* The list, not each option, is the stacking context: the
                  selected option's background sits above the highlight
                  (z-10 against z-20), so the highlight slides under it. */}
              <BaseSelect.List
                className={cx(
                  "isolate min-h-0 flex-1 overflow-y-auto overscroll-contain p-0.75 scroll-py-6",
                  listFadeClasses,
                )}
              >
                <LayoutGroup id={layout}>
                  {options.map((option) => (
                    <BaseSelect.Item
                      key={option.props.value}
                      value={option.props.value}
                      onClick={() => {
                        // Choosing the current option again still reports it:
                        // TimeRange reopens its dialog from "Custom range…".
                        if (chosen && option.props.value === value) {
                          suppress.current = true;
                          onChange(value);
                          // If Base UI does not also report the same value,
                          // let the next real change through.
                          window.setTimeout(() => {
                            suppress.current = false;
                          }, 0);
                        }
                      }}
                      render={(itemProps, state) => {
                        const highlighted =
                          state.highlighted ||
                          (pinned.pointerInside &&
                            pinned.active === option.props.value);
                        return (
                          <div
                            {...itemProps}
                            onPointerEnter={(event) => {
                              if (event.pointerType === "mouse")
                                pinned.pin(option.props.value);
                              itemProps.onPointerEnter?.(event);
                            }}
                            data-slot="select-option"
                            data-highlighted={highlighted ? "" : undefined}
                            className={cx(
                              optionClasses,
                              "isolation-auto",
                              "data-selected:text-selection-foreground",
                              "data-selected:data-highlighted:text-selection-foreground",
                              "data-selected:*:data-[slot=icon]:text-selection-foreground",
                              "data-selected:[&_[data-slot=icon]]:text-selection-foreground",
                              "data-highlighted:[&_[data-slot=icon]]:text-accent-foreground",
                              "[&_[data-slot=icon]]:size-5 [&_[data-slot=icon]]:shrink-0 sm:[&_[data-slot=icon]]:size-4",
                            )}
                          >
                            {highlighted && (
                              <Highlight className="pointer-events-none -z-20 bg-accent" />
                            )}
                          {state.selected && (
                            <span
                              aria-hidden="true"
                              data-slot="select-selection"
                              className="absolute inset-0 -z-10 rounded-item bg-selection forced-colors:bg-transparent"
                            />
                          )}
                          <span
                            aria-hidden="true"
                            className={cx(
                              checkColumnClasses,
                              "text-selection-foreground forced-colors:text-[CanvasText]",
                            )}
                          >
                            {state.selected && (
                              <Icon name="check" className="size-5 sm:size-4" />
                            )}
                          </span>
                          <BaseSelect.ItemText className="relative min-w-0 flex-1 truncate">
                            {option.props.children}
                          </BaseSelect.ItemText>
                          </div>
                        );
                      }}
                    />
                  ))}
                </LayoutGroup>
              </BaseSelect.List>
              <BaseSelect.ScrollDownArrow
                data-slot="select-scroll-arrow"
                className={scrollArrowClasses}
              >
                <Icon name="chevron-down" className="size-6" />
              </BaseSelect.ScrollDownArrow>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      </BaseSelect.Root>
    </div>
  );
}
