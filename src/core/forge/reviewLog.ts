import type { ChangeRequestKind } from "@shared/forgeKinds";
import { Tokenizer, type TokenizerCallbacks } from "htmlparser2";
import { parse, postprocess, preprocess } from "micromark";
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
  const spot = spotOf(body);
  const titles = roundTitles(rounds, format);
  const full = rounds.map((round, index) =>
    presentationFold(format, titles[index] ?? "", roundBody(round)),
  );
  const folded = titles.map((title) => presentationFold(format, title, FOLDED));
  const size = (text: string) => Array.from(text).length;
  // Each block adds its own characters and the blank line before it.
  let total =
    size(placed(body, spot, HEADING)) + full.reduce((sum, block) => sum + size(block) + 2, 0);
  for (let cut = 0; cut <= rounds.length; cut += 1) {
    if (total <= limit)
      return placed(
        body,
        spot,
        [HEADING, ...folded.slice(0, cut), ...full.slice(cut)].join("\n\n"),
      );
    total += size(folded[cut] ?? "") - size(full[cut] ?? "");
  }
  return placed(body, spot, "");
}

export function withoutReviewLog(body: string): string {
  body = body.replaceAll("\r\n", "\n");
  return placed(body, spotOf(body), "");
}

/**
 * `edit` applied to `body` without its Review log, which then goes back
 * below the edited words: an edit of the words around a story never reads
 * the log as some of them.
 */
export function besideReviewLog(body: string, edit: (words: string) => string): string {
  body = body.replaceAll("\r\n", "\n");
  const spot = spotOf(body);
  if (!spot.found) return edit(body);
  const words = edit(placed(body, spot, ""));
  const events = tokens(words);
  return placed(
    words,
    below(words, blocks(words, events), readHtml(words, events).unclosed),
    body.slice(spot.first, spot.end),
  );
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

/** `first` to `end` holds the found log; an unfound one goes at `first`. */
type Spot = { first: number; end: number; found: boolean };

/** Only whole blank lines part the log from a person's words, whose lines keep their spaces. */
const BLANK_END = /(?:^|\n)\s*$/;
const BLANK_START = /^\s*(?:\n|$)/;
/** Words that end the description or start with a blank line, which keeps a line below from joining the log's last block. */
const BLANK_BELOW = /^(?:$|\n[ \t]*(?:\n|$))/;

function placed(body: string, spot: Spot, log: string): string {
  if (spot.found && log) {
    const after = body.slice(spot.end);
    return body.slice(0, spot.first) + log + (BLANK_BELOW.test(after) ? "" : "\n") + after;
  }
  if (!spot.found && !log) return body;
  return [
    body.slice(0, spot.first).replace(BLANK_END, ""),
    log,
    body.slice(spot.end).replace(BLANK_START, ""),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function spotOf(body: string): Spot {
  const events = tokens(body);
  const tops = blocks(body, events);
  const html = readHtml(body, events);
  return logBounds(body, tops, html) ?? below(body, tops, html.unclosed);
}

/** `first` is a line, `start` and `end` offsets; `leaf` is the block itself or its container's last leaf. */
type Block = {
  type: string;
  first: number;
  start: number;
  end: number;
  level?: number;
  leaf?: { type: string; start: number; end: number; fences: number };
};

const CONTAINERS: ReadonlySet<string> = new Set([
  "blockQuote",
  "listOrdered",
  "listUnordered",
  "gfmFootnoteDefinition",
]);
const SPACING: ReadonlySet<string> = new Set(["lineEnding", "lineEndingBlank", "linePrefix"]);
const LEAVES: ReadonlySet<string> = new Set([
  "atxHeading",
  "setextHeading",
  "thematicBreak",
  "codeIndented",
  "codeFenced",
  "htmlFlow",
  "content",
  "gfmTable",
]);

type Events = ReturnType<typeof postprocess>;

function tokens(body: string): Events {
  return postprocess(
    parse({ extensions: [gfm()] })
      .document()
      .write(preprocess()(body, undefined, true)),
  );
}

function blocks(body: string, events: Events = tokens(body)): Block[] {
  const found: Block[] = [];
  const open: string[] = [];
  let top: Block | undefined;
  for (const [kind, token] of events) {
    if (kind === "exit") {
      open.pop();
      if (open.length > 0) continue;
      if (top) found.push({ ...top, end: token.end.offset });
      top = undefined;
      continue;
    }
    const parent = open.at(-1);
    open.push(token.type);
    if (!parent) {
      if (!SPACING.has(token.type))
        top = {
          type: token.type,
          first: token.start.line - 1,
          start: token.start.offset,
          end: 0,
        };
    } else if (top?.type === "atxHeading" && token.type === "atxHeadingSequence")
      top.level ??= token.end.offset - token.start.offset;
    else if (top?.type === "setextHeading" && token.type === "setextHeadingLineSequence")
      top.level = body[token.start.offset] === "=" ? 1 : 2;
    if (top && token.type === "codeFencedFence" && top.leaf) top.leaf.fences += 1;
    if (top && LEAVES.has(token.type) && (!parent || CONTAINERS.has(parent)))
      top.leaf = { type: token.type, start: token.start.offset, end: token.end.offset, fences: 0 };
  }
  return found;
}

/**
 * Where a log the description lacks goes: at its end, or above its last
 * block, its whole list, quote or footnote included, when that block ends in
 * a code block or HTML block left open to the end of the description: one
 * the log would land inside, or that a line a person adds at the end still
 * continues. A comment that nothing closes comes first: the log goes above
 * the top-level block holding `unclosed`, the offset just past its opening,
 * since the page GitHub renders hides everything after it.
 */
function below(body: string, tops: readonly Block[], unclosed: number | undefined): Spot {
  const last = tops.at(-1);
  const leaf = last?.leaf;
  const source = leaf ? body.slice(leaf.start, leaf.end) : "";
  const open =
    (leaf?.type === "codeFenced" && leaf.fences < 2) ||
    (leaf?.type === "htmlFlow" && (blocks(`${source}\n\nx`)[0]?.end ?? 0) > source.length);
  const hidden =
    unclosed === undefined
      ? undefined
      : tops.find((block) => block.start < unclosed && unclosed <= block.end);
  const from = hidden ?? (open ? last : undefined);
  const first = from ? body.lastIndexOf("\n", from.start - 1) + 1 : body.length;
  return { first, end: first, found: false };
}

/**
 * Where the Review log sits: its heading and the rounds right below it, each
 * a fold whose summary is a round's title, or on Bitbucket a section of
 * exactly the lines the app writes under one; or the heading alone, when
 * nothing stands under it before the next section. Its heading is a
 * top-level block no HTML comment hides, so one in a person's code block,
 * comment, list or quote stays theirs. The log carries no hidden lines (INF-7476) and every
 * word in it is escaped, so anything else after it, such as a person's own
 * fold, ends it.
 */
function logBounds(
  body: string,
  tops: readonly Block[],
  { folds, comments }: Html,
): Spot | undefined {
  const lines = body.split("\n");
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  let found: Spot | undefined;
  tops.forEach((block, index) => {
    if (lines[block.first] !== HEADING) return;
    if (comments.some(([start, end]) => start <= block.start && block.start <= end)) return;
    let last = block.first;
    for (let at = last + 1; at < lines.length; ) {
      while (lines[at] === "") at += 1;
      const end = foldEnd(lines, folds, at) ?? sectionEnd(lines, at);
      if (end === undefined) break;
      last = end;
      at = end + 1;
    }
    const under = tops[index + 1];
    if (last > block.first || !under || (under.level ?? 3) <= 2)
      found = {
        first: offsets[block.first] ?? 0,
        end: (offsets[last] ?? 0) + (lines[last]?.length ?? 0),
        found: true,
      };
  });
  return found;
}

const NO_HTML_EVENT = () => {};
const HTML_EVENTS: TokenizerCallbacks = {
  onattribdata: NO_HTML_EVENT,
  onattribentity: NO_HTML_EVENT,
  onattribend: NO_HTML_EVENT,
  onattribname: NO_HTML_EVENT,
  oncdata: NO_HTML_EVENT,
  onclosetag: NO_HTML_EVENT,
  oncomment: NO_HTML_EVENT,
  ondeclaration: NO_HTML_EVENT,
  onend: NO_HTML_EVENT,
  onopentagend: NO_HTML_EVENT,
  onopentagname: NO_HTML_EVENT,
  onprocessinginstruction: NO_HTML_EVENT,
  onselfclosingtag: NO_HTML_EVENT,
  ontext: NO_HTML_EVENT,
  ontextentity: NO_HTML_EVENT,
};

/**
 * The description's raw HTML read as a browser reads the page GitHub
 * renders: one HTML tokenizer takes it all in order, blocks and inline HTML
 * at any depth, so a comment one block opens hides the tags past a blank
 * line or a list's end until a later `-->` closes it, and a tag in code
 * counts for nothing.
 */
type Html = {
  /** By line, how many `<details>` tags open less those that close. */
  folds: ReadonlyMap<number, number>;
  /** Each comment's text, from just past its opening to its close or the end. */
  comments: readonly (readonly [number, number])[];
  /** Just past the opening of a comment that nothing closes. */
  unclosed?: number;
};

function readHtml(body: string, events: Events): Html {
  // Everything but the raw HTML reads as spaces, which open and close no
  // comment or tag, and keeps its line breaks, so offsets and lines stay the body's.
  let html = "";
  for (const [kind, token] of events)
    if (kind === "enter" && (token.type === "htmlFlowData" || token.type === "htmlText"))
      html +=
        body.slice(html.length, token.start.offset).replace(/[^\n]/g, " ") +
        body.slice(token.start.offset, token.end.offset);
  const net = new Map<number, number>();
  const count = (by: number) => (start: number, end: number) => {
    if (html.slice(start, end).toLowerCase() !== "details") return;
    const line = html.slice(0, start).match(/\n/g)?.length ?? 0;
    net.set(line, (net.get(line) ?? 0) + by);
  };
  let unclosed: number | undefined;
  const comments: [number, number][] = [];
  const tokenizer = new Tokenizer(
    {},
    {
      ...HTML_EVENTS,
      onopentagname: count(1),
      onclosetag: count(-1),
      // Only a comment the input ends inside reaches the input's end; a closed one ends at its `>`.
      oncomment: (start, end) => {
        comments.push([start, end]);
        if (end === html.length) unclosed = start;
      },
    },
  );
  tokenizer.write(html);
  tokenizer.end();
  return { folds: net, comments, unclosed };
}

/** The line that closes the round's fold at `at`, past the folds and code blocks inside it. */
function foldEnd(
  lines: readonly string[],
  folds: ReadonlyMap<number, number>,
  at: number,
): number | undefined {
  const summary = /^<summary>(.*)<\/summary>$/.exec(lines[at + 1] ?? "")?.[1];
  if (lines[at] !== "<details>" || !summary || !ROUND_TITLE.test(summary)) return undefined;
  let depth = 1;
  for (let end = at + 2; end < lines.length; end += 1) {
    depth += folds.get(end) ?? 0;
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
