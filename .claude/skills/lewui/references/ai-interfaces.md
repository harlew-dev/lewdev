# AI and agent interfaces

lewui renders AI conversations and agents at work. It never calls a model provider: the app's server route uses the Vercel AI SDK to stream the model as the SDK's UI message stream, the browser reads it with `useChat`, and lewui's components render the messages. Provider keys stay on the server.

Read these pages before you build: https://ui.harlew.com/docs/ai-streaming.md (the route and the client, with OpenAI and Claude), https://ui.harlew.com/docs/ai.md (the transport and helpers), and the page of each component you use.

## Install and imports

```sh
npm install ai @ai-sdk/react streamdown
```

Add the provider package the route uses, such as `@ai-sdk/openai` or `@ai-sdk/anthropic`. Each AI component and helper is a copied file in `@/components/ui`: `lewui add` copies the ones a screen needs and adds the packages they import to package.json.

## The route

A POST handler calls `streamText` with `convertToModelMessages(messages)` and returns `toUIMessageStreamResponse()`. Turn on `sendReasoning` so reasoning reaches the browser; with Claude, also enable thinking, or the reasoning block stays on "Thinking". `ai-streaming.md` has both routes in full.

- Never put a provider key in a component or a public environment variable.
- Don't invent a second stream format. `streamText` produces the UI message stream and `useChat` consumes it.
- A tool is a `tool` with a `description`, an `inputSchema` and an `execute`. Put each call's `summary` and `durationMs` in its `toolMetadata`, so the tool rows show them in history as well as live.
- Sources come from `source-url` parts. For history, persist the `UIMessage[]` as JSON; its parts are what the components read.

## A chat screen

`MessageList` owns the thread and its scroll; `Composer` is docked below it, outside the scroll area. Pass the SDK's own state straight through:

```tsx
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Composer } from "@/components/ui/composer";
import { MessageList } from "@/components/ui/message-list";

export function ChatScreen() {
  const { messages, status, error, sendMessage, stop, regenerate } = useChat({
    transport: new DefaultChatTransport({ api: "/api/chat" }),
  });

  return (
    <div className="flex h-dvh max-h-full min-h-0 flex-col">
      <MessageList
        className="flex-1"
        messages={messages}
        status={status}
        error={error}
        onRetry={regenerate}
        onRegenerate={regenerate}
      />
      <Composer
        status={status}
        onStop={() => void stop()}
        onSubmit={({ text, files }) => void sendMessage({ text, files })}
      />
    </div>
  );
}
```

- Give the list a height: `flex-1` in a flex column (keep `min-h-0` on the column so it can shrink), or a fixed height in a card. Don't wrap it in a second scroll container.
- `status` and `onStop` make the composer's button tell the truth: Send turns into Stop while the reply streams. Keep a single Send, inside the composer.
- An empty thread shows `emptyState`: pass `StarterPrompts`. Its `onSelect` should fill the composer and focus it, not send.
- `ModelPicker` goes in the composer's `model` slot. Keep the model list on the server and feature four or five models at most. Send the chosen model in the request body, so the route uses it.
- `ChatHeader` is the bar above the thread: the conversation's title, its menu and the app's own buttons.
- To send a first message automatically, create the SDK's `Chat` once in state and pass it to `useChat`, as `ai-streaming.md` shows. React StrictMode would otherwise send it to an instance that a remount replaces.

## Asking the user questions

When the agent needs a decision or a detail before it can go on, it calls a client-side tool and the thread draws a `Questionnaire` for it.

- Register `askQuestionsTool` on the server as `askQuestions`. Import it from `@/components/ui/ask-questions`, which has no React: a route can't load the `/ai` entry's components.
- Pass `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` to `useChat`, so the answers go back to the model as soon as they are added.
- Draw the call through `MessageList`'s `renderTool`: return a `Questionnaire` with the `part`, the chat's `addToolOutput` and `readOnly` when the context's `isLatest` is false, and `undefined` for every other tool.
- Lock the composer while `hasPendingQuestions(messages)` holds: `disabled`, and a `placeholder` that says to answer the questions above.
- The Questionnaire page has the whole wiring and the output the model receives.

## Rendering the parts yourself

Use `Message` for one message and `MessageList` for a conversation. Reach for the smaller parts only when the layout is your own, as in the `ai-answer` template:

- `groupParts` splits a message's parts into text, reasoning, tool and source groups. Feed each text group to `StreamingMarkdown`, never a whole message, and never wrap it in your own `<pre>`.
- `Reasoning` takes the reasoning text and a `state`. Set it to `done` once the first answer text, tool or source arrives. Don't open it while it streams.
- `ToolCallGroup` and `ToolCall` render tool parts. Name your tools with `getToolLabel`, and pass `aborted` after a stop.
- `Sources` shows the message's sources, and `StreamingMarkdown`'s `citations` (built with `toCitationSources`) turn `[1]` markers into `Citation` chips, in the same order.
- `MessageActions` goes after the answer, never inside it. It copies the Markdown source, and its vote is persisted by the app and passed back as `feedback`.
- `getMessageStatus` gives a message's render state from the chat status. Render history with `isLastAssistantMessage={false}`, so an old error or stop never looks live.

## Agents

For a lead agent with sub-agents, the server streams sub-agents as tools whose `execute` yields the sub-agent's growing message, and the plan as a `data-plan` part, sent again under the same id whenever it changes. The `agent-orchestrator` template has the server side.

- The agent layer is helpers that turn messages into the core components' props; the JSX is yours, and there are no agent components. One agent's live line is a core `Status` with `getAgentStatus(reply, status)` spread into it and a `label`. An agent and its sub-agents are a tree of core `StatusGroup`s with a `Status` as each one's `label`, to any depth: `getSubagents` returns each sub-agent's `Status` props under `status` (spread `agent.status`, never the agent itself), next to its `id`, `name`, `task`, `retries` and `children`. The plan is a core `ProgressSteps` through `getAgentProgress`; a step whose `laneId` is a sub-agent's tool call id takes that sub-agent's own `data-plan` as its `substeps`, to any depth (`nested: false` keeps to the lead's steps).
- Every agent's work on one clock is a core `Timeline` through `getAgentTimeline`, which takes the reply and the chat status. Spread its `timeline` into `Timeline`, put a `ProgressSteps` with its `plan` spread in as the `intro` and its `summary` in the `footer`, and render each of its `rows` as a `TimelineRow` with its `id`, `spans` and `colour`, a `Status` with `row.status` spread in as the `label`, its `details` (the task, each attempt's tool calls in a `ToolCallGroup`, the report in `StreamingMarkdown`) and its `children` as rows under it. The Agent Timeline page's examples have this row component to copy. The timeline announces the agents from their `Status` labels, so add no live region of your own.
- Translate an agent's words (“Thinking”, “Writing”, “Waiting for you”) through the helpers' `labels`, keyed by agent state, not through `Status`'s own `labels`.
- Keep plan step ids stable, so an update rewords or finishes the same step. Give finished steps a short `detail`.
- Store each call's `startedAtMs` and `durationMs`, and the reply's `durationMs`, so a reply from history reads as it did live.
- Name the activity with `getToolLabel`, in plain words. Pass a `progress` only when the agent can measure it.

## Demos and tests without a backend

`mockChatTransport` plays scripts through `useChat` as if a model were streaming: text, reasoning, tool calls with durations, sources and errors. Use it with the shipped scripts (such as `reasoningSearchScript` and `chatShowcaseScripts`) for demos, docs and tests, so they never need a backend. `mockChatMessage` builds a finished message for history.

## Templates to start from

`ai-chat` (a full chat screen), `ai-answer` (one answer as an article), `ai-composer` (the empty first screen), `ai-side-panel` (an assistant beside a page, or in a drawer on phones) and `agent-orchestrator` (a lead agent and its sub-agents). `lewui add <slug>` copies each, and https://ui.harlew.com/templates/<slug>.md has its notes; replace the docs-only `useDemoChat` with `useChat` pointed at your route.

## Don'ts

- Don't keep model ids in components; they belong to the app's data.
- Don't put secrets in a tool's input or output: the tool panels show both on demand.
- Don't strip `[n]` markers without rendering a chip, and don't order sources differently from the citations.
- Don't add a caret by editing the text; use `StreamingMarkdown`'s `caret` prop.
- Don't fetch favicons inside the components; pass `getFavicon` only when the app has favicon URLs.
