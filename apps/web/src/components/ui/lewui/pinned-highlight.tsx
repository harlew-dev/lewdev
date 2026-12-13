// Source: ui.harlew.com
// Component: pinned-highlight
// Version: 0.12.0

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

// A highlight that survives the pointer resting on a separator, a group label
// or the popup's padding. Base UI clears its item highlight as soon as the
// pointer leaves a row; this keeps the last row's id while the pointer is
// still inside the popup. A keydown clears it so keyboard navigation owns the
// highlight again, and leaving the popup clears it entirely.
export type PinnedHighlightGroup = {
  active: string | null;
  pointerInside: boolean;
  pin: (id: string) => void;
  clear: () => void;
  setPointerInside: (inside: boolean) => void;
};

const PinnedHighlightContext = createContext<PinnedHighlightGroup | null>(
  null,
);

export function usePinnedHighlightGroup(): PinnedHighlightGroup {
  const [active, setActive] = useState<string | null>(null);
  const [pointerInside, setPointerInside] = useState(false);
  return useMemo(
    () => ({
      active,
      pointerInside,
      pin: setActive,
      clear: () => setActive(null),
      setPointerInside,
    }),
    [active, pointerInside],
  );
}

// One row: `pin` on pointer enter, and `active` while it is the pinned row.
export function usePinnedHighlight(id: string) {
  const group = useContext(PinnedHighlightContext);
  return {
    active: Boolean(group && group.pointerInside && group.active === id),
    pin: () => group?.pin(id),
  };
}

export function PinnedHighlightGroupProvider({
  group,
  children,
}: {
  group: PinnedHighlightGroup;
  children: ReactNode;
}) {
  return (
    <PinnedHighlightContext.Provider value={group}>
      {children}
    </PinnedHighlightContext.Provider>
  );
}
