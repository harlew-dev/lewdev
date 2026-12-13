// Source: ui.harlew.com
// Component: tag-input
// Version: 0.12.0

import {
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import { useDirection } from "@base-ui/react/direction-provider";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cx } from "@/lib/lewui/cx";
import { springs, useMotionPreset, useMotionTransition } from "@/lib/lewui/transitions";
import { Icon } from "@/components/ui/icon";
import { useField } from "@/components/ui/fieldset";
import { useFieldsetDisabled } from "@/components/ui/lewui/fieldset-state";
import { controlShellClasses } from "@/components/ui/lewui/control-shell";

// A picked tag's outline is a border that is always there, transparent until
// then, so picking it only changes a colour and nothing moves; the padding is
// 2px less to make room for it. A border, not a ring: the browser snaps a
// border to whole device pixels, so it stays even at a fractional zoom.
const tagClasses = [
  "inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-tag",
  "border-2 border-transparent bg-foreground/8 py-0 ps-1.5 pe-0.5 text-caption leading-5 text-foreground",
  "dark:bg-foreground/12",
  "data-selected:border-ring",
].join(" ");

const removeClasses = [
  "flex size-4 shrink-0 cursor-default items-center justify-center rounded-full",
  "text-muted-foreground outline-hidden",
  "transition-[background-color,color] duration-(--ui-duration-press) ease-out",
  "hover:bg-foreground/10 hover:text-foreground",
  "focus-visible:focus-ring focus-visible:outline-offset-0",
].join(" ");

/**
 * Turns short text into removable tags. Enter, a comma or leaving the field adds one, pasting a
 * comma or newline list adds several, and Backspace in an empty field picks
 * the last tag before removing it. Duplicates, the count limit and `validate`
 * are reported in a short line under the control. Tags spring in and out.
 */
export function TagInput({
  value,
  defaultValue = [],
  onValueChange,
  placeholder = "Add a tag",
  maxTags,
  validate,
  label,
  invalid = false,
  disabled = false,
  id,
  className,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: {
  // The tags, for a controlled field.
  value?: string[];
  // The initial tags of an uncontrolled field.
  defaultValue?: string[];
  onValueChange?: (tags: string[]) => void;
  placeholder?: string;
  // The most tags the field accepts.
  maxTags?: number;
  // A reason to refuse one tag, or null when it is fine.
  validate?: (tag: string) => string | null | undefined;
  // A visible label, when the field is not inside a Field.
  label?: string;
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const direction = useDirection();
  const field = useField();
  const fieldsetDisabled = useFieldsetDisabled();
  const generatedId = useId();
  const inputId = id ?? field?.id ?? `tag-input-${generatedId}`;
  const messageId = `${inputId}-message`;
  const isDisabled = disabled || fieldsetDisabled || field?.disabled === true;
  const [innerTags, setInnerTags] = useState<string[]>(defaultValue);
  const tags = value ?? innerTags;
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState(-1);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const reduce = useReducedMotion() ?? false;
  const tagTransition = useMotionPreset(springs.press);
  const layoutTransition = useMotionTransition(springs.morph);
  const describedBy =
    [
      field?.describedBy,
      ariaDescribedBy,
      message ? messageId : undefined,
    ]
      .filter(Boolean)
      .join(" ") || undefined;

  const update = (next: string[]) => {
    if (value === undefined) setInnerTags(next);
    onValueChange?.(next);
  };

  const addTags = (candidates: string[], keepRefused = false) => {
    if (isDisabled) return;
    const next = [...tags];
    let problem: string | null = null;
    for (const candidate of candidates) {
      const tag = candidate.trim();
      if (!tag) continue;
      if (next.some((item) => item.toLowerCase() === tag.toLowerCase())) {
        problem = `“${tag}” is already added.`;
        continue;
      }
      if (maxTags !== undefined && next.length >= maxTags) {
        problem =
          maxTags === 0
            ? "Tags are not allowed."
            : `You can add up to ${maxTags} tag${maxTags === 1 ? "" : "s"}.`;
        break;
      }
      const refusal = validate?.(tag);
      if (refusal) {
        problem = refusal;
        continue;
      }
      next.push(tag);
    }
    if (next.length !== tags.length) update(next);
    // Leaving the field keeps a refused entry so it can be fixed.
    if (!(keepRefused && problem)) setDraft("");
    setSelected(-1);
    setMessage(problem);
  };

  const removeAt = (index: number) => {
    const next = tags.filter((_, item) => item !== index);
    update(next);
    setSelected((current) => {
      if (current === index) return Math.min(index, next.length - 1);
      return current > index ? current - 1 : current;
    });
    setMessage(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addTags([draft]);
      return;
    }
    if (event.key === "Backspace" && draft === "") {
      if (selected === -1 && tags.length > 0) {
        event.preventDefault();
        setSelected(tags.length - 1);
      } else if (selected >= 0) {
        event.preventDefault();
        removeAt(selected);
      }
      return;
    }
    if (event.key === "Delete" && selected >= 0) {
      event.preventDefault();
      removeAt(selected);
      return;
    }
    if (event.key === "Escape" && selected >= 0) {
      event.preventDefault();
      setSelected(-1);
      return;
    }
    // Back towards the tags and forward to the input follow the screen: the
    // tags sit to the right of the input in a right-to-left page.
    const rtl = direction === "rtl";
    const backward = rtl ? "ArrowRight" : "ArrowLeft";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    if (event.key === backward && draft === "") {
      if (selected === -1 && tags.length > 0) {
        event.preventDefault();
        setSelected(tags.length - 1);
      } else if (selected > 0) {
        event.preventDefault();
        setSelected(selected - 1);
      }
      return;
    }
    if (event.key === forward && selected >= 0) {
      event.preventDefault();
      setSelected(selected + 1 < tags.length ? selected + 1 : -1);
      if (selected + 1 >= tags.length) input.current?.focus();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!/[,\n]/.test(text)) return;
    event.preventDefault();
    addTags(text.split(/[,\n]+/));
  };

  return (
    <div
      data-slot="tag-input"
      data-disabled={isDisabled ? "" : undefined}
      className={cx("flex w-full flex-col gap-2", className)}
    >
      {label !== undefined && (
        <label
          htmlFor={inputId}
          className="text-field select-none font-medium text-foreground data-disabled:opacity-50"
          data-disabled={isDisabled ? "" : undefined}
        >
          {label}
        </label>
      )}
      <span
        data-slot="control"
        data-invalid={invalid || message ? "" : undefined}
        data-disabled={isDisabled ? "" : undefined}
        className={cx(
          controlShellClasses,
          "flex-wrap gap-1.5 py-1.5 px-control-1.5 focus-within:ring-2",
        )}
        onClick={() => input.current?.focus()}
      >
        <AnimatePresence initial={false} mode="popLayout">
          {tags.map((tag, index) => (
            <motion.span
              key={tag}
              layout
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
              transition={{ ...tagTransition, layout: layoutTransition }}
              data-slot="tag"
              data-selected={selected === index ? "" : undefined}
              className={tagClasses}
            >
              <span className="min-w-0 truncate">{tag}</span>
              <button
                type="button"
                aria-label={`Remove ${tag}`}
                disabled={isDisabled}
                onClick={(event) => {
                  event.stopPropagation();
                  removeAt(index);
                }}
                className={removeClasses}
              >
                <Icon name="close" aria-hidden="true" className="size-3" />
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
        <input
          ref={input}
          id={inputId}
          type="text"
          value={draft}
          disabled={isDisabled}
          placeholder={tags.length === 0 ? placeholder : undefined}
          aria-label={label === undefined ? ariaLabel : undefined}
          aria-describedby={describedBy}
          aria-invalid={invalid || Boolean(message) || undefined}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setSelected(-1);
            setMessage(null);
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          // Text typed without Enter is still meant as a tag: leaving the
          // field adds it, so a form submitted next doesn't lose it.
          onBlur={() => {
            if (draft.trim()) addTags([draft], true);
          }}
          className={cx(
            "h-7 min-w-20 flex-1 bg-transparent px-1.5 text-field leading-6",
            "text-foreground outline-hidden placeholder:text-shade-500",
          )}
        />
      </span>
      {message && (
        <p
          id={messageId}
          data-slot="tag-input-message"
          role="status"
          className="text-field text-destructive-content"
        >
          {message}
        </p>
      )}
    </div>
  );
}
