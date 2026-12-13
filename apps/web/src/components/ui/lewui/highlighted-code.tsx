// Source: ui.harlew.com
// Component: highlighted-code
// Version: 0.12.0

import type { HighlightLine } from "@/lib/lewui/syntax";

// One highlighted line: a span per coloured run, plain text between.
export function HighlightedTokens({ tokens }: { tokens: HighlightLine }) {
  return (
    <>
      {tokens.map((token, index) =>
        token.color ? (
          <span key={index} style={{ color: token.color }}>
            {token.content}
          </span>
        ) : (
          token.content
        ),
      )}
    </>
  );
}
