# Building pages from templates

lewui's templates are complete, working pages. Each template's Markdown, at https://ui.harlew.com/templates/<slug>.md, has what it shows, a "Making it yours" section, and the whole source, and `lewui add <slug>` copies the template into the app. Start a screen from the closest one rather than from an empty file.

## Pick a template

| Template | Start from it for |
| - | - |
| `dashboard` | An app home: stats, a chart and a recent-records table, in the sidebar shell. |
| `list-page` | A paginated list with search, filters and row menus. |
| `detail-page` | One record: a title with a ⋯ menu, tabs and its details. |
| `settings-page` | A settings form with fieldsets, notifications and a danger zone. |
| `account-security` | Password, two-factor and session management. |
| `analytics` | A report: filter chips, stats against the previous period, a chart and breakdowns. |
| `admin-users` | A users table with filter chips, bulk actions, invites, row menus and a detail drawer. |
| `workflow-builder` | An automation editor: steps with settings forms, Start and Stop, a title menu and Save. |
| `ai-chat` | A full-height chat screen with a header, a thread and a docked composer. |
| `ai-answer` | One AI answer laid out as an article, with reasoning, sources and citations. |
| `ai-composer` | The empty state of an AI app: a heading, a composer and starter prompts. |
| `ai-side-panel` | An app page with an assistant docked beside it, or in a drawer on phones. |
| `agent-orchestrator` | A lead agent running parallel workers: status, plan, timeline and answer. |
| `schematic-review` | Reviewing a diagram an agent extracts from a PDF: streamed patches, change marks, picks and a re-prompt. |
| `billing` | The plan, a change-plan flow, usage, the payment card and invoices. |
| `checkout` | A plan checkout with billing details, payment, a discount code and a receipt. |
| `sign-in` | Sign-in with an email and a one-time-code step. |
| `onboarding` | A first-run flow: name the workspace, invite the team, choose a use case. |
| `help-centre` | A searchable help centre with topics, articles and feedback. |
| `landing-page` | A marketing page with a hero, features, a customer story and pricing. |
| `pricing-page` | Plan cards, a monthly and yearly switch, a comparison table and an FAQ. |

`lewui add list-page` copies one to `@/components/templates/list-page.tsx`, with its imports pointing at the copied components and every component it uses added. Its Markdown (https://ui.harlew.com/templates/list-page.md) has the "Making it yours" notes.

## Copying a template

1. Copy it with `lewui add <slug>`, then render it as the route's page component, or move its source into one.
2. Keep its layout and components. Replace the sample data at the top of the file, the links and the brand name with the app's own. The "Making it yours" section says what each piece stands for and what to send to the server.
3. App templates take optional `basePath`, `pathname` and `shell` props. Keep them, or drop them and point the links at the app's routes. Pass `shell={false}`, or remove the shell, when the app already renders the layout.
4. Replace anything the docs site supplies only for its demos, such as `useDemoChat` in the AI templates, with the app's own (`useChat` pointed at the app's route).
5. Draw each icon with `<Icon name="…" />` from `iconNames`, as the templates do, searching the Icon page's keywords (https://ui.harlew.com/docs/icon.md) for the shape and keeping a missing name with `lewui add icon <name>`; don't add an icon library.
6. Actions in a template change local state and show a toast. Send the real request where the template says, through `useAction` or the component's own promise prop, such as `ConfirmationDialog`'s `onConfirm`.

## The app shell

An app with a sidebar uses `SidebarLayout`. It owns the shell: it places the toggle, remembers a hidden desktop sidebar, and opens the same sidebar as a panel on phones.

- `sidebar`: a `Sidebar` with the workspace or logo in `SidebarHeader`, the page groups in `SidebarContent` (a `SidebarGroup` of `SidebarLink`s, with `current` on the page being shown), and the account menu in `SidebarFooter`.
- `navbar`: the bar shown on phones and while the desktop sidebar is hidden, a `Navbar` with the account menu after a `NavbarSpacer`.
- `pathname`: the router's current path, so the phone panel closes on navigation.

Use `StackedLayout` when the navigation fits in a top bar, `CenteredLayout` for sign-in and first-run pages, and `DocsLayout` for documentation. Each layout's page in the agent docs has an example.

## Page anatomy

```tsx
import { Button } from "@/components/ui/button";
import { Grid, Inline, Stack } from "@/components/ui/layout";
import { Heading, HeadingGroup } from "@/components/ui/heading";
import { Stat } from "@/components/ui/stat";
import { Text } from "@/components/ui/text";

export function Overview() {
  return (
    <Stack gap="2xl">
      <Inline justify="between" align="end" gap="md">
        <HeadingGroup>
          <Heading>Overview</Heading>
          <Text>How the store is doing this week.</Text>
        </HeadingGroup>
        <Button variant="outline">Export</Button>
      </Inline>
      <Grid columns={{ base: 1, sm: 3 }} gap="xl">
        <Stat title="Revenue" value="£31,900">
          on last week
        </Stat>
        <Stat title="Orders" value="284" />
        <Stat title="Refunds" value="£1,240" />
      </Grid>
      <Stack gap="md">
        <Heading level={2}>Recent orders</Heading>
        <Text>The table goes here.</Text>
      </Stack>
    </Stack>
  );
}
```

- One `Heading` per page at level 1. Each section is a `Stack` with a level 2 `Heading`, or a `Card` with a `CardTitle`.
- The page's own actions sit right of the title. A record's actions go in a ⋯ `Menu` there, with at most one primary action beside it.
- `PageHeader` does the same title row with `title`, `description`, `meta`, `actions` and `back`; use either.
- Tabs that are places go in `PageTabs`, under the title, with the current tab from the URL (`tabFrom`).

## Common pages

- **List:** a `SearchField` and filters above a `Table`, with a ⋯ `Menu` in the last column and `Pagination` under it (or a `PaginatedTable`). Show a `ListSkeleton` before the first page, an `EmptyState` when nothing matches, and a `Notice` with `onRetry` when the load fails.
- **Detail:** the record's title with a status `Badge`, its actions in a ⋯ `Menu`, a `DescriptionList` of its facts, and `PageTabs` for its sections.
- **Settings:** `SettingsSection`s in a `Stack gap="2xl"`, separated by `<Divider variant="soft" />`. A form's Save sits at the bottom right, enabled once a value changes. The danger zone is `SettingsSection variant="danger"` with a `DangerAction`, confirmed by a `ConfirmationDialog`.
- **Sign-in and setup:** `CenteredLayout`, one full-width primary button as the form's last control, other ways out as text links below it, and policy links in its `footer`.
- **Errors:** `NotFound`, `ServiceUnavailable` or `StatusPage`, with a human title, one action, the app's `Logo`, and a request ID when the server sent one.
- **Marketing:** the landing and pricing templates keep their own section layout, still drawn with the theme's tokens.

## State in the URL

Tabs, filters, sort, search and the page number belong in the URL, so Back, reload and a shared link all land on the same view. Read them from the router and pass them back as props: `current` on `PageTabs`, `sort` on a `TableHeader`, `value` on `SearchField`. For data that can grow, filter, sort and page on the server and render the page it returns.

## Loading, empty and error states

Every region that loads data has four states:

- **Loading:** a `Skeleton` or `ListSkeleton` with a `label`, shaped like the content, so nothing jumps when it arrives.
- **Loaded:** the content.
- **Empty:** an `EmptyState` that says what is missing and offers the page's primary action. When a search or filter matched nothing, name the query.
- **Failed:** a `Notice` with `variant="error"` and `onRetry`, in place of the content. Never leave a skeleton up after a failure.

A submission's own state lives on its button (`loading`) and in an `ErrorNotice` beside the form. A route change shows `RouteProgress`, mounted once.
