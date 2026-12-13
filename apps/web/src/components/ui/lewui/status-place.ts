// Source: ui.harlew.com
// Component: status-place
// Version: 0.12.0

// Where a Status line sits, so it can pick its own defaults: how many
// StatusGroups deep it is, whether it is a group's own head line (which
// announces for the tree at the top and holds the toggle), and whether it
// labels a Timeline row (plain, stacked and quiet, telling the row its state).
import { createContext, type ReactNode } from "react";
import type { StatusState } from "@/components/ui/status";

export type HeadClaim = "labelled" | "unlabelled" | null;

export type StatusHead = {
  announce: boolean;
  labelId: string;
  claim: (claim: HeadClaim) => void;
  toggle: ReactNode;
};

/** A Timeline row's label: plain, stacked, and the timeline speaks for it. */
export type StatusRow = {
  /** Tells the row the line's state, for the timeline's announcements. */
  reportState?: (state: StatusState) => void;
};

export type StatusPlace = {
  depth: number;
  head?: StatusHead;
  row?: StatusRow;
};

export const StatusPlace = createContext<StatusPlace>({ depth: 0 });
