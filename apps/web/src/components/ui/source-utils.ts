// Source: ui.harlew.com
// Component: source-utils
// Version: 0.12.0

import type { SourceDocumentUIPart, SourceUrlUIPart } from "ai";

export type SourcePart = SourceUrlUIPart | SourceDocumentUIPart;

export interface CitationSource {
  /** 1-based position in the message's sources. */
  index: number;
  title: string;
  domain?: string;
  url?: string;
  mediaType?: string;
}

export function isUrlSource(part: SourcePart): part is SourceUrlUIPart {
  return part.type === "source-url";
}

export function sourceDomain(part: SourcePart): string | undefined {
  if (!isUrlSource(part)) return undefined;
  try {
    return new URL(part.url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

export function sourceTitle(part: SourcePart): string {
  if (part.title) return part.title;
  if (isUrlSource(part)) return sourceDomain(part) ?? part.url;
  return part.filename ?? part.title;
}

export function toCitationSources(parts: SourcePart[]): CitationSource[] {
  return parts.map((part, index) => ({
    index: index + 1,
    title: sourceTitle(part),
    domain: sourceDomain(part),
    url: isUrlSource(part) ? part.url : undefined,
    mediaType: isUrlSource(part) ? undefined : part.mediaType,
  }));
}

/** A stable key for a source part. */
export function sourceKey(part: SourcePart, index: number): string {
  return part.sourceId || `${part.type}-${index}`;
}

/** The word for a number of sources: “1 source”, “4 sources”. */
export function sourceCount(count: number): string {
  return `${count} ${count === 1 ? "source" : "sources"}`;
}
