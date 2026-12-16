import type { ChangeRequestKind } from "@shared/forgeKinds";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import {
  presentationFold,
  presentationHtmlText,
  presentationMarkdownText,
} from "./presentationText";

export type ReviewLogRound = {
  /** Only numbers the rounds; never written. */
  review: string;
  verdict: string;
  /** The round's typed findings that block (`findingsBlock`) and the rest; absent when the record kept none. */
  counts?: { blocking: number; nits: number };
  /** The reviewer's account of the round's findings, written for the log. */
  findings?: string;
  /** The builder's answer the host returned to the reviewer; `published` is its words for the log. */
  answer?: { published?: string };
};

// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const HEADING = "## Review log";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_FINDINGS = "No findings.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_ACCOUNT = "No public account of these findings.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NOT_RECORDED = "This round's findings were not recorded.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NOTHING_TO_ANSWER = "Nothing to answer.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_ANSWER = "No answer yet.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_PUBLIC_ANSWER = "No public answer.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const FOLDED = "Folded to fit the description: the full findings and answer are in the app.";
const ROUND_TITLE =
  /^(?:Round \d+|Review \d+, round \d+): [^\n]+ \((?:\d+ blocking, \d+ nits?|counts not recorded)\)$/;
const VERDICT_WORDS: Readonly<Record<string, string>> = {
  pass: "passed",
  // i18n-exempt: the Review log is read where the project lives, as a story's lines are
  findings: "changes requested",
  blocked: "blocked",
};

/**
 * `body` with its Review log written from `rounds`, in place of the one it
 * carries, else below it. The oldest rounds fold to their summary line while
 * the description would pass `limit` characters, and a log that cannot fit
 * folded is left out, as it is when the change has no round.
 */
export function withReviewLog(
  body: string,
  rounds: readonly ReviewLogRound[],
  format: ChangeRequestKind,
  limit: number,
): string {
  body = body.replaceAll("\r\n", "\n");
  if (rounds.length === 0) return withoutReviewLog(body);
  const bounds = logBounds(body);
  const titles = roundTitles(rounds, format);
  const full = rounds.map((round, index) =>
    presentationFold(format, titles[index] ?? "", roundBody(round)),
  );
  const folded = titles.map((title) => presentationFold(format, title, FOLDED));
  const size = (text: string) => Array.from(text).length;
  // Each block adds its own characters and the blank line before it.
  let total =
    size(placed(body, bounds, HEADING)) + full.reduce((sum, block) => sum + size(block) + 2, 0);
  for (let cut = 0; cut <= rounds.length; cut += 1) {
    if (total <= limit)
      return placed(
        body,
        bounds,
        [HEADING, ...folded.slice(0, cut), ...full.slice(cut)].join("\n\n"),
      );
    total += size(folded[cut] ?? "") - size(full[cut] ?? "");
  }
  return placed(body, bounds, "");
}

export function withoutReviewLog(body: string): string {
  body = body.replaceAll("\r\n", "\n");
  return placed(body, logBounds(body), "");
}

/**
 * `edit` applied to `body` without its Review log, which then goes back
 * below the edited words: an edit of the words around a story never reads
 * the log as some of them.
 */
export function besideReviewLog(body: string, edit: (words: string) => string): string {
  body = body.replaceAll("\r\n", "\n");
  const bounds = logBounds(body);
  if (!bounds) return edit(body);
  return placed(edit(placed(body, bounds, "")), undefined, body.slice(bounds.first, bounds.end));
}

function roundTitles(rounds: readonly ReviewLogRound[], format: ChangeRequestKind): string[] {
  const text = format === "bitbucket" ? presentationMarkdownText : presentationHtmlText;
  const reviews = [...new Set(rounds.map((round) => round.review))];
  const numbers = new Map<string, number>();
  return rounds.map((round) => {
    const number = (numbers.get(round.review) ?? 0) + 1;
    numbers.set(round.review, number);
    // i18n-exempt: the Review log is read where the project lives, as a story's lines are
    const name =
      reviews.length > 1
        ? `Review ${reviews.indexOf(round.review) + 1}, round ${number}`
        : `Round ${number}`;
    // i18n-exempt: the Review log is read where the project lives, as a story's lines are
    const counts = round.counts
      ? `${round.counts.blocking} blocking, ${round.counts.nits} ${round.counts.nits === 1 ? "nit" : "nits"}`
      : "counts not recorded";
    // i18n-exempt: the Review log is read where the project lives, as a story's lines are
    return `${name}: ${VERDICT_WORDS[round.verdict] ?? text(round.verdict)} (${counts})`;
  });
}

function roundBody(round: ReviewLogRound): string {
  const found = round.counts && round.counts.blocking + round.counts.nits > 0;
  const findings = round.counts ? (found ? NO_ACCOUNT : NO_FINDINGS) : NOT_RECORDED;
  return [
    "**Findings**",
    round.findings ? publicWords(round.findings) : findings,
    "**Response**",
    response(round, found),
  ].join("\n\n");
}

function response(round: ReviewLogRound, found: boolean | undefined): string {
  if (round.answer?.published) return publicWords(round.answer.published);
  if (round.answer) return NO_PUBLIC_ANSWER;
  if (round.verdict === "pass" || found === false) return NOTHING_TO_ANSWER;
  return NO_ANSWER;
}

/** An author's words as inert Markdown, each line kept by a hard break and blank lines dropped. */
function publicWords(words: string): string {
  return words
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map(presentationMarkdownText)
    .join("\\\n");
}

type Bounds = { first: number; end: number };

/** Only whole blank lines part the log from a person's words, whose lines keep their spaces. */
const BLANK_END = /(?:^|\n)\s*$/;
const BLANK_START = /^\s*(?:\n|$)/;

/**
 * `body` with `log` in place of the one `bounds` holds, else at its end, or
 * above its last block when that block leaves a code block open, whose lines
 * stay as they are.
 */
function placed(body: string, bounds: Bounds | undefined, log: string): string {
  if (!bounds) {
    if (!log) return body;
    const last = blocks(body).at(-1);
    if (!last || !leftOpen(last, body))
      return [body.replace(BLANK_END, ""), log].filter(Boolean).join("\n\n");
    const lines = body.split("\n");
    const above = lines.slice(0, lineOf(last)).join("\n").replace(BLANK_END, "");
    return [above, log, lines.slice(lineOf(last)).join("\n")].filter(Boolean).join("\n\n");
  }
  if (log) return body.slice(0, bounds.first) + log + body.slice(bounds.end);
  return [
    body.slice(0, bounds.first).replace(BLANK_END, ""),
    body.slice(bounds.end).replace(BLANK_START, ""),
  ]
    .filter(Boolean)
    .join("\n\n");
}

type Block = ReturnType<typeof fromMarkdown>["children"][number];
type Node = Block | Extract<Block, { type: "list" }>["children"][number];

/** The description's top-level blocks as GitHub's CommonMark reads them, tables and footnotes included. */
function blocks(body: string): Block[] {
  return fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }).children;
}

function lineOf(node: Node, edge: "start" | "end" = "start"): number {
  return (node.position?.[edge].line ?? 1) - 1;
}

const CONTAINERS: ReadonlySet<string> = new Set([
  "list",
  "listItem",
  "blockquote",
  "footnoteDefinition",
]);

/**
 * Whether `block`, the description's last, ends in a code block or HTML block
 * left open to the end of the description, itself or as the last block of a
 * list, quote or footnote: one the log would land inside, or that a line a
 * person adds at the end still continues.
 */
function leftOpen(block: Block, body: string): boolean {
  let node: Node = block;
  let quoted = false;
  while (CONTAINERS.has(node.type) && "children" in node) {
    const last = node.children.at(-1);
    if (!last) return false;
    quoted ||= node.type === "blockquote";
    node = last;
  }
  const source = body.slice(node.position?.start.offset, node.position?.end.offset);
  if (node.type === "html")
    return (blocks(`${source}\n\nx`)[0]?.position?.end.offset ?? 0) > source.length;
  if (node.type !== "code") return false;
  const lines = source.split("\n");
  const fence = /^\s*(`{3,}|~{3,})/.exec(lines[0] ?? "")?.[1];
  if (!fence) return false;
  const close = (lines.at(-1) ?? "").replace(quoted ? /^[\s>]*/ : /^\s*/, "");
  return lines.length === 1 || !/^(`{3,}|~{3,})[ \t]*$/.test(close) || !close.startsWith(fence);
}

/** The description's lines, the lines its top-level blocks start on, and which lines lie in a top-level block of HTML tags. */
type Reading = {
  lines: readonly string[];
  starts: ReadonlySet<number>;
  tags: readonly boolean[];
};

/**
 * Where the Review log sits: its heading and the rounds right below it, each
 * a fold whose summary is a round's title, or on Bitbucket a section of
 * exactly the lines the app writes under one; or the heading alone, when
 * nothing stands under it before the next section. Each is a top-level
 * block, so none is read inside a person's code block, HTML comment, list or
 * quote. The log carries no hidden lines (INF-7476) and every word in it is
 * escaped, so anything else after it, such as a person's own fold, ends it.
 */
function logBounds(body: string): Bounds | undefined {
  const lines = body.split("\n");
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const tops = blocks(body);
  const tags = lines.map(() => false);
  for (const node of tops)
    if (node.type === "html" && /^ {0,3}<\/?[A-Za-z]/.test(node.value))
      tags.fill(true, lineOf(node), lineOf(node, "end") + 1);
  const reading = { lines, starts: new Set(tops.map((node) => lineOf(node))), tags };
  let found: Bounds | undefined;
  tops.forEach((node, index) => {
    const line = lineOf(node);
    if (lines[line] !== HEADING) return;
    let last = line;
    for (let at = line + 1; at < lines.length; ) {
      while (lines[at] === "") at += 1;
      const end = foldEnd(reading, at) ?? sectionEnd(reading, at);
      if (end === undefined) break;
      last = end;
      at = end + 1;
    }
    const under = tops[index + 1];
    if (last > line || !under || (under.type === "heading" && under.depth <= 2))
      found = { first: offsets[line] ?? 0, end: (offsets[last] ?? 0) + (lines[last]?.length ?? 0) };
  });
  return found;
}

/**
 * The line that closes the round's fold at `at`, past the folds and code
 * blocks inside it. A fold's tag counts only on a line of a block of HTML
 * tags, so one a sentence quotes is words.
 */
function foldEnd({ lines, starts, tags }: Reading, at: number): number | undefined {
  const summary = /^<summary>(.*)<\/summary>$/.exec(lines[at + 1] ?? "")?.[1];
  if (!starts.has(at) || lines[at] !== "<details>") return undefined;
  if (!summary || !ROUND_TITLE.test(summary)) return undefined;
  let depth = 1;
  for (let end = at + 2; end < lines.length; end += 1) {
    const line = lines[end] ?? "";
    if (!tags[end] || !/^ {0,3}<\/?details(?:[\s>]|$)/.test(line)) continue;
    depth +=
      (line.match(/<details[\s>]/g)?.length ?? 0) - (line.match(/<\/details>/g)?.length ?? 0);
    if (depth === 0) return end;
  }
  return undefined;
}

function sectionEnd({ lines, starts }: Reading, at: number): number | undefined {
  const heading = lines[at];
  if (!starts.has(at) || !heading?.startsWith("### ") || !ROUND_TITLE.test(heading.slice(4)))
    return undefined;
  if (lines[at + 1] !== "") return undefined;
  if (lines[at + 2] === FOLDED) return at + 2;
  if (lines[at + 2] !== "**Findings**" || lines[at + 3] !== "") return undefined;
  const findings = wordsEnd(lines, at + 4);
  if (findings === undefined) return undefined;
  if (lines[findings + 1] !== "" || lines[findings + 2] !== "**Response**") return undefined;
  if (lines[findings + 3] !== "") return undefined;
  return wordsEnd(lines, findings + 4);
}

/** The last line of the words at `at`, whose lines but the last end in a hard break. */
function wordsEnd(lines: readonly string[], at: number): number | undefined {
  if (!lines[at]) return undefined;
  let end = at;
  while (/(^|[^\\])(\\\\)*\\$/.test(lines[end] ?? "") && lines[end + 1]) end += 1;
  return end;
}
