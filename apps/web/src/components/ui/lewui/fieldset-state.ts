// Source: ui.harlew.com
// Component: fieldset-state
// Version: 0.12.0

import { createContext, useContext } from "react";

// A fieldset's native disabled reaches native controls, but not the Field
// context or Base UI controls rendered outside a Field. Provide it through
// React so every control inside follows it, whatever it is built on.
export const FieldsetDisabledContext = createContext(false);

export function useFieldsetDisabled() {
  return useContext(FieldsetDisabledContext);
}
