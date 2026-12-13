// Source: ui.harlew.com
// Component: streaming-markdown
// Version: 0.12.0

import {
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Streamdown, type ExtraProps } from "streamdown";
import { cx } from "@/lib/lewui/cx";
import { CodeBlock } from "@/components/ui/code-block";
import { HighlightedTokens } from "@/components/ui/lewui/highlighted-code";
import { useHighlightLines } from "@/lib/lewui/syntax";
import { Prose } from "@/components/ui/prose";
import { Citation } from "@/components/ui/citation";
import type { CitationSource } from "@/components/ui/source-utils";
import { useStreamReveal } from "@/components/ui/stream-reveal";

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const codeTags = new Set(["pre", "code", "script", "style"]);

function isInsideAnchor(node: HastNode): boolean {
  return node.tagName === "a";
}

function textNode(value: string): HastNode {
  return { type: "text", value };
}

function element(
  tagName: string,
  properties: Record<string, unknown>,
  children: HastNode[] = [],
): HastNode {
  return { type: "element", tagName, properties, children };
}

function splitCitations(value: string, sources: CitationSource[]): HastNode[] {
  const pieces: HastNode[] = [];
  let last = 0;
  for (const match of value.matchAll(/\[(\d+)\](?!\()/g)) {
    const number = Number(match[1]);
    if (!sources.some((source) => source.index === number)) continue;
    const start = match.index ?? 0;
    if (start > last) pieces.push(textNode(value.slice(last, start)));
    pieces.push(
      element("citation", {
        "data-index": String(number),
      }),
    );
    last = start + match[0].length;
  }
  if (pieces.length === 0) return [textNode(value)];
  if (last < value.length) pieces.push(textNode(value.slice(last)));
  return pieces;
}

// Blocks whose inline content is cut into sentences, so a citation can
// light the sentence it supports.
const sentenceHosts = new Set(["p", "li", "td", "th"]);

// Children that end a run of sentences: a loose item's paragraphs, a
// nested list.
const blockTags = new Set([
  "p",
  "ul",
  "ol",
  "blockquote",
  "pre",
  "table",
  "div",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

// Whitespace, a sentence end (with any closing quote or bracket), or a run
// of anything else.
const sentenceTokens = /\s+|[.!?…]+["'”’)\]]*|[^\s.!?…]+/g;

function appendNode(list: HastNode[], node: HastNode) {
  const last = list.at(-1);
  if (last?.type === "text" && node.type === "text")
    last.value = (last.value ?? "") + (node.value ?? "");
  else list.push(node);
}

// Wraps each sentence of a block's inline children in a span. A sentence
// ends at `.`, `!` or `?` followed by a space; citations right after the
// end still belong to it, and the space before the next sentence stays
// outside both. Every sentence is wrapped, cited or not, so while text
// streams a sentence keeps its span when its citation arrives and its
// words never re-mount.
function splitSentences(children: HastNode[]): HastNode[] {
  const out: HastNode[] = [];
  let sentence: HastNode[] = [];
  // Whitespace after a sentence end, until what follows decides its side.
  let gap: HastNode[] = [];
  let ended = false;
  // Spaces at either end of a sentence stay outside its tint.
  const close = () => {
    const first = sentence[0];
    const lead = first?.type === "text" ? /^\s*/.exec(first.value ?? "")?.[0] : "";
    if (lead && first) {
      out.push(textNode(lead));
      first.value = first.value?.slice(lead.length);
      if (!first.value) sentence.shift();
    }
    const last = sentence.at(-1);
    const trail = last?.type === "text" ? /\s*$/.exec(last.value ?? "")?.[0] : "";
    if (trail && last) {
      last.value = last.value?.slice(0, -trail.length);
      if (!last.value) sentence.pop();
    }
    if (sentence.length > 0) out.push(element("citation-sentence", {}, sentence));
    if (trail) out.push(textNode(trail));
    sentence = [];
  };
  const content = (node: HastNode) => {
    if (ended && gap.length > 0) {
      close();
      out.push(...gap);
    } else gap.forEach((space) => appendNode(sentence, space));
    gap = [];
    appendNode(sentence, node);
  };

  for (const child of children) {
    if (child.type === "element" && blockTags.has(child.tagName ?? "")) {
      close();
      out.push(...gap, child);
      gap = [];
      ended = false;
    } else if (child.type === "element" && child.tagName === "citation") {
      gap.forEach((space) => appendNode(sentence, space));
      gap = [];
      sentence.push(child);
    } else if (child.type === "text") {
      for (const [token] of (child.value ?? "").matchAll(sentenceTokens)) {
        const node = textNode(token);
        if (/^\s+$/.test(token)) {
          if (ended) gap.push(node);
          else appendNode(sentence, node);
        } else {
          content(node);
          ended = /^[.!?…]/.test(token);
        }
      }
    } else {
      content(child);
      ended = false;
    }
  }
  close();
  out.push(...gap);
  return out;
}

function citationPlugin(sources?: CitationSource[]) {
  if (!sources || sources.length === 0) return () => {};
  return () => (tree: HastNode) => {
    const visit = (node: HastNode, skip: boolean) => {
      if (node.type === "element" && (codeTags.has(node.tagName ?? "") || isInsideAnchor(node)))
        skip = true;
      if (skip || !node.children) return;
      node.children = node.children.flatMap((child) =>
        child.type === "text" && child.value
          ? splitCitations(child.value, sources)
          : (visit(child, skip), [child]),
      );
      if (node.type === "element" && sentenceHosts.has(node.tagName ?? ""))
        node.children = splitSentences(node.children);
    };
    visit(tree, false);
  };
}

function splitWords(value: string): HastNode[] {
  return value
    .split(/(\s+)/)
    .filter((part) => part !== "")
    .map((part) =>
      /^\s+$/.test(part)
        ? textNode(part)
        : element("stream-word", {}, [textNode(part)]),
    );
}

function wordPlugin() {
  return () => (tree: HastNode) => {
    const visit = (node: HastNode, skip: boolean) => {
      if (
        node.type === "element" &&
        (codeTags.has(node.tagName ?? "") ||
          node.tagName === "citation" ||
          node.tagName === "stream-caret")
      )
        skip = true;
      if (skip || !node.children) return;
      node.children = node.children.flatMap((child) =>
        child.type === "text" && child.value
          ? splitWords(child.value)
          : (visit(child, skip), [child]),
      );
    };
    visit(tree, false);
  };
}

// Fenced code: its language, and whether the fence is still open in this
// block's source (Copy waits for the closing fence). Streamdown passes each
// block's markdown as the file, and positions are relative to it.
function fencePlugin() {
  return () => (tree: HastNode, file: { value?: unknown }) => {
    const source = String(file.value ?? "");
    const visit = (node: HastNode) => {
      if (node.type === "element" && node.tagName === "pre") {
        const code = node.children?.find((child) => child.tagName === "code");
        const classes = code?.properties?.className;
        const language = (Array.isArray(classes) ? classes : [])
          .map(String)
          .find((name) => name.startsWith("language-"))
          ?.slice("language-".length);
        node.properties = {
          ...node.properties,
          "data-language": language ?? "",
          "data-open": isOpenFence(source, node) ? "" : undefined,
        };
        return;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

interface Positioned {
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

function isOpenFence(source: string, node: HastNode & Positioned): boolean {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start == null || end == null) return false;
  const lines = source.slice(start, end).replace(/\n$/, "").split("\n");
  const fence = /^\s*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  // An indented code block has no fence to close.
  if (!fence) return false;
  if (lines.length < 2) return true;
  const closing = new RegExp(`^\\s*\\${fence[0]}{${fence.length},}\\s*$`);
  return !closing.test(lines.at(-1) ?? "");
}

// Elements a caret may follow, and the blocks it looks inside for them.
const caretHosts = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "td", "th"]);
const caretContainers = new Set([
  ...caretHosts,
  "ul",
  "ol",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
]);

// Appends a caret to the last text block of each streamed block. Only the
// caret in the answer's last top-level element is shown (see the Prose
// classes), so it trails the newest word. A code block, a rule or an image
// ends without one.
function caretPlugin() {
  return () => (tree: HastNode) => {
    let host: HastNode | null = null;
    let node: HastNode | undefined = tree;
    while (node) {
      if (node.type === "element" && caretHosts.has(node.tagName ?? ""))
        host = node;
      const last: HastNode | undefined = node.children
        ?.filter((child) => child.type !== "text" || child.value?.trim())
        .at(-1);
      node =
        last?.type === "element" && caretContainers.has(last.tagName ?? "")
          ? last
          : undefined;
    }
    host?.children?.push(element("stream-caret", {}));
  };
}

function Word({
  children,
}: Record<string, unknown> & { children?: ReactNode }) {
  return (
    <span data-stream-word="" className="ui-stream-word">
      {children}
    </span>
  );
}

// Context, so the chip component stays one stable reference: a new
// `citations` array then updates the chips instead of re-mounting them,
// and an open preview stays open while the answer streams.
const CitationsContext = createContext<CitationSource[] | undefined>(undefined);

function CitationMark({ "data-index": index }: Record<string, unknown>) {
  const sources = useContext(CitationsContext);
  const number = Number(index);
  return (
    <Citation
      index={number}
      source={sources?.find((source) => source.index === number)}
    />
  );
}

// A sentence a citation can light: hovering or focusing a ready chip inside
// it, or opening its preview, tints the sentence. The tint bleeds 2px past
// the text on each line without moving it: inline padding above and below
// takes no space, and the side padding is paid back by a negative margin.
function CitationSentence({ children }: ElementProps) {
  return (
    <span
      data-slot="citation-sentence"
      className={cx(
        "-mx-0.5 rounded-selector px-0.5 py-0.5 box-decoration-clone",
        "transition-colors duration-(--ui-duration-press) ease-out",
        "has-[[data-slot=citation][data-state=ready]:is(:hover,:focus-visible,[data-popup-open])]:bg-foreground/6",
      )}
    >
      {children}
    </span>
  );
}

// The same sources as the last render when only the array is new, so the
// parse plugins (and Streamdown's per-block memo) hold across a parent's
// re-renders.
function citationsKey(citations: CitationSource[] | undefined): string {
  return (citations ?? [])
    .map((source) =>
      [source.index, source.title, source.domain, source.url, source.mediaType].join("\u0000"),
    )
    .join("\n");
}

function useStableCitations(
  citations: CitationSource[] | undefined,
): CitationSource[] | undefined {
  const [stable, setStable] = useState(citations);
  if (stable !== citations && citationsKey(stable) !== citationsKey(citations)) {
    setStable(citations);
    return citations;
  }
  return stable;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return textOf(node.props.children);
  return "";
}

// Where a block is in its life: words arriving, the 300ms after the stream
// ends while the last fades finish, and settled plain text.
type Phase = "streaming" | "settling" | "settled";

// Context, not props: Streamdown memoises each block, and a consumer still
// re-renders when the phase changes.
const PhaseContext = createContext<Phase>("settled");

// How long word spans outlive the stream, so the last chunk's 150ms fade and
// the caret's fade-out finish before the text is re-rendered plain.
const settleMs = 300;

type ElementProps = Record<string, unknown> & { children?: ReactNode };

// Code on the light surface with a header: the language and Copy, which
// waits for the closing fence. Lines arrive whole (stream-reveal holds a
// partial one), and each new line fades in like a word. With highlighting
// enabled, the fence's language colours the lines as they arrive: each
// line is tokenized once, from where the line before left off, and a line
// shown plain while its grammar loads takes its colours in place, without
// fading again. Settled code keeps the same colours.
function StreamCodeBlock({
  children,
  "data-language": language,
  "data-open": open,
}: ElementProps) {
  const phase = useContext(PhaseContext);
  const code = textOf(children).replace(/\n$/, "");
  const lines = code.split("\n");
  const grammar = typeof language === "string" ? language : "";
  const highlighted = useHighlightLines(lines, grammar || undefined);
  return (
    <CodeBlock
      code={code}
      language={grammar}
      variant="light"
      streaming={phase === "streaming" && open !== undefined}
    >
      <code>
        {phase === "settled" && !highlighted
          ? code
          : lines.map((line, index) => (
              <span
                key={index}
                className={phase === "settled" ? undefined : "ui-stream-word"}
                data-stream-line={phase === "settled" ? undefined : ""}
              >
                {highlighted ? <HighlightedTokens tokens={highlighted[index]!} /> : line}
                {index < lines.length - 1 ? "\n" : null}
              </span>
            ))}
      </code>
    </CodeBlock>
  );
}

// A table in a bordered frame that scrolls sideways inside itself on a
// narrow screen. The header row is muted and the cells compact; the first
// column reads as the row's label.
function StreamTable({ children }: ElementProps) {
  return (
    <div
      data-slot="stream-table"
      className="my-5 overflow-x-auto rounded-container border border-border"
    >
      <table data-streamdown="table" className="my-0 w-full">
        {children}
      </table>
    </div>
  );
}

function StreamTableHead({ children }: ElementProps) {
  return <thead className="bg-muted">{children}</thead>;
}

function StreamTableBody({ children }: ElementProps) {
  return <tbody>{children}</tbody>;
}

function StreamTableRow({ children }: ElementProps) {
  return <tr>{children}</tr>;
}

function StreamTableHeaderCell({ children }: ElementProps) {
  return (
    <th className="border-0 px-3 py-2 text-start text-caption font-medium whitespace-nowrap text-muted-foreground">
      {children}
    </th>
  );
}

function StreamTableCell({ children }: ElementProps) {
  return (
    <td className="border-0 border-t border-border px-3 py-2 text-sm/5 first:font-medium first:text-foreground">
      {children}
    </td>
  );
}

// Headings sized for a turn, not a page: a step above the body text, with
// the theme's heading font from Prose.
function StreamHeading({
  level,
  children,
}: {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  children?: ReactNode;
}) {
  const Tag = `h${level}` as const;
  return (
    <Tag
      className={
        level <= 2 ? "mt-7 mb-2 text-base/7 tracking-normal" : "mt-6 mb-1.5 text-sm/6 tracking-normal sm:text-[15px]/6"
      }
    >
      {children}
    </Tag>
  );
}

const headings = ([1, 2, 3, 4, 5, 6] as const).map(
  (level) =>
    function Heading({ children }: { children?: ReactNode }) {
      return <StreamHeading level={level}>{children}</StreamHeading>;
    },
);

function StreamOrderedList({ children, start }: ElementProps) {
  return (
    <ol start={typeof start === "number" ? start : undefined} className="marker:tabular-nums">
      {children}
    </ol>
  );
}

// Prose styles the anchor. Streamdown completes a link whose `)` hasn't
// arrived with a placeholder href; until it arrives the text shows as a
// link but isn't one.
function StreamLink({ children, href }: ElementProps) {
  if (typeof href !== "string" || href === "streamdown:incomplete-link")
    return <a data-incomplete="">{children}</a>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

// streamdown renders emphasis as spans with its own prefixed classes,
// which the app's Tailwind never generates. Real elements pick up Prose.
function StreamStrong({ children }: ElementProps) {
  return <strong>{children}</strong>;
}
function StreamEmphasis({ children }: ElementProps) {
  return <em>{children}</em>;
}
function StreamDelete({ children }: ElementProps) {
  return <del>{children}</del>;
}

// The dot that trails the newest word. It doesn't blink; when the stream
// ends it fades out over 150ms.
function Caret() {
  const phase = useContext(PhaseContext);
  return (
    <span
      data-stream-caret=""
      aria-hidden="true"
      className={cx(
        // A dot, so a circle in every style.
        // theme-lint-ignore-next-line
        "ms-1 size-1.5 rounded-full bg-foreground/40 align-middle transition-opacity duration-(--ui-duration-press) ease-out",
        phase !== "streaming" && "opacity-0",
      )}
    />
  );
}

const allowedTags = {
  "stream-word": [],
  "stream-caret": [],
  citation: ["data-index"],
  "citation-sentence": [],
};

/**
 * Markdown for one text group while it streams. Streamdown parses the
 * streaming-safe prefix and lewui's Prose styles the elements: fenced blocks
 * become a light CodeBlock with the language and Copy, tables sit in a
 * bordered frame, and citations such as [1] become inline chips when
 * `citations` is given; hovering or focusing a chip lights the sentence it
 * supports. Each released word is wrapped once and fades in for
 * 150 ms; settled words keep their nodes and do not animate again. 300 ms
 * after the stream ends the spans go and the text renders plain, so history
 * never fades.
 */
export function StreamingMarkdown({
  text,
  state = "done",
  citations: citationsProp,
  caret = false,
  className,
}: {
  /** The text group's full text so far. */
  text: string;
  /** `streaming` paces the reveal; `done` shows the text at once. */
  state?: "streaming" | "done";
  /** Sources for inline [n] chips, numbered from 1. */
  citations?: CitationSource[];
  /** A dot after the newest word while streaming. @default false */
  caret?: boolean;
  className?: string;
}) {
  const citations = useStableCitations(citationsProp);
  // A block that mounts done (history) is settled from the start.
  const [settled, setSettled] = useState(state === "done");
  useEffect(() => {
    if (state === "streaming") {
      setSettled(false);
      return;
    }
    const timer = window.setTimeout(() => setSettled(true), settleMs);
    return () => window.clearTimeout(timer);
  }, [state]);
  const phase: Phase =
    state === "streaming" ? "streaming" : settled ? "settled" : "settling";
  const live = phase !== "settled";

  // Stable plugin and component references, so Streamdown's per-block memo
  // holds between 34ms reveal ticks instead of re-parsing every block.
  const rehypePlugins = useMemo(
    () => [
      citationPlugin(citations),
      fencePlugin(),
      ...(live ? [wordPlugin()] : []),
      ...(live && caret ? [caretPlugin()] : []),
    ],
    [caret, citations, live],
  );
  const components = useMemo(
    () => ({
      pre: StreamCodeBlock as ComponentType<
        HTMLAttributes<HTMLPreElement> & ExtraProps
      >,
      table: StreamTable as ComponentType<
        HTMLAttributes<HTMLTableElement> & ExtraProps
      >,
      thead: StreamTableHead as ComponentType<
        HTMLAttributes<HTMLTableSectionElement> & ExtraProps
      >,
      tbody: StreamTableBody as ComponentType<
        HTMLAttributes<HTMLTableSectionElement> & ExtraProps
      >,
      tr: StreamTableRow as ComponentType<
        HTMLAttributes<HTMLTableRowElement> & ExtraProps
      >,
      th: StreamTableHeaderCell as ComponentType<
        HTMLAttributes<HTMLTableCellElement> & ExtraProps
      >,
      td: StreamTableCell as ComponentType<
        HTMLAttributes<HTMLTableCellElement> & ExtraProps
      >,
      h1: headings[0],
      h2: headings[1],
      h3: headings[2],
      h4: headings[3],
      h5: headings[4],
      h6: headings[5],
      ol: StreamOrderedList as ComponentType<
        HTMLAttributes<HTMLOListElement> & ExtraProps
      >,
      a: StreamLink as ComponentType<
        HTMLAttributes<HTMLAnchorElement> & ExtraProps
      >,
      strong: StreamStrong as ComponentType<
        HTMLAttributes<HTMLElement> & ExtraProps
      >,
      em: StreamEmphasis as ComponentType<
        HTMLAttributes<HTMLElement> & ExtraProps
      >,
      del: StreamDelete as ComponentType<
        HTMLAttributes<HTMLElement> & ExtraProps
      >,
      "stream-word": Word,
      "stream-caret": Caret,
      citation: CitationMark,
      "citation-sentence": CitationSentence,
    }),
    [],
  );
  const { text: revealed } = useStreamReveal(text, {
    active: state === "streaming",
  });

  return (
    <div
      data-slot="streaming-markdown"
      data-state={state}
      className={cx("w-full min-w-0", className)}
    >
      <PhaseContext.Provider value={phase}>
        <CitationsContext.Provider value={citations}>
        <Prose
          className={cx(
            "text-sm/6 sm:text-[15px]/6",
            // Streamdown's root sits between Prose and the blocks: the
            // first and last block keep no outer margin.
            "[&>*>:first-child]:mt-0 [&>*>:last-child]:mb-0",
            // Every streamed block carries a caret; only the newest shows.
            "[&_[data-stream-caret]]:hidden [&>*>:last-child_[data-stream-caret]]:inline-block",
          )}
        >
          <Streamdown
            mode={live ? "streaming" : "static"}
            parseIncompleteMarkdown={live}
            controls={false}
            lineNumbers={false}
            linkSafety={{ enabled: false }}
            // Streamdown's own Tailwind classes would race Prose (its
            // headings, lists, quotes and inline code). The prefix turns
            // them into classes no stylesheet defines, so Prose alone
            // styles the markdown.
            prefix="sd"
            allowedTags={allowedTags}
            components={components}
            rehypePlugins={rehypePlugins}
          >
            {revealed}
          </Streamdown>
        </Prose>
        </CitationsContext.Provider>
      </PhaseContext.Provider>
    </div>
  );
}
