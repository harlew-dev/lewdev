# Theming and customising lewui

The full reference is the Theming page: https://ui.harlew.com/docs/theming.md. Every token is in lewui's copied `theme.css` (in lewui.json's `css.dir`), with a comment that says what it is for, so grep it for a word (`radius`, `muted`, `duration`). This file covers what to do, in order.

## How theming works

Every component styles itself through theme tokens: CSS variables declared in lewui's copied `theme.css` and exposed as Tailwind utilities. A theme is one small, optional JSON object, a `ThemeConfig`. It changes colours, the corner radius by role, fonts, the icon variant, density, borders, shadows, focus and motion. Without one, the app gets the default look.

A style is a named config that sets all of those at once: `modern` (the default), `editorial`, `soft` and `sharp`. Individual fields override the style:

```json
{ "style": "soft", "accent": "indigo", "radius": "lg", "iconVariant": "solid" }
```

The Themes page on the docs site (https://ui.harlew.com/themes) builds a theme interactively and exports it as CSS, a config, or a share URL. It also imports a shadcn or tweakcn `:root` block.

The `lewui-mcp` server's `theme` tool does the same for apps that install the package; this app uses the Themes page.

## Choosing how to apply a theme

- **One fixed theme:** generate its CSS with the Themes page's Get code or `themeToCssText`, and paste the block after lewui's CSS imports in the app's CSS. Install the fonts that `fontImports` lists. There is no runtime cost.
- **Switching between the four styles:** pass the style to `ThemeProvider` or `applyTheme` from the copied theme engine (`@/lib/lewui/theme`), or export each style's CSS from the Themes page (https://ui.harlew.com/themes). The CLI doesn't copy the package's stylesheet of all four styles.
- **Any theme at runtime:** wrap the app in `ThemeProvider` with a `config`, or call `applyTheme`. It installs a constructable stylesheet, so it works under a strict CSP and reaches portals such as dialogs and toasts. `applyTheme(null)` removes it again.

```tsx
import type { ReactNode } from "react";
import { ThemeProvider } from "@/lib/lewui/theme";

export function Theme({ children }: { children: ReactNode }) {
  return <ThemeProvider config={{ style: "editorial", accent: "emerald" }}>{children}</ThemeProvider>;
}
```

To avoid a flash, set `data-ui-style` or apply the theme before the first paint: in an inline script, or as a server-rendered attribute.

## Tokens for app code

When the app's own markup needs a colour, radius or shadow, use the token utilities, never a raw palette colour such as a numbered blue. The copied `theme.css` lists them all; the usual ones:

- **Surfaces:** `bg-background`, `text-foreground`, `bg-card`, `bg-muted`, `text-muted-foreground`, `border-border`.
- **Brand:** `bg-primary` with `text-primary-foreground`; `ring` for focus. The customiser's "Accent" sets `primary`. The `accent` token keeps shadcn's meaning: a subtle highlight for hovered options and current items.
- **Status:** `destructive`, `success`, `warning` and `info` (each with a `-foreground`), and the ramps `danger-*`, `success-*`, `warning-*` and `info-*`.
- **Neutral ramp:** `shade-50` to `shade-950`, which follows the theme's base colour.
- **Charts:** `chart` for a single series, `chart-1` to `chart-5`. The chart components already use them.
- **Radius by role:** `rounded-selector` (checkboxes, badges), `rounded-tag`, `rounded-control` (buttons, inputs), `rounded-container` (cards, menus, table wrappers), `rounded-dialog`. Tailwind's own `rounded-*` scale keeps its meaning and doesn't follow the theme.
- **Elevation:** `shadow-surface`, `shadow-control`, `shadow-overlay`.
- **Type scale:** `text-display`, `text-title`, `text-heading`, `text-body`, `text-ui`, `text-caption`. Prefer `Heading` and `Text`, which already use them.
- **Focus:** `focus-ring` draws the theme's focus style on a custom focusable element.
- **Motion and stacking:** `duration-(--ui-duration-menu)` and its siblings with `ease-out`; `z-(--ui-z-popover)` and its siblings.

A token has a light and a dark value, so markup written with tokens works in both themes without a `dark:` variant.

## Fonts and icons

- The package ships no font files. A theme names Fontsource families, and `fontImports` returns the `@import` lines it needs. Install the packages and import them once; going through Fontsource keeps the fonts self-hosted. `theme.css` uses Inter by default (`@fontsource-variable/inter`).
- lewui draws its own icons, everyday app icons from navigation to commerce; there is no icon library to install. `<Icon name="…" />` takes a name from `iconNames` and draws it in the theme's `iconVariant`, `outline` (the default) or `solid`, unless the icon has its own `variant`. `ThemeProvider` passes the variant down. An app that only uses the theme CSS sets it with `IconVariantProvider`:

```tsx
import type { ReactNode } from "react";
import { IconVariantProvider } from "@/components/ui/icon";

export function Icons({ children }: { children: ReactNode }) {
  return <IconVariantProvider variant="solid">{children}</IconVariantProvider>;
}
```

The Icon page (https://ui.harlew.com/docs/icon.md) lists other words for each name (gear and cog find `settings`), by category. The copied icon set holds only the icons the app's lewui files use; `lewui add icon <name…>` keeps more. A shape outside `iconNames` is rare, and is then an app svg, marked `data-slot="icon"` inside buttons and menu items.

## Dark mode

The light or dark choice belongs to the app. Point Tailwind's dark variant at a class in the app's CSS, then toggle `.dark` on `<html>` and store the choice with the app's preferences:

```css
@custom-variant dark (&:where(.dark, .dark *));
```

`applyTheme(config, { dark: "class" })` installs a runtime theme for the class. A pasted theme block uses `@variant dark`, which follows the app's own dark variant.

## Customising a component, in order

Stop at the first step that does the job:

1. **Props.** Most variations are props: a `variant`, `tone`, `size`, `padding` or `gap`. Read the component's page.
2. **The theme.** A change to every button, field or card (radius, density, borders, shadows, colours, fonts) is a theme change, not a `className` on each instance.
3. **`className` for placement.** Width, grid placement and a one-off size. `cx` merges classes with tailwind-merge and the caller's class comes last, so it wins.
4. **`data-slot` CSS.** Every part has a `data-slot` (`dialog-title`, `menu-item`, `table-cell`, …). App-wide CSS can target one, written with the tokens.
5. **Your own wrapper.** Compose the components into an app component for anything structural.

## Don'ts

- Don't use raw palette colours, radii or shadows in app markup; use the tokens.
- Don't restyle a component through `className` to change its look app-wide; that is the theme's job.
- Don't recolour chart series per page: the five chart tokens are checked for contrast and colour-blind separation.
- Don't lighten `CodeBlock` or theme `QrCode`. The code surface is dark in both themes, and a QR code stays black on white so scanners read it.
