// Source: ui.harlew.com
// Component: input
// Version: 0.12.0

import {
  Children,
  createContext,
  forwardRef,
  isValidElement,
  useContext,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEventHandler,
  type ReactNode,
} from "react";
import { Input as BaseInput } from "@base-ui/react/input";
import { cx } from "@/lib/lewui/cx";
import { joinDescribedBy } from "@/components/ui/lewui/described-by";
import { useInteractive } from "@/lib/lewui/interactive";
import { useField } from "@/components/ui/fieldset";
import {
  FieldLockMarker,
  fieldActionClasses,
  isEdit,
} from "@/components/ui/lewui/field-lock";
import { useFieldsetDisabled } from "@/components/ui/lewui/fieldset-state";
import { HitArea } from "@/components/ui/lewui/hit-area";
import { controlShellClasses } from "@/components/ui/lewui/control-shell";
import { Icon } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";

// The bordered control wrapper shared with Textarea (data-slot="control").
export const controlClasses = controlShellClasses;
// Text field styles shared with Textarea. The hover states use `hover:`
// rather than `data-hover:`: a text field has no interactive state attributes.
export const fieldClasses = cx(
  "block w-full min-w-0 bg-transparent outline-hidden",
  "text-field leading-6 text-foreground placeholder:text-shade-500",
  "dark:scheme-dark",
);
// Blurred, the input's own text is invisible and BlurredText draws it.
const inputClasses = cx(
  fieldClasses,
  "h-full flex-1 py-0 ps-control-3.5 pe-control-3.5 sm:ps-control-3 sm:pe-control-3",
  "data-blurred:text-transparent data-blurred:caret-transparent",
);
const maskToggleClasses = cx(
  "relative z-10 flex w-10 shrink-0 items-center justify-center self-stretch rounded-e-control",
  "text-muted-foreground outline-hidden",
  "data-hover:text-shade-700 dark:data-hover:text-shade-200",
  "focus-visible:focus-ring focus-visible:outline-offset-0",
  "sm:w-9",
);
// One action or the mask toggle at the end of an input makes room for it.
function endPadding(slots: number) {
  if (slots <= 0) return "";
  if (slots === 1)
    return "pe-10 sm:pe-9 [@media(pointer:coarse)]:pe-12 sm:[@media(pointer:coarse)]:pe-12";
  if (slots === 2)
    return "pe-[4.5rem] sm:pe-16 [@media(pointer:coarse)]:pe-24 sm:[@media(pointer:coarse)]:pe-24";
  return "pe-[5.5rem] sm:pe-[4.5rem]";
}
function startPadding(leading: boolean) {
  return leading ? "ps-control-10 sm:ps-control-8" : "";
}
// The eye on a password field that shows or hides its text.
function MaskToggle({
  masked,
  onToggle,
}: {
  masked: boolean;
  onToggle: () => void;
}) {
  const interactive = useInteractive<HTMLButtonElement>({});
  return (
    <button
      type="button"
      data-slot="mask-toggle"
      aria-label={masked ? "Show password text" : "Hide password text"}
      onClick={onToggle}
      {...interactive}
      className={maskToggleClasses}
    >
      <HitArea>
        {masked ? <ShowIcon /> : <HideIcon />}
      </HitArea>
    </button>
  );
}
const ShowIcon = () => <Icon name="eye" className="size-5 sm:size-4" />;
const HideIcon = () => <Icon name="eye-off" className="size-5 sm:size-4" />;
export type InputProps = Omit<
  ComponentPropsWithoutRef<"input">,
  "className" | "size"
> & {
  invalid?: boolean;
  // Something sensitive but not secret, e.g. an email address: it's in the
  // page, blurred unreadable until shown. A secret stays out of the page
  // instead (a masked value, or Reveal). With `onReveal`, clicking anywhere
  // on it, or on its "Click to reveal" tooltip, calls that; keyboard users need
  // another way, such as an eye InputButton.
  blurred?: boolean;
  onReveal?: () => void;
  minLength?: number;
  className?: string;
};
// Input on top of Base UI's Input. Inside a <Field> it takes the field's
// id, description, disabled state and lock: a locked field's input is
// read-only, ends with the lock (in its InputGroup's InputActions, or its own
// when it has no group), and a try at typing, deleting, pasting or dropping
// shows the lock's tooltip. Escape or leaving the input hides it.
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    invalid = false,
    blurred = false,
    onReveal,
    minLength,
    className,
    type,
    readOnly,
    disabled,
    onKeyDown,
    onBlur,
    onPaste,
    onDrop,
    ...props
  },
  ref,
) {
  const field = useField();
  const fieldsetDisabled = useFieldsetDisabled();
  const lock = field?.lock;
  const readOnlyLock = lock?.readOnly ? lock : undefined;
  const grouped = useContext(InputGroupContext);
  const [masked, setMasked] = useState(true);
  const password = type === "password";
  const isDisabled = fieldsetDisabled || (disabled ?? field?.disabled ?? false);
  const leading = Boolean(grouped?.leading);
  const endSlots =
    (grouped?.actions ?? 0) +
    (grouped?.trailing ? 1 : 0) +
    (password ? 1 : 0);
  const trailingOnly =
    !grouped?.actions && grouped?.trailing && !password ? true : false;
  const padding = cx(
    startPadding(leading),
    trailingOnly ? "pe-control-10 sm:pe-control-8" : endPadding(endSlots),
  );
  const overlay = blurred ? (
    <BlurredText
      value={String(props.value ?? "")}
      onReveal={onReveal}
      padding={padding}
    />
  ) : null;
  const shell = (wrapperClassName?: string) => (
    <span
      data-slot="control"
      data-disabled={isDisabled ? "" : undefined}
      data-invalid={invalid ? "" : undefined}
      className={cx(controlClasses, wrapperClassName)}
    >
      <BaseInput
        data-slot="input"
        id={field?.id}
        {...props}
        // A passed aria-describedby is read after the Field's own ids.
        aria-describedby={joinDescribedBy(field?.describedBy, props["aria-describedby"])}
        disabled={isDisabled}
        type={password && !masked ? "text" : type}
        readOnly={readOnly || Boolean(readOnlyLock)}
        ref={ref}
        minLength={minLength}
        aria-invalid={invalid || undefined}
        data-invalid={invalid ? "" : undefined}
        data-blurred={blurred ? "" : undefined}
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
        className={cx(inputClasses, padding)}
      />
      {password && (
        <MaskToggle masked={masked} onToggle={() => setMasked((m) => !m)} />
      )}
      {overlay}
    </span>
  );
  if (!lock || grouped) return shell(className);
  return (
    <InputGroup className={className}>
      {shell()}
      <InputActions />
    </InputGroup>
  );
});
// The value drawn blurred over a blurred Input. It's outside the input, which
// would clip the blur to its line. Its padding matches the input's, InputGroup
// included. The input underneath keeps the value for its label and screen
// readers, so this is hidden from them.
function BlurredText({
  value,
  onReveal,
  padding,
}: {
  value: string;
  onReveal?: () => void;
  padding: string;
}) {
  const classes = cx(
    "absolute inset-0 flex items-center text-start",
    padding,
    "text-field leading-6 text-foreground",
  );
  const text = (
    <span className="min-w-0 flex-1 truncate blur-[4px]">{value}</span>
  );
  if (!onReveal)
    return (
      <span
        data-slot="blurred"
        aria-hidden="true"
        onClick={(event) => {
          event.currentTarget.parentElement
            ?.querySelector<HTMLInputElement>("input")
            ?.focus();
        }}
        className={cx(classes, "pointer-events-none")}
      >
        {text}
      </span>
    );
  return (
    <Tooltip content="Click to reveal" onClick={onReveal}>
      <button
        type="button"
        data-slot="blurred"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onReveal}
        className={cx(classes, "cursor-pointer focus:outline-hidden")}
      >
        {text}
      </button>
    </Tooltip>
  );
}
type InputGroupState = {
  leading: boolean;
  trailing: boolean;
  actions: number;
};
// Tells an Input it's in an InputGroup, whose InputActions show its lock.
const InputGroupContext = createContext<InputGroupState | null>(null);
// Whether a child is one of the decorative icons a group puts beside its input.
function isIcon(child: ReactNode) {
  return (
    isValidElement<{ name?: string; "data-slot"?: string }>(child) &&
    (child.type === Icon || child.props["data-slot"] === "icon")
  );
}
function isInput(child: ReactNode) {
  return isValidElement(child) && child.type === Input;
}
function isActions(child: ReactNode) {
  return isValidElement<{ children?: ReactNode }>(child) && child.type === InputActions;
}
// Positions a leading/trailing icon inside an Input, or InputActions at its
// end. The input's padding makes room for them. In a locked Field, the lock
// goes at the end of the InputActions, and InputGroup renders an empty
// InputActions when the consumer gave none, so the marker still appears.
export function InputGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const items = Children.toArray(children);
  const inputIndex = items.findIndex(isInput);
  const leading = items
    .slice(0, inputIndex < 0 ? 0 : inputIndex)
    .some(isIcon);
  const trailing = items
    .slice(inputIndex + 1)
    .some(isIcon);
  const actionsElement = items.find(isActions);
  const ownActions = isValidElement<{ children?: ReactNode }>(actionsElement)
    ? Children.count(actionsElement.props.children)
    : 0;
  const lock = useField()?.lock;
  const actions = ownActions + (lock ? 1 : 0);
  const content =
    lock && !actionsElement
      ? [...items, <InputActions key="__input-lock" />]
      : items;
  return (
    <InputGroupContext.Provider value={{ leading, trailing, actions }}>
      <span
        data-slot="input-group"
        className={cx(
          "relative block w-full",
          "[&>svg[data-slot=icon]]:pointer-events-none [&>svg[data-slot=icon]]:z-10",
          "[&>svg[data-slot=icon]]:absolute [&>svg[data-slot=icon]]:top-1/2 [&>svg[data-slot=icon]]:-translate-y-1/2",
          "[&>svg[data-slot=icon]]:size-5 sm:[&>svg[data-slot=icon]]:size-4",
          "[&>svg[data-slot=icon]]:text-muted-foreground",
          "[&>svg[data-slot=icon]:first-child]:start-control-3.5 sm:[&>svg[data-slot=icon]:first-child]:start-control-3",
          "[&>svg[data-slot=icon]:last-child]:end-control-3.5 sm:[&>svg[data-slot=icon]:last-child]:end-control-3",
          className,
        )}
      >
        {content}
      </span>
    </InputGroupContext.Provider>
  );
}
// Controls at the end of an Input in an InputGroup: InputButtons, then a
// locked Field's lock.
export function InputActions({ children }: { children?: ReactNode }) {
  const lock = useField()?.lock;
  return (
    <span
      data-slot="actions"
      className="absolute inset-y-0 end-1 z-10 flex items-center"
    >
      {children}
      {lock && <FieldLockMarker lock={lock} />}
    </span>
  );
}
type ActionProps<T> = Pick<
  ComponentPropsWithoutRef<"span">,
  "onMouseEnter" | "onMouseLeave" | "id" | "aria-describedby"
> & {
  onFocus?: FocusEventHandler<T>;
  onBlur?: FocusEventHandler<T>;
};
export type InputButtonProps = ActionProps<HTMLButtonElement> & {
  "aria-label": string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
};
// An icon button inside an Input, e.g. Copy. Wrap it in a Tooltip naming it.
export const InputButton = forwardRef<HTMLButtonElement, InputButtonProps>(
  function InputButton(
    { onFocus, onBlur, disabled = false, children, ...props },
    ref,
  ) {
    const interactive = useInteractive<HTMLButtonElement>({ onFocus, onBlur });
    return (
      <button
        ref={ref}
        type="button"
        data-slot="input-button"
        {...props}
        disabled={disabled}
        {...interactive}
        className={cx(
          fieldActionClasses,
          "transition-[background-color,color,scale] duration-(--ui-duration-press) ease-out",
          "motion-safe:not-data-disabled:data-active:scale-(--ui-press-scale)",
          "data-hover:bg-foreground/5 data-active:bg-foreground/5 data-hover:text-shade-700",
          "dark:data-hover:bg-foreground/10 dark:data-active:bg-foreground/10 dark:data-hover:text-shade-300",
          // As a menu's or popover's trigger, it keeps the hover look while open.
          "data-popup-open:bg-foreground/5 data-popup-open:text-shade-700",
          "dark:data-popup-open:bg-foreground/10 dark:data-popup-open:text-shade-300",
          "data-disabled:pointer-events-none data-disabled:opacity-50",
        )}
      >
        <HitArea>{children}</HitArea>
      </button>
    );
  },
);
