import type { ChangeRequestKind } from "@shared/forgeKinds";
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
 * above the code block or HTML comment the body leaves open, whose lines stay
 * as they are.
 */
function placed(body: string, bounds: Bounds | undefined, log: string): string {
  if (!bounds) {
    if (!log) return body;
    const lines = body.split("\n");
    const open = opaqueLines(lines).open;
    if (open === undefined) return [body.replace(BLANK_END, ""), log].filter(Boolean).join("\n\n");
    const above = lines.slice(0, open).join("\n").replace(BLANK_END, "");
    return [above, log, lines.slice(open).join("\n")].filter(Boolean).join("\n\n");
  }
  if (log) return body.slice(0, bounds.first) + log + body.slice(bounds.end);
  return [
    body.slice(0, bounds.first).replace(BLANK_END, ""),
    body.slice(bounds.end).replace(BLANK_START, ""),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Where the Review log sits: its heading and the rounds right below it, each
 * a fold whose summary is a round's title, or on Bitbucket a section of
 * exactly the lines the app writes under one; or the heading alone, when
 * nothing stands under it before the next section. The log carries no
 * hidden lines (INF-7476) and every word in it is escaped, so anything else
 * after it, such as a person's own fold, ends it.
 */
function logBounds(body: string): Bounds | undefined {
  const lines = body.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const code = opaqueLines(lines).opaque;
  let found: Bounds | undefined;
  lines.forEach((line, index) => {
    if (line !== HEADING || code[index]) return;
    let last = index;
    for (let at = index + 1; at < lines.length; ) {
      while (lines[at] === "") at += 1;
      const end = foldEnd(lines, code, at) ?? sectionEnd(lines, at);
      if (end === undefined) break;
      last = end;
      at = end + 1;
    }
    if (last > index || nothingUnder(lines, index + 1))
      found = { first: starts[index] ?? 0, end: (starts[last] ?? 0) + (lines[last]?.length ?? 0) };
  });
  return found;
}

/** A divider such as `* * *` or `- - -`, which CommonMark reads before a list item. */
const THEMATIC_BREAK = /^\s*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/**
 * Which lines are opaque to the log, a fenced code block's or an HTML
 * comment's, and the line that opens one the body leaves open, or for a
 * fence in a list item the line that list starts at, so the log above it
 * leaves the item and its block together. A fence opens
 * after a list item's or quote's marker or at most three spaces past its list
 * item's words, and closes at a line of its own character at least as long,
 * indented at most three spaces past those words, or where its list item or
 * quote ends: a line indented less than the item's words, or one no longer
 * quoted. Each marker on a line starts an item, whose words start past it,
 * however far past them its fence is indented, and a line numbered past 1
 * right under a paragraph's line continues that paragraph, as CommonMark
 * starts a list inside one only at item 1. Indentation counts in columns, a
 * tab reaching the next multiple of four. A comment opens at a line that
 * starts, past at most three spaces, with `<!--` and closes at the first line
 * holding `-->`, that line included. CommonMark's fences within one list item
 * or quote and its comment blocks, not its whole reading.
 */
function opaqueLines(lines: readonly string[]): { opaque: boolean[]; open?: number } {
  let open:
    | ({ at: number } & ({ comment: true } | { marks: string; quoted: boolean; indent: number }))
    | undefined;
  const items: number[] = [];
  // The line the outermost list item the scan is inside starts at.
  let list = 0;
  // Where the words of the item holding the paragraph the previous line is in start.
  let paragraph: number | undefined;
  const opaque = lines.map((tabbed, at) => {
    const line = inColumns(tabbed);
    if (open && "comment" in open) {
      if (line.includes("-->")) open = undefined;
      return true;
    }
    const lead = (open?.quoted ? /^[\s>]*/ : /^\s*/).exec(line)?.[0].length ?? 0;
    if (open && line.trim() && (open.quoted ? !/^\s*>/.test(line) : lead < open.indent))
      open = undefined;
    if (open) {
      const close = /^(`{3,}|~{3,})\s*$/.exec(line.slice(lead))?.[1];
      if (close?.startsWith(open.marks) && (open.quoted || lead <= open.indent + 3))
        open = undefined;
      paragraph = undefined;
      return true;
    }
    if (line.trim()) while ((items.at(-1) ?? 0) > lead) items.pop();
    const markers = /^\s*(?:(?:[-+*]|\d{1,9}[.)]) {1,4})+(?=\S)/.exec(line)?.[0];
    const number = /^\s*(\d{1,9})[.)]/.exec(line)?.[1];
    const continues = paragraph !== undefined && lead >= paragraph && Number(number ?? 1) !== 1;
    const starts = markers !== undefined && !continues && !THEMATIC_BREAK.test(line);
    if (starts && items.length === 0) list = at;
    if (starts)
      for (const marker of markers.slice(lead).matchAll(/(?:[-+*]|\d{1,9}[.)]) {1,4}/g))
        items.push(lead + marker.index + marker[0].length);
    if (/^ {0,3}<!--/.test(line)) {
      if (!line.includes("-->")) open = { at, comment: true };
      paragraph = undefined;
      return true;
    }
    const container = items.at(-1) ?? 0;
    const fence = /^((?:\s*(?:>|(?:[-+*]|\d{1,9}[.)])\s))*\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    const [prefix = "", marks = "", rest = ""] = fence?.slice(1) ?? [];
    const quoted = prefix.includes(">");
    const words = /[-+*.)]\s/.test(prefix) ? prefix.length : container;
    if (
      !fence ||
      (marks[0] === "`" && rest.includes("`")) ||
      (!quoted && prefix.length - words > 3)
    ) {
      const text = line.trim() && !THEMATIC_BREAK.test(line) && !/^\s*#{1,6}(?:\s|$)/.test(line);
      if (!text) paragraph = undefined;
      else if (starts) paragraph = container;
      else paragraph ??= lead - container > 3 ? undefined : container;
      return false;
    }
    open = {
      at: !quoted && items.length > 0 ? list : at,
      marks,
      quoted,
      indent: quoted ? 0 : words,
    };
    paragraph = undefined;
    return true;
  });
  return { opaque, ...(open ? { open: open.at } : {}) };
}

/** `line` with each tab widened to the next multiple of four columns, as CommonMark reads indentation. */
function inColumns(line: string): string {
  let columns = "";
  for (const char of line) columns += char === "\t" ? " ".repeat(4 - (columns.length % 4)) : char;
  return columns;
}

function nothingUnder(lines: readonly string[], at: number): boolean {
  for (let line = at; line < lines.length && !/^#{1,2} /.test(lines[line] ?? ""); line += 1)
    if (lines[line]?.trim()) return false;
  return true;
}

/**
 * The line that closes the round's fold at `at`, past the folds and code
 * blocks inside it. A fold's tag counts only on a line an HTML block can
 * start, so one a sentence quotes is words.
 */
function foldEnd(
  lines: readonly string[],
  code: readonly boolean[],
  at: number,
): number | undefined {
  const summary = /^<summary>(.*)<\/summary>$/.exec(lines[at + 1] ?? "")?.[1];
  if (lines[at] !== "<details>" || !summary || !ROUND_TITLE.test(summary)) return undefined;
  let depth = 1;
  for (let end = at + 2; end < lines.length; end += 1) {
    const line = lines[end] ?? "";
    if (code[end] || !/^ {0,3}<\/?details(?:[\s>]|$)/.test(line)) continue;
    depth +=
      (line.match(/<details[\s>]/g)?.length ?? 0) - (line.match(/<\/details>/g)?.length ?? 0);
    if (depth === 0) return end;
  }
  return undefined;
}

function sectionEnd(lines: readonly string[], at: number): number | undefined {
  const heading = lines[at];
  if (!heading?.startsWith("### ") || !ROUND_TITLE.test(heading.slice(4))) return undefined;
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
