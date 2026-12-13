// Source: ui.harlew.com
// Component: composer
// Version: 0.12.0

import {
  Children,
  cloneElement,
  createContext,
  forwardRef,
  Fragment,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentPropsWithoutRef,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useDirection } from "@base-ui/react/direction-provider";
import { submenuPlacement } from "@/components/ui/lewui/submenu";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from "motion/react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ChatStatus, FileUIPart } from "ai";
import { cx } from "@/lib/lewui/cx";
import {
  fileValidationError,
  formatFileSize,
  maxFilesError,
} from "@/lib/lewui/file-validation";
import { popoverPanel, springs, useMotionPreset } from "@/lib/lewui/transitions";
import {
  optionClasses,
  popupClasses,
} from "@/components/ui/lewui/control-shell";
import {
  PinnedHighlightGroupProvider,
  usePinnedHighlight,
  usePinnedHighlightGroup,
} from "@/components/ui/lewui/pinned-highlight";
import {
  MenuItemLabel,
  MenuShortcut,
  MenuSubmenu,
  MenuSubmenuTrigger,
} from "@/components/ui/menu";
import { Textarea } from "@/components/ui/textarea";
import { Icon, type IconName } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";
import { Highlight } from "@/components/ui/highlight";
import { aiMenuSurface, useMenuPages } from "@/components/ui/lewui/menu-surface";

/** One command in the `/` menu. Selecting it inserts `/${name} `. */
export interface ComposerCommand {
  id: string;
  /** The token written after the slash: `summarize` becomes `/summarize `. */
  name: string;
  label?: string;
  description?: string;
  icon?: ReactNode;
}

export interface ComposerMessage {
  text: string;
  /**
   * File parts, the shape `useChat().sendMessage` accepts: data URLs, or the
   * parts `onUpload` returned.
   */
  files: FileUIPart[];
}

/** What `onUpload` is given besides the file. */
export interface ComposerUploadOptions {
  /**
   * Report progress from 0 to 1. Without it a short segment travels round
   * the tile's edge.
   */
  onProgress: (progress: number) => void;
  /** Aborted when the file is removed or the composer unmounts. */
  signal: AbortSignal;
}

export type ComposerUpload = (
  file: File,
  options: ComposerUploadOptions,
) => Promise<FileUIPart>;

type AttachmentStatus = "queued" | "uploading" | "ready" | "error";

type Attachment = {
  id: string;
  file: File;
  /** An object URL for an image thumbnail, revoked with the attachment. */
  preview?: string;
  status: AttachmentStatus;
  /** Upload progress from 0 to 1, when `onUpload` reports it. */
  progress?: number;
  /** The uploaded part, when `onUpload` finished. */
  part?: FileUIPart;
  controller?: AbortController;
  /** When it joined the queue: queued files start oldest first. */
  queuedAt?: number;
};

let attachmentId = 0;

function nextAttachmentId() {
  attachmentId += 1;
  return `composer-attachment-${attachmentId}`;
}

let queueTicket = 0;

function nextQueueTicket() {
  queueTicket += 1;
  return queueTicket;
}

function readFilePart(file: File): Promise<FileUIPart> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve({
        type: "file",
        mediaType: file.type || "application/octet-stream",
        filename: file.name,
        url: String(reader.result),
      });
    };
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

// The composer's container, which its toolbar controls query to fold.
const container = "@container/composer";

// Every toolbar control is 32px and pressable, so it takes the control radius.
const toolbarButtonClasses = [
  "relative flex h-8 cursor-default items-center justify-center rounded-control",
  "text-muted-foreground transition-[background-color,color] duration-(--ui-duration-press) ease-out",
  "hover:bg-accent hover:text-foreground focus-visible:focus-ring",
  "aria-pressed:bg-accent aria-pressed:text-foreground",
  "data-popup-open:bg-accent data-popup-open:text-foreground",
  "disabled:opacity-40 disabled:hover:bg-transparent",
  "[&_svg]:shrink-0",
].join(" ");

// An icon alone is a 32px square with an 18px icon.
const iconButtonClasses = "w-8 shrink-0 [&_svg]:size-4.5";

// With text it is a chip, as ModelPicker's chip trigger: 16px icons and the
// caption size. In the toolbar it keeps its width, and a long name (a branch)
// truncates at 10rem; in a header or footer it also shrinks to fit.
const textButtonClasses =
  "shrink-0 gap-1.5 px-2 text-caption whitespace-nowrap [&_svg]:size-4";

// Text given straight to a ComposerButton, wrapped so it can truncate.
function withTextWrapped(children: ReactNode): {
  content: ReactNode;
  hasText: boolean;
} {
  let hasText = false;
  const content = Children.map(children, (child) => {
    if (typeof child !== "string" && typeof child !== "number") return child;
    if (String(child).trim() === "") return child;
    hasText = true;
    return (
      <span data-slot="composer-button-text" className="max-w-40 truncate">
        {child}
      </span>
    );
  });
  return { content, hasText };
}

function PlusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
    >
      <path d="M10 4.25v11.5M4.25 10h11.5" />
    </svg>
  );
}

/**
 * A 32px button for the composer: a mic, a tools menu's trigger. With only
 * an icon it is a square; with text among its children (an icon, `Auto`, a
 * chevron) it is a quiet chip, such as a menu's trigger in a header. `label`
 * is its accessible name, so it must include any text it shows. Pass
 * `aria-pressed` for a button that stays on.
 */
export const ComposerButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    label: string;
    children: ReactNode;
  }
>(function ComposerButton(
  { label, children, className, type = "button", ...props },
  ref,
) {
  const { content, hasText } = withTextWrapped(children);
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      data-slot="composer-button"
      data-text={hasText ? "" : undefined}
      {...props}
      className={cx(
        toolbarButtonClasses,
        hasText ? textButtonClasses : iconButtonClasses,
        className,
      )}
    >
      {content}
    </button>
  );
});

/**
 * An outlined chip that switches a mode on for the next message, such as web
 * search or extended thinking. It reports `aria-pressed` and fills when on.
 * In a composer narrower than 480px a chip with an icon folds to the icon,
 * and its label stays as the accessible name.
 */
export const ComposerToggle = forwardRef<
  HTMLButtonElement,
  Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "children" | "onChange" | "aria-pressed" | "type"
  > & {
    pressed?: boolean;
    defaultPressed?: boolean;
    onPressedChange?: (pressed: boolean) => void;
    icon?: ReactNode;
    children: ReactNode;
  }
>(function ComposerToggle(
  {
    pressed,
    defaultPressed = false,
    onPressedChange,
    icon,
    children,
    className,
    onClick,
    ...props
  },
  ref,
) {
  const [innerPressed, setInnerPressed] = useState(defaultPressed);
  const on = pressed ?? innerPressed;
  const folds = Boolean(icon);

  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={on}
      data-slot="composer-toggle"
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (pressed === undefined) setInnerPressed(!on);
        onPressedChange?.(!on);
      }}
      className={cx(
        "flex h-8 min-w-0 shrink-0 cursor-default items-center justify-center gap-1.5 rounded-control border px-control-2.5",
        "text-caption whitespace-nowrap",
        "transition-[background-color,border-color,color] duration-(--ui-duration-press) ease-out",
        "focus-visible:focus-ring disabled:opacity-40",
        "[&_svg]:size-4 [&_svg]:shrink-0",
        on
          ? "border-foreground/25 bg-accent text-foreground"
          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
        // Folded, an unpressed chip drops its outline like the other icon
        // buttons; a pressed one keeps it so the state still reads.
        folds &&
          "@max-[30rem]/composer:w-8 @max-[30rem]/composer:px-0 @max-[30rem]/composer:aria-[pressed=false]:border-transparent",
        className,
      )}
    >
      {icon}
      <span
        className={cx("truncate", folds && "@max-[30rem]/composer:sr-only")}
      >
        {children}
      </span>
    </button>
  );
});

/** What `useComposer` gives the parts rendered inside a `Composer`. */
export interface ComposerApi {
  /** Opens the system file picker, as the default `+` does. */
  openFilePicker: () => void;
  /**
   * Adds files as tiles, through the same checks and `onUpload` as a drop or
   * a paste.
   */
  addFiles: (files: File[] | FileList) => void;
  /** True while the composer is disabled or reading files for a send. */
  disabled: boolean;
  /** The composer's own limits, to hand on to a dropzone. */
  accept?: string;
  maxFiles?: number;
  maxFileSize?: number;
  /** How many files upload at once; the rest wait their turn. */
  maxConcurrentUploads: number;
}

const ComposerContext = createContext<ComposerApi | null>(null);

/**
 * The composer around the caller: open the file picker or add files from a
 * custom attach control, such as a dialog with a dropzone.
 */
export function useComposer(): ComposerApi {
  const context = useContext(ComposerContext);
  if (!context) {
    throw new Error("useComposer must be used inside <Composer>.");
  }
  return context;
}

function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent;
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const subscribeToNothing = () => () => {};

// The platform never changes, so there is nothing to subscribe to; the server
// renders the non-Apple hint.
function useApplePlatform() {
  return useSyncExternalStore(subscribeToNothing, isApplePlatform, () => false);
}

// Mod+U: Command on Apple platforms, Control elsewhere.
function isAttachShortcut(event: KeyboardEvent) {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "u") {
    return false;
  }
  return isApplePlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * The plain `+`: a 32px icon button that opens the file picker. Pass
 * `onClick` to do something else instead, such as opening a dialog.
 */
export const ComposerAttachButton = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    label?: string;
    children?: ReactNode;
  }
>(function ComposerAttachButton(
  { label = "Attach files", children, onClick, disabled, ...props },
  ref,
) {
  const composer = useComposer();
  return (
    <ComposerButton
      ref={ref}
      label={label}
      data-slot="composer-attach"
      disabled={disabled ?? composer.disabled}
      {...props}
      onClick={(event) => {
        if (onClick) onClick(event);
        else composer.openFilePicker();
      }}
    >
      {children ?? <PlusIcon />}
    </ComposerButton>
  );
});

// The attach menu's rows match Menu's: icon, label and trailing columns on
// the popup's grid.
const attachRowClasses = cx(
  optionClasses,
  "col-span-full grid grid-cols-subgrid gap-x-0 rounded-item",
  "ps-3.5 pe-3.5 sm:ps-3 sm:pe-3",
  "group/menu-item",
  "*:data-[slot=icon]:-ms-0.5 *:data-[slot=icon]:me-2 *:data-[slot=icon]:size-5 sm:*:data-[slot=icon]:size-4",
  "data-highlighted:*:data-[slot=icon]:text-accent-foreground",
);

// An `icon` prop's wrapper, so any 20px or 24px icon fills the row's slot.
const iconSlotClasses =
  "flex shrink-0 items-center justify-center [&>svg]:size-full";

const trailingClasses =
  "col-start-3 row-start-1 ms-8 justify-self-end text-muted-foreground group-data-[highlighted]/menu-item:text-accent-foreground";

const dividerClasses = "mx-1 my-1 h-px shrink-0 bg-border";

type RowRenderProps = ComponentPropsWithoutRef<"div"> & {
  "data-highlighted"?: string;
};

// A row's render function: Base UI's props on a div, with the popup's
// sliding highlight, which stays on the last row the pointer touched while
// it rests on a separator or the padding.
function useAttachRowRender() {
  const pinned = usePinnedHighlight(useId());
  return (props: RowRenderProps, state: { highlighted: boolean }) => {
    const { "data-highlighted": _ignored, ...rest } = props;
    const highlighted = state.highlighted || pinned.active;
    return (
      <div
        {...rest}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") pinned.pin();
          rest.onPointerEnter?.(event);
        }}
        data-highlighted={highlighted ? "" : undefined}
        className={cx(attachRowClasses, rest.className)}
      >
        {highlighted && <Highlight className="-z-10 bg-accent" />}
        {rest.children}
      </div>
    );
  };
}

// A search field over the list. Hidden, it stays mounted on a phone's menu
// page without a search: it holds the focus while the pages change under it.
function AttachSearch({ label, hidden }: { label: string; hidden?: boolean }) {
  return (
    <>
      <div
        data-slot="composer-attach-search"
        className={cx(
          "flex h-9 shrink-0 items-center gap-2 ps-2.5 pe-2",
          hidden && "sr-only",
        )}
      >
        <Icon
          name="search"
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <BaseMenu.Input
          aria-label={label}
          placeholder={label}
          // 16px on touch screens, so focusing it never zooms the page.
          className="h-full w-full min-w-0 bg-transparent text-base/6 text-foreground outline-hidden placeholder:text-muted-foreground sm:text-sm/5 sm:pointer-coarse:text-base/6"
        />
      </div>
      {!hidden && <div aria-hidden="true" className={dividerClasses} />}
    </>
  );
}

// The popup of the attach menu and its submenus: Menu's surface and grid,
// with room above the list for a back row and a search field, which must
// sit outside it.
function AttachPopup({
  positioner,
  header,
  search,
  empty,
  listLabel,
  popupRef,
  className,
  children,
  onKeyDownCapture,
  ...props
}: Omit<
  ComponentPropsWithoutRef<typeof BaseMenu.Popup>,
  "className" | "children"
> & {
  positioner: ComponentPropsWithoutRef<typeof BaseMenu.Positioner>;
  header?: ReactNode;
  search?: { label: string; hidden?: boolean };
  empty?: ReactNode;
  listLabel?: string;
  popupRef?: Ref<HTMLDivElement>;
  className?: string;
  children: ReactNode;
  onKeyDownCapture?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const pinned = usePinnedHighlightGroup();
  const layout = useId();
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        {...positioner}
        className="z-(--ui-z-popover) outline-hidden"
      >
        <BaseMenu.Popup
          {...props}
          ref={popupRef}
          data-ui-popover=""
          onPointerEnter={() => pinned.setPointerInside(true)}
          onPointerMove={() => pinned.setPointerInside(true)}
          onPointerLeave={() => {
            pinned.setPointerInside(false);
            pinned.clear();
          }}
          // The keyboard owns the highlight again as soon as a key is
          // pressed.
          onKeyDownCapture={(event) => {
            pinned.clear();
            onKeyDownCapture?.(event);
          }}
          className={cx(
            popoverPanel,
            popupClasses,
            aiMenuSurface,
            "flex max-w-[calc(100vw-2rem)] min-w-60 flex-col",
            "max-h-[min(28rem,var(--available-height))]",
            className,
          )}
        >
          <PinnedHighlightGroupProvider group={pinned}>
            <LayoutGroup id={layout}>
              {header}
              {search && (
                <AttachSearch label={search.label} hidden={search.hidden} />
              )}
              <BaseMenu.List
                aria-label={listLabel}
                className={cx(
                  "-mx-0.75 min-h-0 overflow-y-auto overscroll-contain scroll-py-1 px-0.75",
                  "grid grid-cols-[auto_minmax(0,1fr)_auto] content-start items-center",
                )}
              >
                {search && !search.hidden && (
                  <BaseMenu.Empty className="col-span-full px-2.5 py-4 text-center text-caption text-muted-foreground">
                    {empty}
                  </BaseMenu.Empty>
                )}
                {children}
              </BaseMenu.List>
            </LayoutGroup>
          </PinnedHighlightGroupProvider>
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}


// On a phone the attach menu shows each submenu as a page inside its one
// popup. The menu tells its direct submenus which page is open; a submenu
// learns its own page id from the menu.
type AttachMenuContextValue = {
  pages: boolean;
  page: string | null;
  goTo: (page: string | null) => void;
};
const AttachMenuContext = createContext<AttachMenuContextValue | null>(null);
const AttachPageIdContext = createContext<string | null>(null);

// The children, with fragments opened up so a submenu inside one still
// becomes a page. Keys are prefixed with the fragment's, so they stay unique.
function flattenChildren(children: ReactNode, prefix = ""): ReactNode[] {
  const out: ReactNode[] = [];
  Children.toArray(children).forEach((child, index) => {
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.type === Fragment
    ) {
      out.push(
        ...flattenChildren(
          child.props.children,
          `${prefix}${child.key ?? index}/`,
        ),
      );
      return;
    }
    out.push(
      isValidElement(child) && prefix
        ? cloneElement(child, { key: `${prefix}${child.key ?? index}` })
        : child,
    );
  });
  return out;
}

/**
 * The `+` as a menu. Its children are Menu rows (`MenuItem`,
 * `MenuSeparator`, `MenuGroup`) and the composer's own:
 * `ComposerAttachUploadItem`, `ComposerAttachSubmenu` and
 * `ComposerAttachSwitchItem`. On a phone each submenu opens as a page inside
 * the one popup, with a back row.
 */
export function ComposerAttachMenu({
  children,
  label = "Add files and more",
  icon,
  side = "bottom",
  align = "start",
  open,
  defaultOpen,
  onOpenChange,
  className,
}: {
  children: ReactNode;
  /** The trigger's accessible name. */
  label?: string;
  /** The trigger's icon, `+` by default. */
  icon?: ReactNode;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const direction = useDirection();
  const composer = useComposer();
  const pages = useMenuPages();
  const [page, setPage] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const popupRef = useRef<HTMLDivElement>(null);
  const highlightedRef = useRef<HTMLElement | undefined>(undefined);

  const entries = flattenChildren(children).map((child, index) => {
    const submenu =
      isValidElement<ComposerAttachSubmenuProps>(child) &&
      child.type === ComposerAttachSubmenu;
    return {
      child,
      id: submenu ? `page-${index}` : undefined,
      props: submenu ? child.props : undefined,
    };
  });
  const active =
    pages && page ? entries.find((entry) => entry.id === page) : undefined;
  // On a phone, a page's search filters through the root menu, so the root
  // is filterable whenever one of its pages has a search.
  const filtered = pages && entries.some((entry) => entry.props?.searchLabel);
  const searchLabel = active?.props?.searchLabel;

  const goTo = (next: string | null) => {
    setQuery("");
    setPage(next);
  };

  // A page swap unmounts the row that held the focus. Hand it to the list,
  // so the arrow keys still work; a search field that kept it keeps it.
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!popup || popup.contains(document.activeElement)) return;
    popup.querySelector<HTMLElement>('[role="menu"]')?.focus();
  }, [page]);

  // ArrowRight opens a page from its row and ArrowLeft goes back, the keys
  // that open and close a submenu.
  const onPageKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!pages || query.trim()) return;
    const rtl = direction === "rtl";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const backward = rtl ? "ArrowRight" : "ArrowLeft";
    const target = highlightedRef.current?.dataset.page;
    if (!page && event.key === forward && target) {
      event.preventDefault();
      event.stopPropagation();
      goTo(target);
    } else if (page && event.key === backward) {
      event.preventDefault();
      event.stopPropagation();
      goTo(null);
    }
  };

  const content = active ? (
    <AttachPageIdContext.Provider value={active.id ?? null}>
      {active.child}
    </AttachPageIdContext.Provider>
  ) : (
    entries.map(({ child, id }, index) =>
      id ? (
        <AttachPageIdContext.Provider
          key={(child as ReactElement).key ?? index}
          value={id}
        >
          {child}
        </AttachPageIdContext.Provider>
      ) : (
        child
      ),
    )
  );

  const menu = (
    <BaseMenu.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
      onOpenChangeComplete={(next) => {
        if (next) return;
        setPage(null);
        setQuery("");
      }}
      onItemHighlighted={(item) => {
        highlightedRef.current = item;
      }}
    >
      <BaseMenu.Trigger
        aria-label={label}
        disabled={composer.disabled}
        data-slot="composer-attach"
        className={cx(toolbarButtonClasses, iconButtonClasses, className)}
      >
        {icon ?? <PlusIcon />}
      </BaseMenu.Trigger>
      <AttachPopup
        positioner={{ side, align, sideOffset: 8 }}
        popupRef={popupRef}
        data-slot="composer-attach-popup"
        listLabel={active?.props?.label ?? label}
        header={
          active?.props && (
            <AttachBackRow
              title={active.props.label}
              onBack={() => goTo(null)}
            />
          )
        }
        search={
          filtered
            ? { label: searchLabel ?? label, hidden: !searchLabel }
            : undefined
        }
        empty={active?.props?.emptyLabel ?? defaultEmptyLabel}
        onKeyDownCapture={onPageKeys}
      >
        <AttachMenuContext.Provider value={{ pages, page, goTo }}>
          {content}
        </AttachMenuContext.Provider>
      </AttachPopup>
    </BaseMenu.Root>
  );

  return filtered ? (
    <BaseMenu.FilterProvider
      value={query}
      onValueChange={setQuery}
      autoHighlight
    >
      {menu}
    </BaseMenu.FilterProvider>
  ) : (
    menu
  );
}

const defaultEmptyLabel = "No results.";

// The top of a phone's page: back to the menu. It sits above the list, so a
// search never filters it away.
function AttachBackRow({
  title,
  onBack,
}: {
  title: string;
  onBack: () => void;
}) {
  return (
    <>
      <button
        type="button"
        aria-label={`Back: ${title}`}
        data-slot="composer-attach-back"
        onClick={onBack}
        className={cx(
          "flex min-h-9 w-full shrink-0 cursor-default items-center gap-1.5 rounded-item ps-1.5 pe-2 py-1.5 pointer-coarse:min-h-11",
          "text-start text-sm/5 font-medium text-foreground outline-hidden select-none",
          "hover:bg-accent focus-visible:bg-accent",
        )}
      >
        <Icon
          name="chevron-left"
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100"
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </button>
      <div aria-hidden="true" className={dividerClasses} />
    </>
  );
}

/**
 * The menu row that opens the file picker, with its Mod+U hint. The shortcut
 * works whenever the composer has focus.
 */
export function ComposerAttachUploadItem({
  children = "Upload or add files",
  icon,
  shortcut = true,
}: {
  children?: ReactNode;
  /** The row's icon, a paperclip by default. */
  icon?: ReactNode;
  /** Shows the Mod+U hint. */
  shortcut?: boolean;
}) {
  const composer = useComposer();
  const apple = useApplePlatform();
  const render = useAttachRowRender();
  return (
    <BaseMenu.Item
      disabled={composer.disabled}
      // At once, inside the click: a file picker needs the user's gesture.
      onClick={() => composer.openFilePicker()}
      aria-keyshortcuts={
        shortcut ? (apple ? "Meta+U" : "Control+U") : undefined
      }
      data-slot="composer-attach-upload"
      render={render}
    >
      <span data-slot="icon" className={iconSlotClasses}>
        {icon ?? <Icon name="attach" />}
      </span>
      <MenuItemLabel>{children}</MenuItemLabel>
      {shortcut && <MenuShortcut>{apple ? "⌘U" : "Ctrl+U"}</MenuShortcut>}
    </BaseMenu.Item>
  );
}

export interface ComposerAttachSubmenuProps {
  /** The row's text, and the submenu's name. */
  label: string;
  icon?: ReactNode;
  /** Puts a search field at the top: its placeholder and accessible name. */
  searchLabel?: string;
  /** Shown when the search matches nothing. */
  emptyLabel?: ReactNode;
  disabled?: boolean;
  /** The submenu's rows. */
  children: ReactNode;
}

/**
 * A row of the attach menu that opens more rows: a submenu beside it on a
 * desktop, a page with a back row on a phone. `searchLabel` adds a search
 * field that filters the rows by their text.
 */
export function ComposerAttachSubmenu({
  label,
  icon,
  searchLabel,
  emptyLabel = defaultEmptyLabel,
  disabled,
  children,
}: ComposerAttachSubmenuProps) {
  const menu = useContext(AttachMenuContext);
  const pageId = useContext(AttachPageIdContext);
  const render = useAttachRowRender();
  const iconSlot = icon && (
    <span data-slot="icon" className={iconSlotClasses}>
      {icon}
    </span>
  );

  if (menu?.pages && pageId) {
    // The open page: its rows fill the menu's popup.
    if (menu.page === pageId) {
      return (
        <AttachPageIdContext.Provider value={null}>
          {children}
        </AttachPageIdContext.Provider>
      );
    }
    return (
      <BaseMenu.Item
        label={label}
        disabled={disabled}
        closeOnClick={false}
        onClick={() => menu.goTo(pageId)}
        aria-haspopup="menu"
        data-page={pageId}
        data-slot="composer-attach-submenu"
        render={render}
      >
        {iconSlot}
        <MenuItemLabel>{label}</MenuItemLabel>
        <span aria-hidden="true" className={trailingClasses}>
          <Icon name="chevron-right" className="size-4 rtl:-scale-x-100" />
        </span>
      </BaseMenu.Item>
    );
  }

  const submenu = (
    <MenuSubmenu>
      <MenuSubmenuTrigger
        label={label}
        disabled={disabled}
        data-slot="composer-attach-submenu"
      >
        {iconSlot}
        <MenuItemLabel>{label}</MenuItemLabel>
      </MenuSubmenuTrigger>
      <AttachPopup
        positioner={submenuPlacement}
        listLabel={label}
        search={searchLabel ? { label: searchLabel } : undefined}
        empty={emptyLabel}
        data-slot="composer-attach-submenu-popup"
      >
        <AttachPageIdContext.Provider value={null}>
          {children}
        </AttachPageIdContext.Provider>
      </AttachPopup>
    </MenuSubmenu>
  );
  return searchLabel ? (
    <BaseMenu.FilterProvider autoHighlight>{submenu}</BaseMenu.FilterProvider>
  ) : (
    submenu
  );
}

/**
 * A menu row with a switch: a connector or a tool to turn on for the chat.
 * It stays open when toggled and reads as a checked menu item.
 */
export function ComposerAttachSwitchItem({
  checked,
  defaultChecked,
  onCheckedChange,
  icon,
  disabled,
  children,
}: {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  icon?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  const render = useAttachRowRender();
  return (
    <BaseMenu.CheckboxItem
      checked={checked}
      defaultChecked={defaultChecked}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      disabled={disabled}
      closeOnClick={false}
      data-slot="composer-attach-switch"
      render={render}
    >
      {icon && (
        <span data-slot="icon" className={iconSlotClasses}>
          {icon}
        </span>
      )}
      <MenuItemLabel>{children}</MenuItemLabel>
      {/* Switch's track and thumb, drawn for the row: the row is the
          control, so the switch is only its picture. A switch is a true
          pill in every style, as Switch is. */}
      <span
        aria-hidden="true"
        className={cx(
          "col-start-3 row-start-1 ms-8 justify-self-end",
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-round border p-0.5",
          "border-foreground/15 bg-foreground/10 dark:bg-foreground/5",
          "transition-[background-color,border-color] duration-(--ui-duration-press) ease-out",
          "group-data-checked/menu-item:border-primary group-data-checked/menu-item:bg-primary",
          "forced-colors:group-data-checked/menu-item:border-[Highlight] forced-colors:group-data-checked/menu-item:bg-[Highlight]",
        )}
      >
        <span
          className={cx(
            "block size-4 rounded-round bg-primary-foreground shadow-control dark:shadow-none",
            "transition-[translate] duration-(--ui-duration-press) ease-out",
            "group-data-checked/menu-item:translate-x-4 rtl:group-data-checked/menu-item:-translate-x-4",
          )}
        />
      </span>
    </BaseMenu.CheckboxItem>
  );
}

// The kinds of file a tile tells apart, each with its icon and its colour
// token (text-file-*), so a spreadsheet reads green and a document blue.
type FileKind =
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "spreadsheet"
  | "presentation"
  | "code"
  | "pdf"
  | "document"
  | "text"
  | "file";

const fileKinds: Record<FileKind, { icon: IconName; color: string }> = {
  image: { icon: "file-image", color: "text-file-image" },
  video: { icon: "file-video", color: "text-file-video" },
  audio: { icon: "file-audio", color: "text-file-audio" },
  archive: { icon: "file-archive", color: "text-file-archive" },
  spreadsheet: { icon: "file-spreadsheet", color: "text-file-spreadsheet" },
  presentation: { icon: "file-presentation", color: "text-file-presentation" },
  code: { icon: "file-code", color: "text-file-code" },
  pdf: { icon: "file-pdf", color: "text-file-pdf" },
  document: { icon: "file-document", color: "text-file-document" },
  text: { icon: "file-text", color: "text-muted-foreground" },
  file: { icon: "file-attachment", color: "text-muted-foreground" },
};

// Every kind's extensions. The extension wins over the MIME type: a
// TypeScript file reports itself as `video/mp2t`.
const extensionKinds: Record<string, FileKind> = {};
for (const [kind, extensions] of [
  ["image", "png jpg jpeg gif webp avif svg heic heif bmp tif tiff ico"],
  ["video", "mp4 m4v mov webm mkv avi wmv"],
  ["audio", "mp3 wav m4a aac flac ogg oga opus aiff"],
  ["archive", "zip tar gz tgz bz2 xz zst 7z rar"],
  ["spreadsheet", "csv tsv xls xlsx xlsm ods numbers"],
  ["presentation", "ppt pptx pps ppsx key odp"],
  [
    "code",
    "js jsx mjs cjs ts tsx mts cts py rb go rs java kt swift c h cc cpp hpp cs php sh bash zsh ps1 json jsonc yaml yml toml ini xml html htm css scss sass less sql graphql vue svelte astro lua r dart scala",
  ],
  ["pdf", "pdf"],
  ["document", "doc docx odt rtf pages epub"],
  ["text", "txt md mdx markdown tex log"],
] as const) {
  for (const extension of extensions.split(" ")) {
    extensionKinds[extension] = kind;
  }
}

// The kind of a file without a known extension, by its MIME type.
function mimeKind(type: string): FileKind {
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (/zip|compressed|x-tar|gzip|bzip|x-xz|vnd\.rar/.test(type)) {
    return "archive";
  }
  if (/csv|spreadsheet|ms-excel/.test(type)) return "spreadsheet";
  if (/presentation|powerpoint/.test(type)) return "presentation";
  if (
    /json|javascript|typescript|ecmascript|x-python|x-sh|text\/html|text\/css|xml|yaml|x-sql/.test(
      type,
    )
  ) {
    return "code";
  }
  if (/pdf/.test(type)) return "pdf";
  if (/msword|wordprocessing|opendocument\.text|rtf/.test(type)) {
    return "document";
  }
  if (type.startsWith("text/")) return "text";
  return "file";
}

function fileKind(file: File): FileKind {
  const dot = file.name.lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  return extensionKinds[extension] ?? mimeKind(file.type.toLowerCase());
}

// Tiles are 56px squares.
const tileSize = 56;

// The upload ring's path: the tile's rounded border, 1px in so the 2px stroke
// covers the border, clockwise from the top centre. With pathLength 1, a
// length along it is that much progress.
function ringPath(radius: number) {
  const inset = 1;
  const far = tileSize - inset;
  const r = Math.min(Math.max(radius - inset, 0), tileSize / 2 - inset);
  const arc = `A ${r} ${r} 0 0 1`;
  return [
    `M ${tileSize / 2} ${inset}`,
    `H ${far - r}`,
    `${arc} ${far} ${inset + r}`,
    `V ${far - r}`,
    `${arc} ${far - r} ${far}`,
    `H ${inset + r}`,
    `${arc} ${inset} ${far - r}`,
    `V ${inset + r}`,
    `${arc} ${inset + r} ${inset}`,
    "Z",
  ].join(" ");
}

const ringFill = "stroke-primary dark:stroke-primary-content";

// The percent and the remove button share the top corner. While a file
// uploads or waits, the percent shows and hovering or focusing the tile
// swaps it for the button; once it's done, the button stays.
const cornerSwap =
  "transition-[opacity,filter] duration-(--ui-duration-press) ease-out";
const hiddenOnTileFocus =
  "group-hover/tile:opacity-0 group-hover/tile:blur-xs group-focus-within/tile:opacity-0 group-focus-within/tile:blur-xs";
const shownOnTileFocus =
  "opacity-0 blur-xs group-hover/tile:opacity-100 group-hover/tile:blur-none group-focus-within/tile:opacity-100 group-focus-within/tile:blur-none";

/**
 * One attachment: a 56px tile with the image's thumbnail, or its file type's
 * icon over its name. While it uploads its progress runs clockwise round the
 * edge with the percent in the corner; a queued file is dimmed with an empty
 * track, and a failed one has a danger border and Retry. The full name and
 * the size are in its tooltip.
 */
function AttachmentTile({
  attachment,
  onRemove,
  onRetry,
}: {
  attachment: Attachment;
  onRemove: () => void;
  onRetry: () => void;
}) {
  const { file, status, preview } = attachment;
  const name = file.name;
  const busy = status === "queued" || status === "uploading";
  // A finished upload's ring stays to fill and fade out.
  const ring = busy || (status === "ready" && attachment.part !== undefined);
  const fraction =
    status === "ready"
      ? 1
      : attachment.progress === undefined
        ? undefined
        : Math.min(Math.max(attachment.progress, 0), 1);
  const percent =
    status === "uploading" && fraction !== undefined
      ? Math.round(fraction * 100)
      : undefined;
  const kind = fileKind(file);
  const { icon, color } = fileKinds[kind];
  const press = useMotionPreset(springs.press);
  const reduce = useReducedMotion() ?? false;
  const blurred = reduce
    ? { opacity: 0 }
    : { opacity: 0, filter: "blur(4px)" };
  const sharp = reduce ? { opacity: 1 } : { opacity: 1, filter: "blur(0px)" };

  // The ring follows the tile's corner, whatever the theme's control radius.
  const tileRef = useRef<HTMLDivElement>(null);
  const [radius, setRadius] = useState(8);
  useLayoutEffect(() => {
    if (!ring || !tileRef.current) return;
    const measured = parseFloat(
      getComputedStyle(tileRef.current).borderTopLeftRadius,
    );
    if (Number.isFinite(measured) && measured !== radius) setRadius(measured);
  });
  const path = ringPath(radius);

  const failed = status === "error";
  // A failed file's alert, which turns into the retry arrow while its retry
  // button is hovered or focused.
  const failedIcon = (
    <span className="grid shrink-0 text-danger-600 dark:text-danger-400">
      <Icon
        name="alert"
        className="col-start-1 row-start-1 size-4.5 transition-opacity duration-(--ui-duration-press) ease-out group-hover/retry:opacity-0 group-focus-visible/retry:opacity-0"
      />
      <Icon
        name="refresh"
        className="col-start-1 row-start-1 size-4.5 text-foreground opacity-0 transition-opacity duration-(--ui-duration-press) ease-out group-hover/retry:opacity-100 group-focus-visible/retry:opacity-100"
      />
    </span>
  );
  // The thumbnail, or the kind's coloured icon at the top start and the name
  // along the bottom, leaving the top end corner to the percent and the
  // remove button.
  const face = preview ? (
    <>
      <img src={preview} alt="" className="size-full object-cover" />
      {failed && (
        <span className="absolute inset-0 grid place-items-center bg-background/75">
          {failedIcon}
        </span>
      )}
    </>
  ) : (
    <>
      {failed ? (
        failedIcon
      ) : (
        <Icon
          name={icon}
          variant="solid"
          className={cx("size-5.5 shrink-0", color)}
        />
      )}
      <span
        data-slot="composer-attachment-name"
        className="w-full truncate text-start text-(length:--ui-text-2xs)/3"
      >
        {name}
      </span>
    </>
  );
  const faceClasses = cx(
    "absolute inset-0 flex flex-col overflow-hidden rounded-[inherit] text-muted-foreground",
    "transition-opacity duration-(--ui-duration-press) ease-out",
    preview
      ? "items-center justify-center"
      : "items-start justify-between px-1.5 pt-1.5 pb-1",
    status === "queued" && "opacity-50",
  );

  const size = formatFileSize(file.size);
  const detail =
    status === "error"
      ? "Upload failed"
      : status === "queued"
        ? `${size} · Queued`
        : status === "uploading"
          ? `${size} · Uploading${percent === undefined ? "…" : ` ${percent}%`}`
          : size;

  return (
    <Tooltip
      content={
        <span className="flex max-w-64 flex-col">
          <span className="font-medium break-words">{name}</span>
          <span className="tabular-nums opacity-70">{detail}</span>
        </span>
      }
    >
      <div
        ref={tileRef}
        role="group"
        aria-label={name}
        data-slot="composer-attachment"
        data-status={status}
        data-file-type={kind}
        className={cx(
          "group/tile relative size-14 shrink-0 rounded-control border bg-accent",
          "transition-[border-color] duration-(--ui-duration-press) ease-out",
          failed
            ? "border-danger-600/60 dark:border-danger-400/60"
            : "border-border",
        )}
      >
        {failed ? (
          <button
            type="button"
            aria-label={`Retry ${name}`}
            onClick={onRetry}
            className={cx(
              faceClasses,
              "group/retry cursor-default focus-visible:focus-ring",
            )}
          >
            {face}
          </button>
        ) : (
          <span aria-hidden="true" className={faceClasses}>
            {face}
          </span>
        )}

        {ring && (
          <motion.svg
            aria-hidden="true"
            data-slot="composer-attachment-ring"
            viewBox={`0 0 ${tileSize} ${tileSize}`}
            fill="none"
            strokeWidth={2}
            strokeLinecap="round"
            initial={false}
            animate={{ opacity: busy ? 1 : 0 }}
            transition={busy ? press : { ...press, delay: 0.2 }}
            // Over the border, so the stroke covers it. Mirrored right to
            // left, where progress runs the other way.
            className="pointer-events-none absolute -inset-px size-14 rtl:-scale-x-100"
          >
            <path d={path} className="stroke-foreground/10" />
            {status !== "queued" &&
              (fraction === undefined ? (
                // No progress reported: a segment travels round the edge.
                // The global reduced-motion reset holds it still.
                <path
                  d={path}
                  pathLength={1}
                  strokeDasharray="0.2 0.8"
                  className={cx("animate-upload-ring", ringFill)}
                />
              ) : (
                <motion.path
                  d={path}
                  initial={false}
                  animate={{
                    pathLength: fraction,
                    opacity: fraction > 0 ? 1 : 0,
                  }}
                  transition={press}
                  className={ringFill}
                />
              ))}
          </motion.svg>
        )}

        {status === "uploading" && (
          <span
            role="progressbar"
            aria-label={`Uploading ${name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="sr-only"
          />
        )}
        {status === "queued" && <span className="sr-only">Queued</span>}

        {failed && <span className="sr-only">Upload failed</span>}

        <span className="absolute end-0.75 top-0.75 grid justify-items-end">
          <AnimatePresence initial={false}>
            {percent !== undefined && (
              <motion.span
                key="percent"
                aria-hidden="true"
                data-slot="composer-attachment-percent"
                initial={blurred}
                animate={sharp}
                exit={blurred}
                transition={press}
                className="col-start-1 row-start-1"
              >
                <span
                  className={cx(
                    "block rounded-round bg-background/85 px-1 text-(length:--ui-text-2xs)/3.5 font-medium text-foreground tabular-nums",
                    cornerSwap,
                    hiddenOnTileFocus,
                  )}
                >
                  {percent}%
                </span>
              </motion.span>
            )}
          </AnimatePresence>
          <button
            type="button"
            aria-label={busy ? `Cancel upload of ${name}` : `Remove ${name}`}
            data-slot="composer-attachment-remove"
            onClick={onRemove}
            className={cx(
              "col-start-1 row-start-1 flex size-4.5 cursor-default items-center justify-center rounded-round",
              "border border-border bg-background text-muted-foreground shadow-control",
              "hover:text-foreground focus-visible:focus-ring",
              "transition-[opacity,filter,color] duration-(--ui-duration-press) ease-out",
              busy && shownOnTileFocus,
            )}
          >
            <Icon name="close" aria-hidden="true" className="size-2.5" />
          </button>
        </span>
      </div>
    </Tooltip>
  );
}

// A tab's group: one row, with room inside it for its items' focus rings.
// It scrolls sideways only as a last resort, when even shortened items don't
// fit.
const tabGroupClasses = [
  "flex min-w-0 items-center gap-1 self-stretch px-1",
  "overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
].join(" ");

// The start group's items share its width: each starts from nothing and
// grows to at most its full width, so a short name stays whole while a long
// one gives way, down to its floor: its icons and the first few characters
// of its text. The `!` beats an item's own `shrink-0` or `min-w-0` (a chip,
// an Inline).
const tabStartClasses =
  "flex-1 [&>*]:min-w-min! [&>*]:max-w-max! [&>*]:shrink! [&>*]:grow! [&>*]:basis-0!";

// The end group (a meter, a place) stays whole.
const tabEndClasses = "max-w-full shrink-0 [&>*]:shrink-0!";

// A name in a tab, a chip's text or a `Text`, ends in an ellipsis as its item
// shrinks. Breaking anywhere and clamping to one line, rather than
// `truncate`'s no-wrap, makes its narrowest width a few characters instead
// of the whole name, so the item can shrink at all. `break-all` rather than
// `overflow-wrap: anywhere`: a line that ends at a hyphen would otherwise
// push the ellipsis past the edge.
const tabTextClasses = [
  "[&_[data-slot=composer-button-text]]:min-w-[3ch] [&_[data-slot=composer-button-text]]:line-clamp-1 [&_[data-slot=composer-button-text]]:whitespace-normal [&_[data-slot=composer-button-text]]:break-all",
  "[&_[data-slot=text]]:min-w-[3ch] [&_[data-slot=text]]:line-clamp-1 [&_[data-slot=text]]:whitespace-normal [&_[data-slot=text]]:break-all [&_[data-slot=text]]:text-caption",
].join(" ");

// The header or footer: a muted tab narrower than the box, rounded on its
// outer corners only. It tucks 1px under the box, whose border is its inner
// edge, so the box reads as sitting over it. Buttons in it are 24px and
// icons 16px.
function ComposerTab({
  side,
  start,
  end,
}: {
  side: "header" | "footer";
  start: ReactNode;
  end: ReactNode;
}) {
  const hasStart = start !== undefined && start !== null && start !== false;
  const hasEnd = end !== undefined && end !== null && end !== false;
  if (!hasStart && !hasEnd) return null;
  return (
    <div
      data-slot={`composer-${side}`}
      className={cx(
        "mx-7 flex h-8.5 min-w-0 items-center gap-1 border border-border bg-muted px-1",
        "text-caption whitespace-nowrap text-muted-foreground",
        "[&_svg]:shrink-0 [&_[data-slot=icon]]:size-4",
        "@max-[30rem]/composer:mx-4 @max-[22rem]/composer:mx-2",
        // In the narrowest composers a chip drops its trailing chevron, so
        // its name keeps a few characters.
        "@max-[22rem]/composer:[&_[data-slot=composer-button][data-text]>svg:last-child:not(:first-child)]:hidden",
        // Plain items (an icon and a name) start where a chip's icon does.
        "[&>div>:not([data-slot=composer-button])]:px-1.5",
        tabTextClasses,
        "[&_[data-slot=composer-button]]:h-6 [&_[data-slot=composer-button]]:px-1.5 [&_[data-slot=composer-button]_svg]:size-4",
        "[&_[data-slot=composer-button]:not([data-text])]:w-6 [&_[data-slot=composer-button]:not([data-text])]:px-0",
        side === "header"
          ? "-mb-px rounded-t-container border-b-0"
          : "-mt-px rounded-b-container border-t-0",
      )}
    >
      <div
        data-slot={`composer-${side}-start`}
        className={cx(tabGroupClasses, tabStartClasses)}
      >
        {start}
      </div>
      {hasEnd && (
        <div
          data-slot={`composer-${side}-end`}
          className={cx(tabGroupClasses, tabEndClasses)}
        >
          {end}
        </div>
      )}
    </div>
  );
}

/**
 * The prompt box: one surface with an auto-growing textarea over a toolbar of
 * 32px controls. It takes attachments, a `/` command menu, and a round Send
 * that becomes Stop while the chat is busy.
 *
 * Enter sends and Shift+Enter adds a line; both leave a composing IME alone.
 * Paste, drop, Mod+U or the `+` button add files as removable tiles. Without
 * `onUpload`, files are read into data URLs only when the message is sent;
 * with it, each tile uploads at once, a few at a time, and shows its
 * progress. `header` and `footer` add muted tabs above and below the box for
 * settings that don't fit in the toolbar, such as a coding agent's branch.
 */
export function Composer({
  value,
  defaultValue = "",
  onValueChange,
  onSubmit,
  onStop,
  status = "ready",
  placeholder = "Send a message…",
  commands = [],
  attach,
  toolbarStart,
  toolbarEnd,
  model,
  header,
  headerEnd,
  footer,
  footerEnd,
  onUpload,
  maxConcurrentUploads = 3,
  accept,
  maxFiles,
  maxFileSize,
  disabled = false,
  label = "Message",
  textareaRef: externalTextareaRef,
  className,
}: {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onSubmit: (message: ComposerMessage) => void;
  onStop?: () => void;
  /** The chat status: `submitted` and `streaming` show the Stop button. */
  status?: ChatStatus;
  placeholder?: string;
  commands?: ComposerCommand[];
  /**
   * The attach control at the start of the toolbar. Omitted, a `+` opens the
   * file picker; `false` leaves it out; anything else replaces it, such as a
   * `ComposerAttachMenu`.
   */
  attach?: ReactNode;
  /** Controls after the attach button, such as `ComposerToggle` chips. */
  toolbarStart?: ReactNode;
  /** Controls between the model slot and Send, such as a mic. */
  toolbarEnd?: ReactNode;
  /** The model picker, at the start of the toolbar's end group. */
  model?: ReactNode;
  /**
   * The start of a tab above the box, for settings that don't fit in the
   * toolbar: a branch, a project.
   */
  header?: ReactNode;
  /** The end of the tab above the box, such as a `ContextMeter`. */
  headerEnd?: ReactNode;
  /** The start of a tab below the box: a project or branch menu. */
  footer?: ReactNode;
  /** The end of the tab below the box, such as where the agent works. */
  footerEnd?: ReactNode;
  /** Uploads each file as it is added; the tile shows its progress. */
  onUpload?: ComposerUpload;
  /** How many files upload at once; the rest wait in order. */
  maxConcurrentUploads?: number;
  /** A MIME list or file extensions for the picker and drops. */
  accept?: string;
  maxFiles?: number;
  /** The largest file accepted, in bytes. */
  maxFileSize?: number;
  disabled?: boolean;
  label?: string;
  /** The textarea, to focus it after filling the text from outside. */
  textareaRef?: Ref<HTMLTextAreaElement>;
  className?: string;
}) {
  const [innerText, setInnerText] = useState(defaultValue);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const setTextarea = (node: HTMLTextAreaElement | null) => {
    textareaRef.current = node;
    if (typeof externalTextareaRef === "function") externalTextareaRef(node);
    else if (externalTextareaRef) {
      (externalTextareaRef as { current: HTMLTextAreaElement | null }).current =
        node;
    }
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const listId = useId();
  const press = useMotionPreset(springs.press);
  const reduce = useReducedMotion() ?? false;
  const text = value ?? innerText;
  const busy = status === "submitted" || status === "streaming";

  // The attachments as of the last change. Every change goes through
  // `commit`, which reads and writes this ref, so two changes before a render
  // (or a late upload's answer) still see each other.
  const attachmentsRef = useRef(attachments);

  // Revoke every thumbnail and abort every upload when the composer goes
  // away.
  useEffect(() => {
    return () => {
      for (const attachment of attachmentsRef.current) {
        if (attachment.preview) URL.revokeObjectURL(attachment.preview);
        attachment.controller?.abort();
      }
    };
  }, []);

  const updateText = (next: string) => {
    if (value === undefined) setInnerText(next);
    onValueChange?.(next);
    setDismissed(false);
  };

  // An upload's answers arrive after later renders, so they read the
  // current upload function and limit from here.
  const uploads = useRef({ onUpload, limit: maxConcurrentUploads });
  uploads.current = {
    onUpload,
    limit: Math.max(1, Math.floor(maxConcurrentUploads) || 1),
  };

  // Starts one upload. Progress and the result land on the tile by id and
  // controller, so a removed or retried tile ignores a late answer.
  const startUpload = (
    attachment: Attachment,
    upload: ComposerUpload,
  ): Attachment => {
    const controller = new AbortController();
    const { id, file } = attachment;
    const current = (item: Attachment) =>
      item.id === id && item.controller === controller;
    // Progress reported before the start has been committed.
    let early: number | undefined;
    let started = false;
    const settle = (patch: Partial<Attachment>) => {
      if (controller.signal.aborted) return;
      commit((list) =>
        list.map((item) => (current(item) ? { ...item, ...patch } : item)),
      );
    };
    let answer: Promise<FileUIPart>;
    try {
      answer = upload(file, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!started) early = progress;
          else settle({ progress });
        },
      });
    } catch (reason) {
      answer = Promise.reject(reason);
    }
    started = true;
    Promise.resolve(answer).then(
      (part) => settle({ status: "ready", part, progress: 1 }),
      () => settle({ status: "error", progress: undefined }),
    );
    return {
      ...attachment,
      status: "uploading",
      progress: early,
      part: undefined,
      controller,
    };
  };

  // Starts queued uploads, oldest first, while fewer than the limit are
  // uploading. Returns the same list when nothing starts.
  const schedule = (list: Attachment[]): Attachment[] => {
    const { onUpload: upload, limit } = uploads.current;
    if (!upload) return list;
    const free =
      limit - list.filter((item) => item.status === "uploading").length;
    if (free <= 0) return list;
    const next = list
      .filter((item) => item.status === "queued")
      .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
      .slice(0, free);
    if (next.length === 0) return list;
    const starting = new Set(next.map((item) => item.id));
    return list.map((item) =>
      starting.has(item.id) ? startUpload(item, upload) : item,
    );
  };

  const commit = (change: (list: Attachment[]) => Attachment[]) => {
    const next = schedule(change(attachmentsRef.current));
    attachmentsRef.current = next;
    setAttachments(next);
  };

  // A higher limit, or an upload function arriving, starts waiting files.
  const limit = uploads.current.limit;
  useEffect(() => {
    const next = schedule(attachmentsRef.current);
    if (next === attachmentsRef.current) return;
    attachmentsRef.current = next;
    setAttachments(next);
    // `schedule` reads the latest values through `uploads`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, onUpload]);

  // Retry joins the back of the queue.
  const retryAttachment = (attachment: Attachment) => {
    commit((list) =>
      list.map((item) =>
        item.id === attachment.id
          ? {
              ...item,
              status: "queued",
              progress: undefined,
              part: undefined,
              controller: undefined,
              queuedAt: nextQueueTicket(),
            }
          : item,
      ),
    );
  };

  const addFiles = (incoming: FileList | File[] | null) => {
    if (!incoming || disabled) return;
    const list = Array.from(incoming);
    if (list.length === 0) return;

    const count = attachmentsRef.current.length;
    const added: Attachment[] = [];
    const problems: string[] = [];
    for (const file of list) {
      const problem = fileValidationError(file, { accept, maxFileSize });
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (maxFiles !== undefined && count + added.length >= maxFiles) {
        problems.push(maxFilesError(maxFiles));
        break;
      }
      added.push({
        id: nextAttachmentId(),
        file,
        // With an upload, every file waits its turn; `commit` starts as many
        // as the limit allows.
        ...(onUpload
          ? { status: "queued", queuedAt: nextQueueTicket() }
          : { status: "ready" }),
        preview:
          file.type.startsWith("image/") &&
          typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(file)
            : undefined,
      });
    }

    if (added.length > 0) commit((current) => [...current, ...added]);
    setError(problems[0] ?? null);
  };

  const openFilePicker = () => {
    if (disabled || preparing) return;
    fileInput.current?.click();
  };

  // Stable functions for the parts inside, calling this render's versions.
  const latest = useRef({ addFiles, openFilePicker });
  latest.current = { addFiles, openFilePicker };
  const api = useMemo<ComposerApi>(
    () => ({
      addFiles: (files) => latest.current.addFiles(files),
      openFilePicker: () => latest.current.openFilePicker(),
      disabled: disabled || preparing,
      accept,
      maxFiles,
      maxFileSize,
      maxConcurrentUploads: limit,
    }),
    [disabled, preparing, accept, maxFiles, maxFileSize, limit],
  );

  // Removing a file aborts its upload, and the next queued one starts.
  const removeAttachment = ({ id }: Attachment) => {
    const attachment = attachmentsRef.current.find((item) => item.id === id);
    if (!attachment) return;
    if (attachment.preview) URL.revokeObjectURL(attachment.preview);
    attachment.controller?.abort();
    commit((current) => current.filter((item) => item.id !== id));
    setError(null);
    textareaRef.current?.focus();
  };

  // Queued files count as uploading: Send waits for them too.
  const uploading = attachments.some(
    (item) => item.status === "uploading" || item.status === "queued",
  );
  const failed = attachments.some((item) => item.status === "error");
  const empty = text.trim().length === 0 && attachments.length === 0;
  // Why Send can't send right now, shown as its tooltip. Send stays
  // focusable with `aria-disabled`, so the reason can be found by keyboard.
  const blockedReason = busy
    ? undefined
    : empty
      ? "Type a message"
      : uploading
        ? "Waiting for uploads"
        : failed
          ? "Retry or remove the failed file"
          : preparing
            ? "Preparing files"
            : undefined;

  const submit = async () => {
    const trimmed = text.trim();
    if (busy || disabled || blockedReason) return;

    if (attachments.length === 0) {
      updateText("");
      onSubmit({ text: trimmed, files: [] });
      return;
    }

    setPreparing(true);
    try {
      const files = await Promise.all(
        attachments.map(
          (attachment) => attachment.part ?? readFilePart(attachment.file),
        ),
      );
      for (const attachment of attachments) {
        if (attachment.preview) URL.revokeObjectURL(attachment.preview);
      }
      commit(() => []);
      updateText("");
      setError(null);
      onSubmit({ text: trimmed, files });
    } catch {
      setError("An attachment could not be read. Try adding it again.");
    } finally {
      setPreparing(false);
    }
  };

  const commandQuery =
    text.startsWith("/") && !text.includes(" ") ? text.slice(1) : null;
  const query = (commandQuery ?? "").trim().toLowerCase();
  const filteredCommands =
    commandQuery === null
      ? []
      : commands.filter((command) => {
          if (!query) return true;
          return `${command.name} ${command.label ?? ""}`
            .toLowerCase()
            .includes(query);
        });
  const commandsOpen =
    commandQuery !== null && !dismissed && commands.length > 0;
  const activeCommand =
    filteredCommands[
      Math.min(activeIndex, Math.max(filteredCommands.length - 1, 0))
    ];

  useEffect(() => {
    setActiveIndex(0);
  }, [commandQuery]);

  const chooseCommand = (command: ComposerCommand) => {
    updateText(`/${command.name} `);
    setDismissed(true);
    textareaRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Never take Enter from an IME that is composing a character.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }

    if (commandsOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (filteredCommands.length === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex(
          (index) =>
            (index + step + filteredCommands.length) % filteredCommands.length,
        );
        return;
      }
      // Escape closes the command list first; the next one stops the reply.
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(true);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (activeCommand) chooseCommand(activeCommand);
        else setDismissed(true);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  // Escape stops the reply from anywhere on the surface: the textarea, a
  // toggle or Send. Popups rendered from the toolbar (the model menu) are
  // portalled outside the surface, so their own Escape only closes them.
  // Mod+U opens the file picker, unless the composer has no attach control.
  const handleSurfaceKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!surfaceRef.current?.contains(event.target as Node)) return;
    if (attach !== false && isAttachShortcut(event)) {
      event.preventDefault();
      openFilePicker();
      return;
    }
    if (event.key !== "Escape" || !busy) return;
    event.preventDefault();
    onStop?.();
  };

  // A click on the surface's padding or the toolbar's gap focuses the text,
  // so the whole box reads as one field.
  const handleSurfaceClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // Portalled popups (the model menu) bubble here through React; skip them.
    if (!surfaceRef.current?.contains(target)) return;
    if (target.closest("button, a, input, textarea, [role]")) return;
    textareaRef.current?.focus();
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  };

  // Drag events from a portalled popup (a dialog's dropzone) bubble here
  // through React; they belong to that popup.
  const fromSurface = (event: DragEvent<HTMLDivElement>) =>
    surfaceRef.current?.contains(event.target as Node) ?? false;

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!fromSurface(event)) return;
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer?.files ?? null);
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    addFiles(event.target.files);
    event.target.value = "";
  };

  const tileEnter = reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96 };

  return (
    <ComposerContext.Provider value={api}>
      <div
        ref={rootRef}
        data-slot="composer"
        className={cx(container, "relative w-full", className)}
      >
        <ComposerTab side="header" start={header} end={headerEnd} />
        <div
          ref={surfaceRef}
          data-slot="composer-surface"
          data-dragging={dragging || undefined}
          onKeyDown={handleSurfaceKeyDown}
          onClick={handleSurfaceClick}
          onDragOver={(event) => {
            if (disabled || !fromSurface(event)) return;
            // Only files: dragged text or links go to the textarea as usual.
            const types = event.dataTransfer?.types;
            if (types && !Array.from(types).includes("Files")) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (!fromSurface(event)) return;
            if (event.currentTarget.contains(event.relatedTarget as Node))
              return;
            setDragging(false);
          }}
          onDrop={handleDrop}
          className={cx(
            "relative rounded-container border border-border bg-background p-2.5",
            "transition-[border-color,background-color] duration-(--ui-duration-press) ease-out",
            "focus-within:border-foreground/25",
            dragging && "border-dashed border-foreground/40 bg-accent/40",
            disabled && "opacity-60",
          )}
        >
          <div
            data-slot="composer-attachments"
            className="relative mb-2 flex flex-wrap gap-2 empty:hidden"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {attachments.map((attachment) => (
                <motion.div
                  key={attachment.id}
                  initial={tileEnter}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={tileEnter}
                  transition={press}
                  className="flex"
                >
                  <AttachmentTile
                    attachment={attachment}
                    onRemove={() => removeAttachment(attachment)}
                    onRetry={() => retryAttachment(attachment)}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>

          <Textarea
            ref={setTextarea}
            rows={1}
            autoResize
            maxRows={8}
            value={text}
            disabled={disabled}
            aria-label={label}
            placeholder={placeholder}
            onChange={(event) => updateText(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            aria-autocomplete={commands.length > 0 ? "list" : undefined}
            aria-expanded={commandsOpen || undefined}
            aria-controls={commandsOpen ? listId : undefined}
            aria-activedescendant={
              commandsOpen && activeCommand
                ? `${listId}-${activeCommand.id}`
                : undefined
            }
            className={cx(
              "block min-h-0! w-full border-0! bg-transparent! p-0 shadow-none!",
              "sm:min-h-0! focus-within:ring-0!",
              "[&_textarea]:min-h-0! [&_textarea]:bg-transparent! [&_textarea]:px-1.5! [&_textarea]:py-1!",
              "[&_textarea]:text-base/6 sm:[&_textarea]:text-[15px]/6 [&_textarea]:placeholder:text-muted-foreground",
              "[&_textarea]:focus:outline-hidden",
            )}
          />

          {error && (
            <p
              role="alert"
              data-slot="composer-error"
              className="mt-1 px-1.5 text-caption text-danger-600 dark:text-danger-400"
            >
              {error}
            </p>
          )}

          <div
            data-slot="composer-toolbar"
            className="mt-1.5 flex items-center gap-1.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <input
                ref={fileInput}
                type="file"
                multiple
                accept={accept}
                disabled={disabled || preparing}
                onChange={handleFileInput}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
              />
              {attach === undefined ? <ComposerAttachButton /> : attach}
              {toolbarStart}
            </div>

            <div className="flex min-w-0 items-center gap-1">
              {model && (
                <div
                  data-slot="composer-model"
                  className="flex min-w-0 items-center"
                >
                  {model}
                </div>
              )}
              {toolbarEnd}
              <Tooltip
                content={blockedReason}
                disabled={!blockedReason || disabled}
              >
                <button
                  type="button"
                  data-slot="composer-send"
                  data-busy={busy || undefined}
                  aria-label={busy ? "Stop reply" : "Send message"}
                  aria-disabled={(!busy && Boolean(blockedReason)) || undefined}
                  disabled={disabled}
                  onClick={() => {
                    if (busy) onStop?.();
                    else void submit();
                  }}
                  className={cx(
                    // Send and Stop are round by design, whatever the control
                    // radius, except in a square theme, where they're square.
                    "relative ms-0.5 flex size-8 shrink-0 cursor-default items-center justify-center rounded-round",
                    "transition-[background-color,color,opacity] duration-(--ui-duration-press) ease-out",
                    "focus-visible:focus-ring disabled:opacity-50",
                    busy || !blockedReason
                      ? "bg-primary text-primary-foreground"
                      : "bg-accent text-muted-foreground",
                  )}
                >
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={busy ? "stop" : "send"}
                      initial={{ scale: 0.6, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.6, opacity: 0 }}
                      transition={press}
                      className="flex items-center justify-center"
                    >
                      {busy ? (
                        // Solid whatever the theme: a stop button reads as a
                        // filled square.
                        <Icon name="stop" variant="solid" size={16} />
                      ) : (
                        <Icon name="send" size={16} />
                      )}
                    </motion.span>
                  </AnimatePresence>
                </button>
              </Tooltip>
            </div>
          </div>

          <div
            aria-hidden="true"
            data-slot="composer-drop"
            className={cx(
              "pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] bg-background/80",
              "text-sm/6 font-medium text-foreground",
              "transition-opacity duration-150 ease-out",
              dragging ? "opacity-100" : "opacity-0",
            )}
          >
            Drop files to attach
          </div>
        </div>
        <ComposerTab side="footer" start={footer} end={footerEnd} />

        <BasePopover.Root
          open={commandsOpen}
          onOpenChange={(open) => {
            if (!open) setDismissed(true);
          }}
          modal={false}
        >
          <BasePopover.Portal>
            <BasePopover.Positioner
              anchor={rootRef}
              side="top"
              align="start"
              sideOffset={8}
              className="z-(--ui-z-popover) outline-hidden"
            >
              <BasePopover.Popup
                initialFocus={false}
                finalFocus={false}
                role="presentation"
                data-slot="composer-commands"
                className={cx(
                  popoverPanel,
                  popupClasses,
                  "max-h-64 w-(--anchor-width) max-w-[calc(100vw-2rem)] overflow-y-auto p-0.75",
                )}
              >
                <div id={listId} role="listbox" aria-label="Commands">
                  {filteredCommands.length === 0 ? (
                    <p className="px-2.5 py-3 text-caption text-muted-foreground">
                      No commands found.
                    </p>
                  ) : (
                    filteredCommands.map((command, index) => {
                      const selected = command === activeCommand;
                      return (
                        <button
                          key={command.id}
                          id={`${listId}-${command.id}`}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={() => chooseCommand(command)}
                          className={cx(
                            "flex w-full cursor-default items-center gap-2.5 rounded-item px-2 py-1.5 text-start",
                            "text-sm/6 text-foreground outline-hidden select-none",
                            selected && "bg-accent",
                          )}
                        >
                          {command.icon && (
                            <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                              {command.icon}
                            </span>
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              {command.label ?? command.name}
                            </span>
                            {command.description && (
                              <span className="block truncate text-caption text-muted-foreground">
                                {command.description}
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 text-caption text-muted-foreground">
                            /{command.name}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </BasePopover.Popup>
            </BasePopover.Positioner>
          </BasePopover.Portal>
        </BasePopover.Root>
      </div>
    </ComposerContext.Provider>
  );
}
