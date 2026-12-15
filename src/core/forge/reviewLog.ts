import type { ChangeRequestKind } from "@shared/forgeKinds";
import {
  presentationFold,
  presentationHtmlText,
  presentationMarkdownText,
} from "./presentationText";

/** One review round as a pull request's Review log shows it (docs/forge.md, "The Review log"). */
export type ReviewLogRound = {
  /** The review task's key or id. */
  review: string;
  verdict: string;
  /** The round's typed findings, one rendered line each. */
  findings: readonly string[];
  /** How many of `findings` block (`findingsBlock`); the rest are nits. */
  blocking: number;
  /** The builder's answer the host returned to the reviewer for this round. */
  answer?: string;
};

// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const HEADING = "## Review log";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_FINDINGS = "No findings.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const NO_ANSWER = "No answer yet.";
// i18n-exempt: the Review log is read where the project lives, as a story's lines are
const FOLDED = "Folded to fit the description: the full findings and answer are in the app.";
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
 * folded is left out. No round leaves the description as it is, so a log a
 * person wrote stays until the app has a round to write.
 */
export function withReviewLog(
  body: string,
  rounds: readonly ReviewLogRound[],
  format: ChangeRequestKind,
  limit: number,
): string {
  body = body.replaceAll("\r\n", "\n");
  if (rounds.length === 0) return body;
  for (let folded = 0; folded <= rounds.length; folded += 1) {
    const next = placed(body, logMarkdown(rounds, format, folded));
    if (Array.from(next).length <= limit) return next;
  }
  return placed(body, "");
}

/** `body` without its Review log: the words a squash may carry. */
export function withoutReviewLog(body: string): string {
  return placed(body.replaceAll("\r\n", "\n"), "");
}

function logMarkdown(
  rounds: readonly ReviewLogRound[],
  format: ChangeRequestKind,
  folded: number,
): string {
  const text = format === "bitbucket" ? presentationMarkdownText : presentationHtmlText;
  const several = new Set(rounds.map((round) => round.review)).size > 1;
  const numbers = new Map<string, number>();
  const blocks = rounds.map((round, index) => {
    const number = (numbers.get(round.review) ?? 0) + 1;
    numbers.set(round.review, number);
    const nits = round.findings.length - round.blocking;
    // i18n-exempt: the Review log is read where the project lives, as a story's lines are
    const title = `Round ${number}${several ? `, ${text(round.review)}` : ""}: ${VERDICT_WORDS[round.verdict] ?? text(round.verdict)} (${round.blocking} blocking, ${nits} ${nits === 1 ? "nit" : "nits"})`;
    const answered = round.findings.length > 0 || round.answer !== undefined;
    const body =
      index < folded
        ? FOLDED
        : [
            "**Findings**",
            round.findings.length > 0
              ? round.findings.map((line) => `- ${presentationMarkdownText(line)}`).join("\n")
              : NO_FINDINGS,
            ...(answered
              ? [
                  "**Response**",
                  round.answer === undefined ? NO_ANSWER : presentationMarkdownText(round.answer),
                ]
              : []),
          ].join("\n\n");
    return presentationFold(format, title, body);
  });
  return [HEADING, ...blocks].join("\n\n");
}

function placed(body: string, log: string): string {
  const bounds = logBounds(body);
  if (!bounds) return log ? [body.trimEnd(), log].filter(Boolean).join("\n\n") : body;
  if (log) return body.slice(0, bounds.first) + log + body.slice(bounds.end);
  return [body.slice(0, bounds.first).trimEnd(), body.slice(bounds.end).trimStart()]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Where the Review log sits: its heading and the rounds right below it,
 * each a fold, or on Bitbucket a section of exactly the lines the app
 * writes. The log carries no hidden lines (INF-7476), and every word in it
 * is escaped, so a line a person wrote after it ends it.
 */
function logBounds(body: string): { first: number; end: number } | undefined {
  const lines = body.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  let found: { first: number; end: number } | undefined;
  lines.forEach((line, index) => {
    if (line !== HEADING) return;
    let last: number | undefined;
    for (let at = index + 1; lines[at] === ""; ) {
      const end = foldEnd(lines, at + 1) ?? sectionEnd(lines, at + 1);
      if (end === undefined) break;
      last = end;
      at = end + 1;
    }
    if (last !== undefined)
      found = { first: starts[index] ?? 0, end: (starts[last] ?? 0) + (lines[last]?.length ?? 0) };
  });
  return found;
}

function foldEnd(lines: readonly string[], at: number): number | undefined {
  if (lines[at] !== "<details>") return undefined;
  const end = lines.indexOf("</details>", at + 1);
  return end < 0 ? undefined : end;
}

function sectionEnd(lines: readonly string[], at: number): number | undefined {
  // i18n-exempt: the heading the app writes for a round on Bitbucket, read back and never shown
  if (!lines[at]?.startsWith("### Round ") || lines[at + 1] !== "") return undefined;
  if (lines[at + 2] === FOLDED) return at + 2;
  if (lines[at + 2] !== "**Findings**" || lines[at + 3] !== "") return undefined;
  let end = at + 4;
  if (lines[end] !== NO_FINDINGS) {
    if (!lines[end]?.startsWith("- ")) return undefined;
    while (lines[end + 1]?.startsWith("- ")) end += 1;
  }
  return lines[end + 1] === "" &&
    lines[end + 2] === "**Response**" &&
    lines[end + 3] === "" &&
    lines[end + 4]
    ? end + 4
    : end;
}
