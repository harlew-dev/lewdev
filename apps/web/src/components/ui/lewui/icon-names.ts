// Source: ui.harlew.com
// Component: icon-names
// Version: 0.12.0

import type { SVGProps } from "react";

// The closed set of icon names. Every name has an outline drawing and a solid
// 24 drawing in ./data.ts; the first 45, the icons the components use, also
// have solid 20 and 16 drawings. ./keywords.ts gives each one a category and
// search keywords.
export const iconNames = [
  "chevron-left",
  "chevron-right",
  "chevron-up",
  "chevron-down",
  "chevron-up-down",
  "arrow-left",
  "send",
  "refresh",
  "check",
  "close",
  "success",
  "warning",
  "alert",
  "error",
  "info",
  "search",
  "copy",
  "attach",
  "eye",
  "eye-off",
  "lock",
  "shield-check",
  "menu",
  "sidebar",
  "folder-plus",
  "file",
  "document",
  "globe",
  "terminal",
  "stop",
  "grid",
  "arrow-right",
  "chevron-double-left",
  "chevron-double-right",
  "external-link",
  "more",
  "swap",
  "plus",
  "archive",
  "tag",
  "file-document",
  "file-pdf",
  "file-spreadsheet",
  "file-presentation",
  "file-code",
  "file-image",
  "file-video",
  "file-audio",
  "file-archive",
  "file-text",
  "file-attachment",
  "image",
  "table",
  "list",
  "columns",
  "comment",
  "server",
  "power",
  "play",
  "video",
  "settings",
  "translate",
  "code",
  "puzzle",
] as const;

export type IconName = (typeof iconNames)[number];
export type IconSize = 16 | 20 | 24;
/** Outline is a stroked drawing; solid is filled. */
export type IconVariant = "outline" | "solid";
export const iconVariants: readonly IconVariant[] = ["outline", "solid"];
export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & {
  size?: IconSize;
};
