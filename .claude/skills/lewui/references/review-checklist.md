# Review checklist

Go through this before calling UI work done. Check the running app where you can, not only the code.

## Accessibility

- Every form control is in a `Field` with a `Label`, or has an `aria-label` when it stands alone. No placeholder stands in for a label.
- Every icon-only button, menu trigger and segment has an `aria-label`. Other icons are decorative.
- Errors sit inside the control's `Field` (`ErrorMessage`) or the form's `ErrorNotice`, so they are read with the control. A `Checkbox` or `Switch` takes `error` itself.
- Headings follow the outline: one level 1 per page, with `level` set by position and `size` set by look.
- Meaning never rests on colour alone. A status `Badge`, `LevelBadge`, `Meter` or `Status` also says the state in words.
- A `Tooltip` holds only a hint, on a focusable trigger. Essential information, errors and secrets are never only in a tooltip.
- Every action has a visible, keyboard-reachable way in. A `ContextMenu` or `Popover` is never the only path to an action.
- Custom focusable elements draw focus with `focus-ring`. Links are links and actions are buttons (`TextLink` and `TextButton` in text).
- A `Table` row with `href` or `onSelect` has a `title` that names the record. A `selected` row without either is paired with its `Checkbox`.
- A `Spinner` that is the only sign of loading has a `label`; a loading region uses `SkeletonText` or `ListSkeleton` with a `label`.

## Both themes

- Toggle `.dark` on `<html>` and look at every screen you touched in light and dark.
- App markup uses only token utilities: no raw palette colours, and no hard-coded white, black or light-only colours. Nothing needs a `dark:` variant to stay readable.
- `CodeBlock` stays dark and `QrCode` stays black on white in both themes, on purpose.
- If the app switches styles or applies a theme, check it under at least one other style (`data-ui-style="sharp"` or `"soft"`): no corner, shadow or font should be fixed by hand.

## Phone and desktop

- Check a phone width (about 375px) and a desktop width.
- The layout's navigation opens from the menu button on phones, and the layout gets `pathname` so it closes on navigation.
- Rows that sit side by side on desktop stack on phones: `Grid columns={{ base: 1, sm: 3 }}`, `Stack direction={{ base: "column", sm: "row" }}`, and `Inline`, which wraps.
- Wide tables hide secondary columns with the same `hideBelow` on the header and every cell.
- A split view (`ResizablePanels`) becomes a `Drawer` on phones; a split below about 40rem leaves too little room.
- Long values truncate or wrap instead of pushing the page sideways.

## Reduced motion

- Turn on reduced motion in the OS or browser and use the screens again. lewui's components settle on their own: movement and height animations stop and opacity still fades.
- App CSS transitions use the theme's durations (such as `duration-(--ui-duration-menu)`) and `ease-out`, so a theme with `motion: "none"` turns them off.
- JavaScript motion uses `useMotionPreset` or `useMotionTransition` from `@/lib/lewui/transitions`; nothing animates with a raw Motion transition.
- Nothing carries meaning only through motion: a finished state is in words or a mark, not only in an animation.

## Right to left

- Set `dir="rtl"` on `<html>` and look at the screens. `LinkProvider` passes it to the components, so popups, submenus and arrow keys follow with no extra setup. A part of the page in the other direction has its own `dir` and a `DirectionProvider` with the same value.
- App markup uses logical properties (`ms-*`, `pe-*`, `start-*`, `text-start`) and `align="start"` or `"end"`, never left and right.
- Directional arrows that mean back or forward are mirrored, as the templates do with `rtl:-scale-x-100`. Icons that aren't directional are left alone.

## lewui conventions

- Imports come from the copied files (`@/components/ui/…`, `@/lib/lewui/…`), never from `@harlew-dev/lewui`, which this app doesn't install.
- Layout uses `Stack`, `Inline`, `Grid`, `Container` and `Panel` with `gap` steps, and text uses `Heading` and `Text`.
- `className` only places or sizes a component. No component is restyled with it.
- One `primary` button per group, labelled with a verb. Destructive actions use `danger` and a `ConfirmationDialog`.
- Finished actions show a toast; failures stay inline. `Toaster` is mounted once.
- Tabs, filters, sort, search and the page number are in the URL.
- Agent interfaces are core components fed by the agent helpers: `Status` from `getAgentStatus`, `ProgressSteps` from `getAgentProgress`, and a `Timeline` of `TimelineRow`s from `getAgentTimeline`, each row's `Status` spread from `row.status`.
- Every component name, prop and value is on its docs page or in its copied file. None is invented.

## How to check

1. Run the project's typecheck, lint and tests. lewui's ESLint preset comes with the installed package only, so go through this list by hand.
2. Run the app and open every screen you changed.
3. Check light and dark, phone and desktop, reduced motion, and `dir="rtl"`.
4. Use the screen with the keyboard alone: Tab through it, open and close its menus and dialogs, and submit its forms.
