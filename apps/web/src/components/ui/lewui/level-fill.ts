// Source: ui.harlew.com
// Component: level-fill
// Version: 0.12.0

import type { Level } from "@/components/ui/badge";

// The fill for a value's level, shared by Meter and Progress so a warning
// reads the same colour in both. The level's word still belongs beside it.
export const levelFill: Record<Level, string> = {
  ok: "bg-chart",
  warn: "bg-warning",
  critical: "bg-destructive",
};
