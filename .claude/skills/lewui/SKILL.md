---
name: lewui
description: Build or change the frontend of a React app that uses lewui (@harlew-dev/lewui), covering pages, forms, tables, dialogs, navigation, layouts, theming, templates, charts, and AI chat or agent interfaces. Use whenever the project has a lewui.json file (lewui's source copied in with the lewui CLI) and the task touches UI, so the result follows lewui's components, guidelines and theme instead of raw HTML and Tailwind.
---

# Building frontends with lewui

lewui (`@harlew-dev/lewui`) is a React component library for application interfaces. It is built on Base UI and Tailwind CSS v4, and every colour, radius, font and icon comes from a theme token. It has no auth, API or routing code: the app supplies data, routes and requests, and lewui renders them.

## Docs, and this app's copy of lewui

This app copies lewui's source in with the lewui CLI instead of installing the package. It has a lewui.json file, and lewui's files are its own, in the folders lewui.json's `aliases` name. The docs are on the docs site, as Markdown. Read them before using a component; never guess a prop.

- https://ui.harlew.com/llms.txt: setup, then every docs page and template by group, each with a Keywords line of the other words it is searched by. Search it for what you need (modal finds Dialog).
- https://ui.harlew.com/docs/<slug>.md: one page per component, with its props, examples, Do and Don't guidelines, and the `lewui add` command that copies it.
- https://ui.harlew.com/templates/<slug>.md: a complete page's source, to start a screen from.
- The copied files themselves: each component's file in `@/components/ui` has its exports and props. `lewui list` shows every item, page and template, and `lewui add` also takes an exported name (`lewui add DateRangePicker`) and copies the file that exports it.
- https://ui.harlew.com/docs/icon.md: every icon name, with its keywords. The app's copied icon set holds only the icons its lewui files use; `lewui add icon <name…>` keeps more.
- lewui's copied `theme.css`, in the CSS folder lewui.json's `css.dir` names (`src/styles/lewui` by default): every theme token, with a comment that says what it is for. The Theming page (https://ui.harlew.com/docs/theming.md) has the theme fields that set them.
- https://ui.harlew.com/docs/linting.md: its "Renamed and removed APIs" list has every removed or renamed component, prop, value, export and icon name, with its replacement. Check it for a name you remember that the docs don't have.

Run the CLI as `npx -p @harlew-dev/lewui@<version> lewui <command>`, with the `version` from lewui.json: `add` refuses any other version. The site describes the latest release, and this app's files are from lewui.json's version. Where the site and a copied file disagree, the copied file is what this app runs. `lewui update`, run with a newer version, moves every copied file to it, this skill included, and keeps the files the app has edited. The optional `lewui-mcp` server comes with the installed package only, so this app doesn't have it.

## Workflow

1. Find the closest template in llms.txt's Templates section and copy it with `lewui add <template>` (see `references/pages-and-templates.md`).
2. Read the page of every component you use, including its Do and Don't list.
3. Build with the rules below.
4. Before you finish, go through `references/review-checklist.md`.
5. Run the project's typecheck and lint and fix what they report. lewui's ESLint preset comes with the installed package only, so the checklist is the check for lewui's own rules.

## Setup

The app needs Tailwind CSS v4. `lewui init` copied lewui's CSS (`theme.css`, `base.css` and `prose.css`) into lewui.json's `css.dir` and imported it in the app's main CSS file, right after Tailwind. The dark variant is the app's to add:

```css
@import "tailwindcss";
@import "./styles/lewui/theme.css";
@import "./styles/lewui/base.css";
@import "./styles/lewui/prose.css";

@custom-variant dark (&:where(.dark, .dark *));
```

The CSS and the components are copied in, so there is no `@source` line: Tailwind finds the classes in the app's own files. Dark mode is a `.dark` class on `<html>`, set by the app.

Wrap the app once, near the root. `LinkProvider` sends every lewui link through the router; `ThemeProvider` is optional; `Toaster` goes in the signed-in layout. The router's link takes `href` instead of its own prop (`to` in React Router), so wrap it:

```tsx
import { forwardRef, type ForwardRefExoticComponent, type ReactNode, type RefAttributes } from "react";
import { LinkProvider, type LinkProps } from "@/components/ui/link";
import { Toaster } from "@/components/ui/toast";
import { ThemeProvider } from "@/lib/lewui/theme";

// Stands in for the router's own link, such as React Router's Link.
declare const RouterLink: ForwardRefExoticComponent<
  Omit<LinkProps, "href"> & { to: string } & RefAttributes<HTMLAnchorElement>
>;

const AppLink = forwardRef<HTMLAnchorElement, LinkProps>(function AppLink({ href, ...props }, ref) {
  return <RouterLink ref={ref} to={href} {...props} />;
});

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider config={{ style: "modern" }}>
      <LinkProvider component={AppLink}>
        {children}
        <Toaster />
      </LinkProvider>
    </ThemeProvider>
  );
}
```

Getting started (https://ui.harlew.com/docs/getting-started.md) has the React Router, Inertia and Next.js versions. Its imports are the package's; here, import each name from its copied file.

This app imports lewui from its copied files (`@/components/ui/button`), never from `@harlew-dev/lewui`. Add what a screen needs with `lewui add` and a component, docs page or template slug (each page's Markdown has its own command); it copies the files, the files they import and the npm packages they need. The CLI page (https://ui.harlew.com/docs/cli.md) explains `init`, `add`, `update` and `diff`.

## Core rules

Setup and imports

1. Import each name from the copied file that exports it: components, AI parts, charts and workflow parts from `@/components/ui/<file>`, the theme engine from `@/lib/lewui/theme`, `enableHighlighting` from `@/lib/lewui/highlighting`, and helpers from `@/lib/lewui/<name>`. Find a name's file in the copied folders rather than guessing, or copy it with `lewui add <Name>`.
2. Keep the CSS order above: Tailwind, then lewui's copied `theme.css`, `base.css` and `prose.css`.
3. Wrap the app once in `LinkProvider`. Navigate with `Button href`, `TextLink` and `MenuItem href`, never a hand-written `<a>` for an internal route. Use `TextButton` for an action in running text.
4. Router state arrives as props: `pathname` on `SidebarLayout`, `StackedLayout` and `DocsLayout`, `current` on `PageTabs`, `active` on `RouteProgress`.
5. Mount `<Toaster />` once, in the signed-in layout.

Layout and type

6. Lay out with `Stack`, `Inline`, `Grid`, `Container` and `Panel`, and their `gap` and `padding` steps: `none`, `xs`, `sm`, `md`, `lg`, `xl`, `2xl`, or one per breakpoint (`{ base: "sm", md: "lg" }`). Don't reach for raw flex, gap, space and margin classes.
7. Set text with `Heading`, `Subheading`, `Text`, `Strong`, `Code` and `Numeral`, not styled `<h1>` and `<p>` tags. A heading's `level` sets the outline and its `size` the look. `Prose` is only for content not written as React, such as rendered Markdown.
8. A page is a layout shell, then a `Stack` (the templates use `gap="xl"` or `gap="2xl"`) whose first child is the title row: a `PageHeader`, or a `HeadingGroup` with the page's actions beside it in an `Inline justify="between"`. The actions sit on the right of the title row, with the primary action rightmost.
9. `className` is for placement or a one-off width, never for restyling a component. An app-wide change of look is the theme's job.
10. Colours, radii and shadows come only from theme tokens, such as `bg-background`, `text-muted-foreground`, `bg-primary`, `rounded-control` and `shadow-overlay`. Never use raw palette colours.
11. Write logical properties so the page works right to left: `ms-*`, `pe-*`, `start-*`, `align="end"`. Mirror a directional arrow in a right-to-left page, as the templates do with `rtl:-scale-x-100`.
12. Use `<Icon name="…" />` with a name from `iconNames`, which covers everyday app icons; search the Icon page's keywords (https://ui.harlew.com/docs/icon.md) for another word before deciding a shape is missing, keep a name the copied set lacks with `lewui add icon <name>`, and don't add an icon library. It draws in the theme's `iconVariant` (`outline` or `solid`) unless it has a `variant`. A shape outside the set is rare, and is then an app svg, marked `data-slot="icon"` inside a `Button`, menu item or nav item. An icon is decorative unless it is the only label, which then needs an `aria-label`. A control that opens or closes a sidebar shows `sidebar` at every width; `menu` is only for a `Navbar` that expands in place.

Forms and actions

13. Put every control in a `Field` with a `Label`, and its `Description` and `ErrorMessage` in the same `Field`. Use `aria-label` only on a control that stands alone, and never a placeholder as the label.
14. Run each submission through `useAction`: pass `loading` (and a `loadingLabel` such as "Saving…") to its `Button`, show the failure in `ErrorNotice` and the success with `toast.success`.
15. A value that can't change here is `Field locked`, not disabled. A sensitive value is `Input blurred`. A secret stays out of the page behind `Reveal` or `SecretReveal`.
16. Use one `primary` button per group. In a form or a dialog, the actions sit at the bottom right with the primary one last. Cancel and Back are `ghost`, and `danger` is only for destructive actions (Sign out isn't one).
17. Label a button with the verb of its result ("Save changes", "Delete project"), never "OK", "Submit" or a bare "Delete". A disabled Save gets a `disabledReason`.
18. Every "are you sure?" is a `ConfirmationDialog`, with `confirmText` for an irreversible deletion of something named. Never build one from `Dialog`.
19. Row actions go in a ⋯ `Menu` in a table's last column, and a record's actions in a ⋯ `Menu` beside its heading. Destructive items come last, after a `MenuSeparator`, with `variant="danger"`.

Feedback and data

20. A finished action is a toast. A form's failure stays inline, in `ErrorNotice` or `Notice` with `variant="error"`. A status that stays on the page is a `Notice`. Never use a toast for something the reader must read before acting.
21. While data loads, show a `Skeleton` or `ListSkeleton` shaped like the content. A failed load is a `Notice` with `onRetry`; nothing to show is an `EmptyState` with one action.
22. Copy through `CopyButton`, `CopyText` or `useCopy`, never a hand-written clipboard call and "Copied" message.
23. Keep tabs, filters, sort, search and the page number in the URL. For data that can grow, sort, filter and page on the server. Link a whole row with `TableRow href` and `title`, use `numeric` for figures, and put the same `hideBelow` on a column's header and every one of its cells.
24. Charts use the theme's chart colours: no per-page series colours, at most five series, and a `summary` that states the takeaway.

Modes, motion and process

25. Both themes come from the tokens, so never hard-code white, black or a light-only colour. `CodeBlock` stays dark and `QrCode` stays black on white in both themes, on purpose.
26. CSS transitions use the theme's durations and `ease-out`. JavaScript motion uses `springs`, `useMotionPreset` and `useMotionTransition` from `@/lib/lewui/transitions`, which respect reduced motion. Never let motion carry meaning on its own.
27. Read a component's page before you use it, never invent a prop or a value, and start a whole screen from the closest template.

## Which component when

- On/off saved with a form → `Checkbox`; takes effect at once → `Switch`.
- One of two to four, all visible → `RadioGroup`; five or more, or long options → `Select`; each option needs a description, price or icon → `RadioCards`; two to five view modes → `SegmentedControl`; several picks, searchable or grouped → `Combobox`; free-form short values → `TagInput`.
- An exact, bounded number → `NumberField`; an approximate one → `Slider`; phone numbers and postcodes → `Input`.
- One date → `DatePicker`; a month that stays visible → `Calendar`; a range of local days → `DateRangePicker`; a UTC report range → `TimeRange` with `RangeDialog`.
- Several lines of text → `Textarea`; rename one value in place → `InlineEdit`; a one-time code → `OtpInput`; filter a list as you type → `SearchField`.
- Confirm an action → `ConfirmationDialog`; one focused job or form → `Dialog`; secondary work that keeps the page in view → `Drawer`; a short message or a few controls → `Popover`; a list of actions → `Menu` (plus `ContextMenu` only as a second way in); a read-only preview → `HoverCard`; a one-phrase hint → `Tooltip`.
- A finished action → `toast`; a message that stays, or a form's failure → `Notice` or `ErrorNotice`; an empty list → `EmptyState`; loading with a known shape → `Skeleton` or `ListSkeleton`; an unknown wait → `Spinner`; ongoing AI work → `TextShimmer`; measurable progress or a labelled usage limit → `Progress`, and what a whole is made of (a context window, storage by kind) → `Progress` with `segments`, its parts listed beside it with `ProgressSwatch`; a job's steps running live (an agent's plan, a deploy, a migration) → `ProgressSteps`; one thing's live state (a deploy, a job, an upload, an AI agent through `getAgentStatus`), or a tree of them → `Status` and `StatusGroup`, while a fixed state is a `Badge`; work on a shared clock (a CI pipeline's jobs, a request trace, an AI agent and its sub-agents through `getAgentTimeline`) → `Timeline` with `TimelineRow`s; a bare bar of a value against a cap, in a chart or a table cell → `Meter`; a route change → `RouteProgress`.
- Parallel views of one record, kept in the URL → `PageTabs`; views inside a page → `Tabs`; an ordered flow → `Steps`; tasks done in any order → `ProgressChecklist`.
- App navigation → `SidebarLayout` with a `Sidebar`; a short top-bar navigation → `StackedLayout` with a `Navbar`; documentation → `DocsLayout` with `SideNav` and `TableOfContents`; sign-in and first-run setup → `CenteredLayout`; error pages → `NotFound`, `ServiceUnavailable` or `StatusPage`.
- Many records to compare → `Table` (server-paged → `PaginatedTable`; a feed that changes while you read → `CursorNav`); the facts of one record → `DescriptionList`; one self-contained thing → `Card`; a plain padded surface → `Panel`.
- Up to five or six filters edited in place → `FilterChipGroup`; more → `FiltersButton` with `FilterBadges`.
- Values over time → `BarChart`; a ranked list → `BarList`; a trend beside a number → `Sparkline` in a `Stat`; a headline number → `Stat`.
- A secret shown once → `SecretReveal`; a secret behind an ask → `Reveal`; a personal value → `Input blurred`.
- A titled collapsible section → `Disclosure`; long text clamped to a few lines → `ExpandableText`.
- Rendered Markdown or CMS content → `Prose`; a streamed AI answer → `StreamingMarkdown` (inside `Message`); code → `CodeBlock`; a value to copy → `CopyText`.
- A quotation → `Blockquote`; a warning → `Notice`.
- Settings → `SettingsSection`s in a `Stack gap="2xl"`, split by `Divider variant="soft"`; a danger zone → `SettingsSection variant="danger"` with `DangerAction` rows.

## A page, in short

```tsx
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { Icon } from "@/components/ui/icon";
import { PageHeader } from "@/components/ui/page-header";
import { Stack } from "@/components/ui/layout";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Project = { id: string; name: string; deploys: number; live: boolean };

export function ProjectsPage({ projects }: { projects: Project[] }) {
  const create = (
    <Button href="/projects/new">
      <Icon name="plus-circle" />
      New project
    </Button>
  );
  return (
    <Stack gap="2xl">
      <PageHeader title="Projects" description="Every project in this workspace." actions={create} />
      {projects.length === 0 ? (
        <EmptyState title="No projects yet" description="Create one to start deploying." action={create} />
      ) : (
        <Table>
          <TableHead>
            <TableRow>
              <TableHeader>Name</TableHeader>
              <TableHeader numeric>Deploys</TableHeader>
              <TableHeader hideBelow="sm">Status</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {projects.map((project) => (
              <TableRow key={project.id} href={`/projects/${project.id}`} title={`Open ${project.name}`}>
                <TableCell>{project.name}</TableCell>
                <TableCell numeric>{project.deploys}</TableCell>
                <TableCell hideBelow="sm">
                  <Badge tone={project.live ? "success" : "neutral"}>{project.live ? "Live" : "Paused"}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Stack>
  );
}
```

## References

Read these when the task needs them; each is short.

- `references/theming.md`: changing the look. Themes, tokens, fonts, icons, dark mode, and how far to customise a component.
- `references/pages-and-templates.md`: building a screen. Which template to start from, how to adapt it, the app shell, page anatomy, and loading, empty and error states.
- `references/ai-interfaces.md`: chat, answers, composers and agents with the Vercel AI SDK.
- `references/review-checklist.md`: the final pass. Accessibility, both themes, phone and desktop, reduced motion, right-to-left.
