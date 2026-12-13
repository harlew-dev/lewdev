// Source: ui.harlew.com
// Component: table
// Version: 0.12.0

import {
  createContext,
  forwardRef,
  useContext,
  useRef,
  type ComponentPropsWithoutRef,
} from "react";
import { cx } from "@/lib/lewui/cx";
import type { SortDirection } from "@/lib/lewui/pagination";
import { Icon } from "@/components/ui/icon";
import { Link } from "@/components/ui/link";
import {
  textAligns,
  textTones,
  type TextAlign,
  type TextTone,
} from "@/components/ui/lewui/text-styles";

export type TableVariant = "lines" | "grid";
export type TableDensity = "comfortable" | "compact";

type TableContextValue = {
  variant: TableVariant;
  density: TableDensity;
  inset: boolean;
  striped: boolean;
};
const TableContext = createContext<TableContextValue>({
  variant: "lines",
  density: "comfortable",
  inset: true,
  striped: false,
});
const useTable = () => useContext(TableContext);

// The row's overlay link or button, read by its cells. The cell counter hands
// the first cell the single tab stop; every other cell's overlay is
// pointer-only.
type TableRowContextValue = {
  href?: string;
  target?: string;
  onSelect?: () => void;
  title?: string;
  reloadDocument?: boolean;
  selected?: boolean;
  nextCell: () => number;
} | null;
const TableRowContext = createContext<TableRowContextValue>(null);

export type TableProps = ComponentPropsWithoutRef<"div"> & {
  variant?: TableVariant;
  density?: TableDensity;
  // Align the first and last columns with the container's own padding from sm
  // up. `false` runs the table edge to edge.
  inset?: boolean;
  striped?: boolean;
};

// A native table inside its own horizontal scroller. From sm up the scroller
// is pulled out by the container's --gutter (32px in a Dialog, 8px by default)
// so the rows can reach the edges, while `inset` keeps the first and last
// columns on the text line. On phones it stays inside the page padding.
export const Table = forwardRef<HTMLDivElement, TableProps>(function Table(
  {
    variant = "lines",
    density = "comfortable",
    inset = true,
    striped = false,
    className,
    children,
    ...props
  },
  ref,
) {
  const context: TableContextValue = { variant, density, inset, striped };
  return (
    <TableContext.Provider value={context}>
      <div
        ref={ref}
        data-slot="table"
        data-variant={variant}
        data-density={density}
        data-inset={inset ? "" : undefined}
        data-striped={striped ? "" : undefined}
        {...props}
        // `relative` makes this scroller the containing block for absolute
        // children (a sort link's touch hit area), so they scroll with the
        // table instead of widening the page on phones.
        className={cx(
          "relative min-w-0 overflow-x-auto overscroll-x-contain sm:-mx-[var(--gutter,0.5rem)]",
          className,
        )}
      >
        <div
          className={cx(
            "inline-block min-w-full align-middle",
            inset && "sm:px-[var(--gutter,0.5rem)]",
          )}
        >
          <table
            className={cx(
              "w-full min-w-full border-separate border-spacing-0 text-start text-sm/6 text-foreground",
              variant === "grid" &&
                "[&_td:not(:first-child)]:border-s [&_th:not(:first-child)]:border-s [&_th:not(:first-child)]:border-s-foreground/5",
            )}
          >
            {children}
          </table>
        </div>
      </div>
    </TableContext.Provider>
  );
});

export function TableHead({
  className,
  ...props
}: ComponentPropsWithoutRef<"thead">) {
  return (
    <thead
      data-slot="table-head"
      {...props}
      className={cx("text-muted-foreground", className)}
    />
  );
}

export function TableBody({
  className,
  ...props
}: ComponentPropsWithoutRef<"tbody">) {
  return (
    <tbody data-slot="table-body" {...props} className={className} />
  );
}

type TableRowBaseProps = Omit<ComponentPropsWithoutRef<"tr">, "onSelect"> & {
  // The row link's or button's accessible name, such as the record's name.
  title?: string;
  // Paints the row as chosen. With `onSelect` the row button reports it as
  // pressed, with `href` the row link as current; otherwise the row's own
  // control (a Checkbox) carries the state.
  selected?: boolean;
};
type TableRowLinkProps = {
  // Links the whole row: every body cell gets a transparent overlay link.
  href?: string;
  target?: string;
  reloadDocument?: boolean;
  onSelect?: never;
};
type TableRowButtonProps = {
  // Makes the whole row one button: every body cell gets a transparent
  // overlay button that runs this.
  onSelect: () => void;
  href?: never;
  target?: never;
  reloadDocument?: never;
};
export type TableRowProps = TableRowBaseProps &
  (TableRowLinkProps | TableRowButtonProps);

export function TableRow({
  href,
  target,
  onSelect,
  title,
  reloadDocument,
  selected,
  className,
  children,
  ...props
}: TableRowProps) {
  const table = useTable();
  // Reset per row render; cells keep the index they were first given.
  const index = useRef(0);
  index.current = 0;
  const interactive = href !== undefined || onSelect !== undefined;
  const row = interactive
    ? {
        href,
        target,
        onSelect,
        title,
        reloadDocument,
        selected,
        nextCell: () => {
          const value = index.current;
          index.current += 1;
          return value;
        },
      }
    : null;
  return (
    <TableRowContext.Provider value={row}>
      <tr
        data-slot="table-row"
        data-linked={href !== undefined ? "" : undefined}
        data-action={onSelect ? "" : undefined}
        data-selected={selected ? "" : undefined}
        {...props}
        className={cx(
          interactive &&
            "transition-[background-color] duration-(--ui-duration-press) ease-out",
          interactive &&
            (table.striped
              ? "[@media(hover:hover)]:hover:bg-foreground/5 even:[@media(hover:hover)]:hover:bg-foreground/5"
              : "[@media(hover:hover)]:hover:bg-foreground/2.5"),
          interactive && "dark:has-[:focus-visible]:bg-foreground/2.5",
          interactive &&
            "has-[[data-row-overlay]:focus-visible]:outline-2 has-[[data-row-overlay]:focus-visible]:outline-ring has-[[data-row-overlay]:focus-visible]:-outline-offset-2",
          table.striped && "even:bg-foreground/2.5",
          // After the stripe and hover, so a chosen row stays marked.
          selected && "bg-foreground/5 even:bg-foreground/5",
          // The tint is dropped in forced colours; an outline marks it there.
          selected &&
            "forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]",
          selected &&
            interactive &&
            "[@media(hover:hover)]:hover:bg-foreground/7.5 even:[@media(hover:hover)]:hover:bg-foreground/7.5 dark:has-[:focus-visible]:bg-foreground/7.5",
          className,
        )}
      >
        {children}
      </tr>
    </TableRowContext.Provider>
  );
}

export type TableAlign = TextAlign;
export type TableBreakpoint = "sm" | "md" | "lg";

// Hidden below the breakpoint. A header and its column's cells each carry
// the prop: nothing ties a cell to its header.
const hiddenBelow: Record<TableBreakpoint, string> = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
};

type TableCellLayoutProps = {
  // Tabular numerals, aligned to the end.
  numeric?: boolean;
  // Equal-width digits without moving the text, as Text's `tabular`.
  tabular?: boolean;
  // The text's inline alignment. Defaults to `end` for `numeric`, otherwise
  // `start`.
  align?: TableAlign;
  // Hides the column below this breakpoint. Give it to the header and to
  // every cell of its column.
  hideBelow?: TableBreakpoint;
};

function cellLayout({
  numeric,
  tabular,
  align,
  hideBelow,
}: TableCellLayoutProps) {
  return [
    textAligns[align ?? (numeric ? "end" : "start")],
    (numeric || tabular) && "tabular-nums",
    hideBelow && hiddenBelow[hideBelow],
  ];
}

function edgeClasses(table: TableContextValue) {
  return [
    "first:ps-[var(--gutter,0.5rem)] last:pe-[var(--gutter,0.5rem)]",
    table.inset && "sm:first:ps-1 sm:last:pe-1",
  ];
}

export type TableHeaderProps = Omit<ComponentPropsWithoutRef<"th">, "align"> &
  TableCellLayoutProps & {
    // Makes the header a sort link to this URL. The table never sorts itself.
    sortHref?: string;
    sort?: SortDirection;
    reloadDocument?: boolean;
  };

export function TableHeader({
  sortHref,
  sort,
  reloadDocument,
  numeric = false,
  tabular = false,
  align,
  hideBelow,
  className,
  children,
  scope,
  ...props
}: TableHeaderProps) {
  const table = useTable();
  const content =
    sortHref !== undefined ? (
      <Link
        href={sortHref}
        reloadDocument={reloadDocument}
        data-sort={sort ?? "none"}
        className={cx(
          "group/sort inline-flex cursor-default items-center gap-1 rounded-[calc(var(--ui-radius-selector)-1px)]",
          "focus-visible:focus-ring",
          sort ? "text-foreground" : "data-hover:text-foreground",
        )}
      >
        {children}
        <Icon
          name={
            sort === "ascending"
              ? "chevron-up"
              : sort === "descending"
                ? "chevron-down"
                : "chevron-up-down"
          }
          aria-hidden="true"
          data-slot="icon"
          data-sort-icon={sort ?? "none"}
          className={cx(
            "size-4 shrink-0",
            sort
              ? "text-shade-500 dark:text-shade-400"
              : "text-shade-400 group-data-hover/sort:text-shade-500 dark:text-shade-500",
          )}
        />
      </Link>
    ) : (
      children
    );
  return (
    <th
      data-slot="table-header"
      scope={scope ?? "col"}
      aria-sort={sort}
      {...props}
      className={cx(
        "border-b border-border px-4 py-2 align-middle font-medium whitespace-nowrap",
        ...edgeClasses(table),
        ...cellLayout({ numeric, tabular, align, hideBelow }),
        className,
      )}
    >
      {content}
    </th>
  );
}

export type TableCellProps = Omit<ComponentPropsWithoutRef<"td">, "align"> &
  TableCellLayoutProps & {
    // The text colour, with Text's tone names. Unset, the cell keeps the
    // table's foreground.
    tone?: TextTone;
  };

export function TableCell({
  numeric = false,
  tabular = false,
  align,
  hideBelow,
  tone,
  className,
  children,
  ...props
}: TableCellProps) {
  const table = useTable();
  const row = useContext(TableRowContext);
  const cell = useRef<number | null>(null);
  if (row && cell.current === null) cell.current = row.nextCell();
  const first = cell.current === 0;
  return (
    <td
      data-slot="table-cell"
      {...props}
      className={cx(
        "px-4 align-middle whitespace-nowrap",
        table.density === "compact"
          ? "py-2.5 [@media(pointer:coarse)]:py-4"
          : "py-4",
        !table.striped && "border-b border-foreground/5",
        ...edgeClasses(table),
        ...cellLayout({ numeric, tabular, align, hideBelow }),
        tone && textTones[tone],
        row && "relative",
        className,
      )}
    >
      {row &&
        (row.href !== undefined ? (
          <Link
            href={row.href}
            target={row.target}
            reloadDocument={row.reloadDocument}
            aria-label={row.title}
            aria-current={row.selected ? "true" : undefined}
            tabIndex={first ? 0 : -1}
            data-slot="table-row-link"
            data-row-overlay=""
            className="absolute inset-0 z-0 focus-visible:outline-hidden"
          />
        ) : (
          <button
            type="button"
            onClick={row.onSelect}
            aria-label={row.title}
            aria-pressed={row.selected === undefined ? undefined : row.selected}
            tabIndex={first ? 0 : -1}
            data-slot="table-row-button"
            data-row-overlay=""
            className="absolute inset-0 z-0 cursor-default focus-visible:outline-hidden"
          />
        ))}
      {row ? (
        <div className="pointer-events-none relative z-10 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_input]:pointer-events-auto [&_select]:pointer-events-auto [&_summary]:pointer-events-auto [&_[role=button]]:pointer-events-auto">
          {children}
        </div>
      ) : (
        children
      )}
    </td>
  );
}
