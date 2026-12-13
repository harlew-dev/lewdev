// Source: ui.harlew.com
// Component: navbar-fit
// Version: 0.12.0

// How a Navbar decides what fits. measureNavbar takes the bar's natural
// widths from a hidden copy, once per stage of collapsing; chooseFit then
// picks the first stage that fits the room the bar has. The widths do not
// depend on what the bar is showing, so the choice is a pure function of the
// width, and resizing the bar cannot make it flip back and forth.

// A stage: the groups it hides, and the bar's natural widths with them
// hidden (and the menu button shown when any are). `start`, `center` and
// `end` are the slot groups of a slotted bar; `row` is a plain row's width.
// `toggle` is the room the menu button takes at the end (with its gap), 0
// when the stage hides nothing.
export type NavbarStage = {
  hidden: string[];
  start: number;
  center: number;
  end: number;
  row: number;
  toggle: number;
};

export type NavbarMeasure = {
  slotted: boolean;
  // The bar's column gap.
  gap: number;
  stages: NavbarStage[];
};

export type NavbarFit = {
  stage: number;
  hidden: string[];
  // A slotted bar's minimum start and end column widths, or null for equal
  // columns with the centre group in the middle.
  mins: [number, number] | null;
  // Nothing fits, even with every collapsible group hidden: the bar clips
  // its content (labels truncate) rather than let it overlap, and keeps the
  // menu button whole.
  overflow: boolean;
};

// How much spare room a less collapsed stage needs before the bar goes back
// to it, so a scrollbar or a sub-pixel change at the edge cannot toggle it.
export const expandMargin = 8;

// Widths are fractional; allow for rounding.
const epsilon = 0.5;

type Fits = "centred" | "shifted" | null;

function fitsAt(measure: NavbarMeasure, stage: NavbarStage, available: number): Fits {
  if (!measure.slotted) return stage.row <= available + epsilon ? "centred" : null;
  const gaps = measure.gap * 2;
  const room = available + epsilon;
  if (stage.center + 2 * Math.max(stage.start, stage.end) + gaps <= room) {
    return "centred";
  }
  if (stage.start + stage.center + stage.end + gaps <= room) return "shifted";
  return null;
}

function fitFor(measure: NavbarMeasure, index: number, available: number): NavbarFit {
  const stage = measure.stages[index]!;
  const fits = fitsAt(measure, stage, available);
  const base = { stage: index, hidden: stage.hidden, overflow: fits === null };
  if (!measure.slotted || fits === "centred") return { ...base, mins: null };
  if (fits === "shifted") return { ...base, mins: [stage.start, stage.end] };
  // Nothing fits: the outer columns share what the centre leaves in
  // proportion to their content, and clip it, but the end column always
  // keeps room for the menu button.
  const room = Math.max(0, available - stage.center - measure.gap * 2);
  const content = stage.start + stage.end;
  const scale = content > 0 ? Math.min(1, room / content) : 0;
  const end = Math.min(room, Math.max(stage.toggle, stage.end * scale));
  const start = Math.min(stage.start * scale, room - end);
  return { ...base, mins: [Math.max(0, start), end] };
}

function firstFitting(measure: NavbarMeasure, available: number): number {
  const index = measure.stages.findIndex(
    (stage) => fitsAt(measure, stage, available) !== null,
  );
  return index === -1 ? measure.stages.length - 1 : index;
}

// The least collapsed stage that fits. From a more collapsed `current` stage
// the bar only expands when the new stage fits with expandMargin to spare.
export function chooseFit(
  measure: NavbarMeasure,
  available: number,
  current?: number,
): NavbarFit {
  let index = firstFitting(measure, available);
  if (current !== undefined && current < measure.stages.length && index < current) {
    index = Math.min(current, firstFitting(measure, available - expandMargin));
  }
  return fitFor(measure, index, available);
}

export function sameFit(a: NavbarFit | null, b: NavbarFit): boolean {
  return (
    !!a &&
    a.stage === b.stage &&
    a.overflow === b.overflow &&
    a.hidden.length === b.hidden.length &&
    a.hidden.every((id, index) => id === b.hidden[index]) &&
    (a.mins === b.mins ||
      (!!a.mins &&
        !!b.mins &&
        Math.abs(a.mins[0] - b.mins[0]) < epsilon &&
        Math.abs(a.mins[1] - b.mins[1]) < epsilon))
  );
}

export type NavbarGroupInfo = { id: string; priority?: number };

// The groups each stage hides, in bar order: none; then the groups with a
// priority, lowest first (on a tie, the later one in the bar), one more at a
// time; then every collapsible group at once.
export function collapseStages(groups: NavbarGroupInfo[]): string[][] {
  const stages: string[][] = [[]];
  if (groups.length === 0) return stages;
  const order = new Map(groups.map((group, index) => [group.id, index]));
  const prioritised = groups
    .filter((group) => group.priority !== undefined)
    .sort(
      (a, b) =>
        (a.priority as number) - (b.priority as number) ||
        (order.get(b.id) as number) - (order.get(a.id) as number),
    );
  const hidden = new Set<string>();
  for (const group of prioritised) {
    hidden.add(group.id);
    stages.push(groups.filter((each) => hidden.has(each.id)).map((each) => each.id));
  }
  if (hidden.size < groups.length) stages.push(groups.map((group) => group.id));
  return stages;
}

export const panelSelector = '[data-slot="navbar-panel"]';
const groupSelector = "[data-navbar-collapsible]";
const measureAttribute = "data-navbar-measure";

// The bar's collapsible groups, in bar order (not their copies in the panel).
export function collapsibleGroups(nav: HTMLElement): NavbarGroupInfo[] {
  return Array.from(nav.querySelectorAll<HTMLElement>(groupSelector))
    .filter((element) => !element.closest(panelSelector))
    .map((element) => {
      const priority = Number.parseFloat(element.dataset.navbarPriority ?? "");
      return {
        id: element.dataset.navbarGroupId ?? "",
        priority: Number.isFinite(priority) ? priority : undefined,
      };
    });
}

// The width the bar's content has.
export function availableWidth(nav: HTMLElement): number {
  const style = getComputedStyle(nav);
  return (
    nav.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

function width(element: Element | null): number {
  return element ? element.getBoundingClientRect().width : 0;
}

// Copies the bar into an invisible, zero-size box inside it (so the copy
// keeps the theme and font it inherits), lays the copy out at its natural
// width, and reads the widths at every stage, then removes it again. Hidden
// groups are shown in the copy, so their widths are known while hidden.
export function measureNavbar(
  nav: HTMLElement,
  slotted: boolean,
  groups: NavbarGroupInfo[],
): NavbarMeasure {
  const style = getComputedStyle(nav);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const padding =
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0);

  const copy = nav.cloneNode(true) as HTMLElement;
  copy
    .querySelectorAll(`${panelSelector}, [${measureAttribute}]`)
    .forEach((node) => node.remove());
  // Never two elements with one id, and never a copied radio that unchecks
  // the real one.
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  copy
    .querySelectorAll("input[name]")
    .forEach((node) => node.removeAttribute("name"));
  Object.assign(copy.style, {
    display: "flex",
    flexWrap: "nowrap",
    width: "max-content",
    minWidth: "0",
    maxWidth: "none",
  });
  const slot = (name: string) =>
    copy.querySelector<HTMLElement>(`:scope > [data-slot="${name}"]`);
  const slotNames = ["navbar-start", "navbar-center", "navbar-end", "navbar-menu-slot"];
  for (const name of slotNames) {
    const element = slot(name);
    if (element) {
      Object.assign(element.style, { flex: "none", width: "max-content", maxWidth: "none", margin: "0" });
    }
  }

  const box = document.createElement("div");
  box.setAttribute(measureAttribute, "");
  box.setAttribute("aria-hidden", "true");
  box.inert = true;
  Object.assign(box.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "0",
    height: "0",
    overflow: "hidden",
    visibility: "hidden",
    pointerEvents: "none",
  });
  box.append(copy);
  nav.append(box);

  try {
    const copies = new Map(
      Array.from(copy.querySelectorAll<HTMLElement>(groupSelector)).map(
        (element) => [element.dataset.navbarGroupId ?? "", element],
      ),
    );
    const toggle = copy.querySelector<HTMLElement>("[data-navbar-toggle]");
    const endSlot = slot("navbar-end");
    // The menu button sits after the end group, a gap apart.
    const endGap = endSlot
      ? Number.parseFloat(getComputedStyle(endSlot).columnGap) || 0
      : 0;
    const stages = collapseStages(groups).map((hidden) => {
      for (const [id, element] of copies) {
        element.removeAttribute("hidden");
        if (hidden.includes(id)) {
          element.setAttribute("data-navbar-collapsed", "");
          element.style.display = "none";
        } else {
          element.removeAttribute("data-navbar-collapsed");
          element.style.display = "";
        }
      }
      let toggleRoom = 0;
      if (toggle) {
        toggle.removeAttribute("hidden");
        toggle.style.display = hidden.length > 0 ? "" : "none";
        if (hidden.length > 0) toggleRoom = width(toggle) + endGap;
      }
      return {
        hidden,
        start: width(slot("navbar-start")),
        center: width(slot("navbar-center")),
        end: slotted ? width(endSlot) + toggleRoom : 0,
        row: Math.max(0, width(copy) - padding),
        toggle: toggleRoom,
      };
    });
    return { slotted, gap, stages };
  } finally {
    box.remove();
  }
}
