// Source: ui.harlew.com
// Component: code-tabs
// Version: 0.12.0

import type { ReactNode } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { CodeBlock } from "@/components/ui/code-block";

export type CodeTab = {
  label: string;
  // The grammar to highlight the tab's code with; without it, the label
  // highlights when it names one ("Python").
  language?: string;
  code: string;
  // Rendered in place of the plain code, as CodeBlock's children are, and
  // never highlighted; `code` is still what gets copied.
  children?: ReactNode;
};

// The same snippet in several forms (a CLI command, curl, an SDK): a tab per
// form above a CodeBlock with its copy button. Arrow keys move between tabs.
// With highlighting enabled, each tab's code is highlighted as CodeBlock's
// is. `clamp` clamps every tab's code, as CodeBlock's does.
export function CodeTabs({
  tabs,
  label = "Code examples",
  clamp,
  className,
}: {
  tabs: readonly CodeTab[];
  label?: string;
  /** Show only this many lines of each tab's long code, behind Show more. */
  clamp?: number;
  className?: string;
}) {
  return (
    <Tabs.Root defaultValue={0} data-slot="code-tabs" className={className}>
      <Tabs.List
        aria-label={label}
        data-slot="code-tabs-list"
        className="flex flex-wrap gap-1"
      >
        {tabs.map((tab, index) => (
          <Tabs.Tab
            key={index}
            value={index}
            data-slot="code-tabs-tab"
            className="rounded-tag px-2.5 py-1 text-sm/6 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-active:bg-accent data-active:text-foreground"
          >
            {tab.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      {tabs.map((tab, index) => (
        <Tabs.Panel
          key={index}
          value={index}
          data-slot="code-tabs-panel"
          className="mt-2 rounded-container focus-visible:focus-ring"
        >
          <CodeBlock
            code={tab.code}
            label={`Copy ${tab.label} code`}
            highlight={tab.language ?? tab.label}
            clamp={clamp}
          >
            {tab.children}
          </CodeBlock>
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
