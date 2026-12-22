import type { ReviewFinding } from "@shared/rigor";
import { describe, expect, it, vi } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgeChange, readPresentationRegion } from "../forge";
import { seedTask } from "../tasks/seedTask";

const F1: ReviewFinding = {
  id: "F1",
  severity: "error",
  text: "The flush is never awaited",
  action: "auto-fix",
};
const F2: ReviewFinding = {
  id: "F2",
  severity: "info",
  text: "A name reads oddly",
  action: "auto-fix",
};

const ACCOUNT = "The flush was never awaited, and a name reads oddly.";
const ROUND_ONE = [
  "<details>",
  "<summary>Round 1: changes requested (1 blocking, 1 nit)</summary>",
  "",
  "**Findings**",
  "",
  "The flush was never awaited, and a name reads oddly\\.",
  "",
  "**Response**",
  "",
  "No answer yet.",
  "",
  "</details>",
].join("\n");
const ANSWER = "F1: awaited the flush in 1cca114.";
const PUBLIC_ANSWER = "Awaited the flush.";
const ROUND_TWO = [
  "<details>",
  "<summary>Round 2: passed (0 blocking, 0 nits)</summary>",
  "",
  "**Findings**",
  "",
  "No findings.",
  "",
  "**Response**",
  "",
  "Nothing to answer.",
  "",
  "</details>",
].join("\n");

type At = Awaited<ReturnType<typeof arrange>>;

function reviewed(at: At, id = "review") {
  seedTask(at.tasks, {
    id,
    title: "Review: Show the change",
    status: "idle",
    parentId: TASK,
    shape: { kind: "review", kind_source: "host:review", basis: TASK },
  });
  const reviews: ReturnType<typeof noSurfaceProof>["reviews"] = [];
  return {
    round(verdict: "findings" | "pass", findings: ReviewFinding[], published?: string) {
      // Each round reads its own version, whose typed review is that round's.
      const head = String(reviews.length + 1).padEnd(40, "0");
      const [typed] = noSurfaceProof(head, id).reviews;
      if (!typed) throw new Error("the fixture's review is missing");
      reviews.push({
        ...typed,
        revision: reviews.length + 1,
        code: verdict === "pass" ? "clear" : "findings",
        findings,
        ...(published ? { published } : {}),
        at: 0,
      });
      seedDelivery(at.tasks, TASK, {
        liveValidation: {
          ...noSurfaceProof(HEAD, id),
          reviews: [
            ...(at.tasks.get(TASK)?.delivery?.liveValidation?.reviews ?? []).filter(
              (kept) => kept.reviewer !== id,
            ),
            ...reviews,
          ],
        },
      });
      seedDelivery(
        at.tasks,
        TASK,
        { reviewVerdict: verdict, reviewSha: head },
        { kind: "review", text: `review ${verdict}`, data: { reviewTaskId: id } },
      );
    },
    answer(words: string, published?: string) {
      const lead = `Host handoff from ${TASK} at ${HEAD}: `;
      at.tasks.turns.recordSteer(id, {
        text: `${lead}${words}\nRead the builder's changed head.`,
        actor: "supervisor",
        outcome: "delivered",
        via: "tool",
        decision: null,
        cardId: null,
        inboxId: null,
        handoff: {
          stage: "reread",
          head: HEAD,
          from: TASK,
          answer: { from: lead.length, to: lead.length + words.length },
          ...(published ? { published } : {}),
        },
      });
    },
  };
}

/** Holds the forge's next description write until the returned call releases it. */
function holdNextWrite(at: At): () => void {
  const write = at.update.getMockImplementation();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  at.update.mockImplementationOnce(async (...args) => {
    await held;
    await write?.(...args);
  });
  return release;
}

const story = (at: At) => at.tasks.delivery.changePresentation(TASK)?.published?.region ?? "";
const opened = (at: At): ForgeChange => {
  if (!at.change) throw new Error("the publication opened no change");
  return at.change;
};
const body = (at: At) => opened(at).body ?? "";

describe("the Review log a reviewed task's pull request keeps", () => {
  it("ends a story's first publication with the rounds recorded before it", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2], ACCOUNT);
    await at.prepare();
    await at.publish();
    expect(body(at)).toBe(`Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("rewrites only the log after a round, keeping a person's words and the story byte for byte", async () => {
    const at = await arrange();
    const review = reviewed(at);
    review.round("findings", [F1, F2], ACCOUNT);
    await at.prepare();
    await at.publish();
    const published = at.tasks.delivery.changePresentation(TASK)?.published;
    at.change = { ...opened(at), body: `${body(at)}\n\nA person's closing note.` };
    review.answer(ANSWER, PUBLIC_ANSWER);
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE.replace("No answer yet.", "Awaited the flush\\.")}\n\n${ROUND_TWO}\n\nA person's closing note.`,
    );
    expect(readPresentationRegion(body(at), TASK, [published?.region])).toBe(published?.region);
    expect(at.tasks.delivery.changePresentation(TASK)?.published).toEqual(published);
    const sent = at.update.mock.calls.length;
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(at.update).toHaveBeenCalledTimes(sent);
  });

  it("writes the rounds recorded since when the host republishes the story at a pushed version", async () => {
    const at = await arrange();
    const review = reviewed(at);
    review.round("findings", [F1, F2], ACCOUNT);
    await at.prepare();
    const change = await at.publish();
    review.round("pass", []);
    const pushed = "c40687d8d4f738056e62db6ab98b90f7f7d17497";
    at.change = { ...change, headSha: pushed };
    at.setHead(pushed);
    expect(await at.service.atPushedVersion(TASK, 1, at.change, at.forge)).toBe(2);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}\n\n${ROUND_TWO}`,
    );
  });

  it("publishes only the words the reviewer and the builder wrote for it, and names no task", async () => {
    const at = await arrange();
    const first = reviewed(at);
    const second = reviewed(at, "second-review");
    const keys = ["review", "second-review", TASK].map((id) => at.tasks.get(id)?.key ?? "");
    const local = "/home/example/private-work";
    const PRIVATE = "PRIVATEREPORTSENTINEL";
    first.round("findings", [
      { ...F1, text: `The flush is never awaited; see ${local}/flush.log ${PRIVATE}` },
    ]);
    first.answer(
      `F1: fixed ${PRIVATE}, the log is at ${local}/after.log for ${keys[2]}.`,
      PUBLIC_ANSWER,
    );
    second.round("pass", [{ ...F2, text: `Reads oddly beside ${keys[0]}` }], ACCOUNT);
    await at.prepare();
    await at.publish();
    expect(body(at)).not.toContain(PRIVATE);
    expect(body(at)).not.toContain(local);
    for (const key of keys) {
      expect(key).toMatch(/\w/);
      expect(body(at)).not.toContain(key);
    }
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${[
        "<details>",
        "<summary>Review 1, round 1: changes requested (1 blocking, 0 nits)</summary>",
        "",
        "**Findings**",
        "",
        "No public account of these findings.",
        "",
        "**Response**",
        "",
        "Awaited the flush\\.",
        "",
        "</details>",
        "",
        "<details>",
        "<summary>Review 2, round 1: passed (0 blocking, 1 nit)</summary>",
        "",
        "**Findings**",
        "",
        "The flush was never awaited, and a name reads oddly\\.",
        "",
        "**Response**",
        "",
        "Nothing to answer.",
        "",
        "</details>",
      ].join("\n")}`,
    );
  });

  it("writes the builder's answer returned while the round's write was still on its way", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const sent = at.update.mock.calls.length;
    const release = holdNextWrite(at);
    review.round("findings", [F1, F2], ACCOUNT);
    const round = at.service.refreshReviewLog(TASK, at.forge);
    await vi.waitFor(() => expect(at.update).toHaveBeenCalledTimes(sent + 1));
    review.answer(ANSWER, PUBLIC_ANSWER);
    const answer = at.service.refreshReviewLog(TASK, at.forge);
    release();
    await Promise.all([round, answer]);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE.replace("No answer yet.", "Awaited the flush\\.")}`,
    );
    expect(at.update).toHaveBeenCalledTimes(sent + 2);
  });

  it("writes once more for all the rewrites asked for while one is on its way", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const sent = at.update.mock.calls.length;
    const release = holdNextWrite(at);
    const reads = vi.spyOn(at.forge, "changeFor");
    review.round("findings", [F1, F2], ACCOUNT);
    const first = at.service.refreshReviewLog(TASK, at.forge);
    await vi.waitFor(() => expect(at.update).toHaveBeenCalledTimes(sent + 1));
    review.answer(ANSWER, PUBLIC_ANSWER);
    const later = [at.service.refreshReviewLog(TASK, at.forge)];
    review.round("pass", []);
    later.push(
      at.service.refreshReviewLog(TASK, at.forge),
      at.service.refreshReviewLog(TASK, at.forge),
    );
    release();
    await Promise.all([first, ...later]);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE.replace("No answer yet.", "Awaited the flush\\.")}\n\n${ROUND_TWO}`,
    );
    expect(at.update).toHaveBeenCalledTimes(sent + 2);
  });

  it("waits for a story's publication on its way and then writes the round recorded meanwhile", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const release = holdNextWrite(at);
    const sent = at.update.mock.calls.length;
    const publication = at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    await vi.waitFor(() => expect(at.update).toHaveBeenCalledTimes(sent + 1));
    review.round("findings", [F1, F2], ACCOUNT);
    const round = at.service.refreshReviewLog(TASK, at.forge);
    release();
    await Promise.all([publication, round]);
    expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("publishes a story asked for while a round's write is on its way once that write ends", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const sent = at.update.mock.calls.length;
    const release = holdNextWrite(at);
    review.round("findings", [F1, F2], ACCOUNT);
    const round = at.service.refreshReviewLog(TASK, at.forge);
    await vi.waitFor(() => expect(at.update).toHaveBeenCalledTimes(sent + 1));
    const publication = at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    release();
    await Promise.all([round, publication]);
    expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("adds the first words around a story that gained a log, which an around edit never reads", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    at.change = { ...opened(at), body: story(at) };
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(`${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
    await at.publish(1, undefined, { from: "", to: "Closes #12" });
    expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it("leaves a Review log heading inside a code block to the example it belongs to", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const template = [
      "````markdown",
      "## Review log",
      "",
      "## Verification",
      "````",
      "",
      "~~~",
      "## Review log",
      "~~~",
    ].join("\n");
    at.change = {
      ...opened(at),
      body: `Our template:\n\n${template}\n\n${story(at)}`,
    };
    await at.publish(1, undefined, { from: "Our template:", to: "The template we use:" });
    expect(body(at)).toBe(`The template we use:\n\n${template}\n\n${story(at)}`);
    review.round("findings", [F1, F2], ACCOUNT);
    await at.publish(1, undefined, { from: "The template we use:", to: "Our template:" });
    expect(body(at)).toBe(
      `Our template:\n\n${template}\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`,
    );
  });

  it("keeps a template's HTML comment byte for byte and writes a visible log after it", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const comment = "<!-- Our template:\n## Review log\n\n## Verification\n-->";
    at.change = { ...opened(at), body: `${comment}\n\n${body(at)}` };
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `${comment}\n\nCloses #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`,
    );
    expect(body(at).indexOf("\n## Review log\n\n<details>")).toBeGreaterThan(
      body(at).indexOf("-->"),
    );
  });

  it("keeps a template whose closed HTML comment hides a Review log heading and writes the first log after it", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const template = [
      "<div>",
      "<!--",
      "",
      "## Review log",
      "",
      "## QA notes",
      "",
      "<p>Draft verification steps</p>",
      "-->",
      "</div>",
    ].join("\n");
    at.change = { ...opened(at), body: `${body(at)}\n\n${template}` };
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n${template}\n\n## Review log\n\n${ROUND_ONE}`,
    );
  });

  it("fills an empty Review log heading a setext heading follows on the next line, keeping that heading", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const notes = "Release notes\n-------------\n\nThe new build is ready.";
    at.change = { ...opened(at), body: `${body(at)}\n\n## Review log\n${notes}` };
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}\n\n${notes}`,
    );
  });

  it("writes one log above a code block the description leaves open, however often it is written", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    const open = "```markdown\n## Review log\n\nAn example left open.";
    at.change = { ...opened(at), body: `${body(at)}\n\n${open}` };
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    const once = `Closes #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`;
    expect(body(at)).toBe(`${once}\n\n${open}`);
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(`${once}\n\n${ROUND_TWO}\n\n${open}`);
    expect(
      body(at)
        .slice(0, -open.length)
        .match(/^## Review log$/gm),
    ).toHaveLength(1);
  });

  it.each([
    [
      "a fold of their own",
      [
        "1. **F1** - the fixture is missing",
        "",
        "<details><summary>Build output</summary>",
        "",
        "```",
        "error: fixture not found",
        "```",
        "",
        "</details>",
      ],
    ],
    ["a closing fold tag quoted in a sentence", ["The template lacks a closing `</details>` tag."]],
    [
      "a closing fold tag inside an HTML comment",
      ["<div>", "<!--", "</details>", "-->", "Build finished.", "</div>"],
    ],
    [
      "a closing fold tag inside an HTML comment a blank line runs through",
      ["<div>", "<!--", "", "</details>", "-->", "Build finished.", "</div>"],
    ],
    [
      "a closing fold tag inside an HTML comment a list item opens",
      ["- <!--", "", "</details>", "-->", "Build finished."],
    ],
  ])(
    "keeps a forge round whose findings hold %s together through an around edit",
    async (_, findings) => {
      const at = await arrange();
      await at.prepare();
      await at.publish();
      const byForge = [
        "## Review log",
        "",
        "<details>",
        "<summary>Round 1: changes requested (1 blocking, 0 nits)</summary>",
        "",
        "**Findings**",
        "",
        ...findings,
        "",
        "**Response**",
        "",
        "Fixed it.",
        "",
        "</details>",
      ].join("\n");
      at.change = { ...opened(at), body: `${story(at)}\n\n${byForge}` };
      await at.publish(1, undefined, { from: "", to: "Closes #12" });
      expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n${byForge}`);
    },
  );

  it("renames a person's Review log section whose quote holds a heading through an around edit", async () => {
    const at = await arrange();
    await at.prepare();
    await at.publish();
    const quote = "> ## QA handoff\n> Reviewed on a fresh install.";
    at.change = { ...opened(at), body: `${story(at)}\n\n## Review log\n\n${quote}` };
    await at.publish(1, undefined, { from: "## Review log", to: "## Manual review notes" });
    expect(body(at)).toBe(`${story(at)}\n\n## Manual review notes\n\n${quote}`);
  });

  it("keeps one log below a list item that opens with a code block, published again and again", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2], ACCOUNT);
    await at.prepare();
    await at.publish();
    const item = [
      "- ```markdown",
      "  ## Review log",
      "",
      "  <details>",
      "  <summary>Round 1: passed (0 blocking, 0 nits)</summary>",
      "  </details>",
      "  ```",
    ].join("\n");
    at.change = { ...opened(at), body: `${item}\n\n${body(at)}` };
    const once = `${item}\n\nCloses #24\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}`;
    await at.publish();
    expect(body(at)).toBe(once);
    await at.publish();
    expect(body(at)).toBe(once);
  });

  it("keeps the verdict of a round recorded before findings were typed and says its counts were not recorded", async () => {
    const at = await arrange();
    const review = reviewed(at);
    seedDelivery(
      at.tasks,
      TASK,
      { reviewVerdict: "findings", reviewSha: HEAD },
      { kind: "review", text: "review findings", data: { reviewTaskId: "review" } },
    );
    await at.prepare();
    await at.publish();
    const unrecorded = [
      "<details>",
      "<summary>Round 1: changes requested (counts not recorded)</summary>",
      "",
      "**Findings**",
      "",
      "This round's findings were not recorded.",
      "",
      "**Response**",
      "",
      "No answer yet.",
      "",
      "</details>",
    ].join("\n");
    expect(body(at)).toBe(`Closes #24\n\n${story(at)}\n\n## Review log\n\n${unrecorded}`);
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `Closes #24\n\n${story(at)}\n\n## Review log\n\n${unrecorded}\n\n${ROUND_TWO}`,
    );
  });

  it("writes nothing on a pull request before its story is published there", async () => {
    const at = await arrange();
    reviewed(at).round("findings", [F1, F2], ACCOUNT);
    at.change = {
      branch: BRANCH,
      title: "Show the change",
      body: "Closes #24",
      headSha: HEAD,
      number: 1,
      url: "https://github.com/example-studio/evidence-sample/pull/1",
    };
    await at.service.refreshReviewLog(TASK, at.forge);
    await at.prepare();
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(at.update).not.toHaveBeenCalled();
    expect(body(at)).toBe("Closes #24");
  });

  it("leaves the log out of the words the squash carries", async () => {
    const at = await arrange();
    const review = reviewed(at);
    review.round("findings", [F1, F2], ACCOUNT);
    await at.prepare();
    const change = await at.publish();
    const squash = (await at.service.assertPublished(TASK, change, at.forge, 1)).squashMessage;
    review.answer(ANSWER, "BREAKING CHANGE: the old reader is gone.");
    review.round("pass", []);
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toContain("BREAKING CHANGE: the old reader is gone\\.");
    expect((await at.service.assertPublished(TASK, opened(at), at.forge, 1)).squashMessage).toBe(
      squash,
    );
  });

  it("keeps an indented code block after the log byte for byte through a footer edit", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    const code = "    Run with --dry-run\n    to see the plan.";
    at.change = { ...opened(at), body: `${body(at)}\n\n${code}` };
    await at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n${code}\n\n## Review log\n\n${ROUND_ONE}`);
  });

  it.each([
    ["a divider", "* * *\n\n  ```sh\nnpm test\n  ```"],
    [
      "a paragraph's line numbered past one",
      "Continue with step\n2. Run tests.\n\n   ```sh\nnpm test\n   ```",
    ],
    ["a list item, indented with a tab", "- Run tests:\n\n  ```sh\n\tnpm test\n  ```"],
    ["a list item, indented past a tab", "- Run tests:\n\n   \t```sh\n  npm test\n  ```"],
    ["a list item inside another", "- - Run tests:\n\n    ```sh\n    npm test\n      ```"],
    [
      "a heading, with a list item and a fence inside it,",
      "### Markdown example\n\n    Copy this:\n    - Run tests\n\n       ```sh\n      npm test",
    ],
  ])("keeps a code block under %s whole through a footer edit", async (_, example) => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    at.change = { ...opened(at), body: `${body(at)}\n\n${example}` };
    await at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    expect(body(at)).toBe(
      `Closes #12\n\n${story(at)}\n\n${example}\n\n## Review log\n\n${ROUND_ONE}`,
    );
  });

  it("writes the log above a numbered list whose last item leaves a code block open through a footer edit", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    const list =
      "1. Windows:\n\n   ```ps1\n   winget install\n   ```\n\n1. Linux:\n\n   ```sh\n   apt install";
    at.change = { ...opened(at), body: `${body(at)}\n\n${list}` };
    await at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    expect(body(at)).toBe(`Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}\n\n${list}`);
  });

  it("writes one log above a code block whose last line, indented as code, leaves it open through a footer edit", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    const example = "```markdown\nExample from the README:\n    ```";
    at.change = { ...opened(at), body: `${body(at)}\n\n${example}` };
    await at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    expect(body(at)).toBe(
      `Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}\n\n${example}`,
    );
  });

  it("writes one visible log above a block whose HTML comment is left open through a footer edit and a refresh", async () => {
    const at = await arrange();
    const review = reviewed(at);
    await at.prepare();
    await at.publish();
    review.round("findings", [F1, F2], ACCOUNT);
    await at.service.refreshReviewLog(TASK, at.forge);
    const notes = "<div>\n<!--\n\nNotes on install";
    at.change = { ...opened(at), body: `${body(at)}\n\n${notes}` };
    await at.publish(1, undefined, { from: "Closes #24", to: "Closes #12" });
    await at.service.refreshReviewLog(TASK, at.forge);
    expect(body(at)).toBe(
      `Closes #12\n\n${story(at)}\n\n## Review log\n\n${ROUND_ONE}\n\n${notes}`,
    );
  });
});
