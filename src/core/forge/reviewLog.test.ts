import { describe, expect, it } from "vitest";
import { messageWithoutPresentation } from "./presentation";
import { besideReviewLog, type ReviewLogRound, withoutReviewLog, withReviewLog } from "./reviewLog";

const fix: ReviewLogRound = {
  review: "review",
  verdict: "findings",
  counts: { blocking: 1, nits: 1 },
  findings: "The flush was never awaited.\nA name reads oddly.",
  answer: { published: "Awaited the flush." },
};
const held: ReviewLogRound = {
  review: "review",
  verdict: "blocked",
  counts: { blocking: 1, nits: 0 },
};
const passed: ReviewLogRound = {
  review: "review",
  verdict: "pass",
  counts: { blocking: 0, nits: 0 },
};

const FIX_BLOCK = [
  "<details>",
  "<summary>Round 1: changes requested (1 blocking, 1 nit)</summary>",
  "",
  "**Findings**",
  "",
  "The flush was never awaited\\.\\",
  "A name reads oddly\\.",
  "",
  "**Response**",
  "",
  "Awaited the flush\\.",
  "",
  "</details>",
].join("\n");
const HELD_BLOCK = [
  "<details>",
  "<summary>Round 2: blocked (1 blocking, 0 nits)</summary>",
  "",
  "**Findings**",
  "",
  "No public account of these findings.",
  "",
  "**Response**",
  "",
  "No answer yet.",
  "",
  "</details>",
].join("\n");
const PASS_BLOCK = [
  "<details>",
  "<summary>Round 3: passed (0 blocking, 0 nits)</summary>",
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

describe("the Review log on a pull request", () => {
  it("writes one collapsed block per round, oldest first, below the description", () => {
    expect(withReviewLog("Closes #24", [fix, held, passed], "github", Infinity)).toBe(
      `Closes #24\n\n## Review log\n\n${FIX_BLOCK}\n\n${HELD_BLOCK}\n\n${PASS_BLOCK}`,
    );
    expect(withReviewLog("", [passed], "gitlab", Infinity)).toBe(
      `## Review log\n\n${PASS_BLOCK.replace("Round 3", "Round 1")}`,
    );
  });

  it("says an answer came back without public words apart from one still to come", () => {
    const body = withReviewLog("", [{ ...held, answer: {} }], "github", Infinity);
    expect(body).toContain("**Response**\n\nNo public answer.\n\n</details>");
  });

  it("asks no answer of a passed round, whatever its nits", () => {
    const body = withReviewLog(
      "",
      [{ ...passed, counts: { blocking: 0, nits: 1 } }],
      "github",
      Infinity,
    );
    expect(body).toContain(
      "<summary>Round 1: passed (0 blocking, 1 nit)</summary>\n\n**Findings**\n\nNo public account of these findings.\n\n**Response**\n\nNothing to answer.\n\n</details>",
    );
  });

  it("names each review by its order, never by its task, and numbers its own rounds", () => {
    const body = withReviewLog(
      "",
      [fix, { ...held, review: "second" }, { ...passed, review: "second" }],
      "github",
      Infinity,
    );
    expect(body).toContain(
      "<summary>Review 1, round 1: changes requested (1 blocking, 1 nit)</summary>",
    );
    expect(body).toContain("<summary>Review 2, round 1: blocked (1 blocking, 0 nits)</summary>");
    expect(body).toContain("<summary>Review 2, round 2: passed (0 blocking, 0 nits)</summary>");
    expect(body).not.toContain("second");
  });

  it("writes each round as a plain section on Bitbucket, which shows no folds", () => {
    expect(withReviewLog("Closes #24", [fix, passed], "bitbucket", Infinity)).toBe(
      [
        "Closes #24",
        "## Review log",
        "### Round 1: changes requested (1 blocking, 1 nit)",
        "**Findings**",
        "The flush was never awaited\\.\\\nA name reads oddly\\.",
        "**Response**",
        "Awaited the flush\\.",
        "### Round 2: passed (0 blocking, 0 nits)",
        "**Findings**",
        "No findings.",
        "**Response**",
        "Nothing to answer.",
      ].join("\n\n"),
    );
  });

  it.each([
    [
      "github",
      ["## Review log", FIX_BLOCK, HELD_BLOCK.replace("No answer yet.", "Bounded at three\\.")],
    ],
    [
      "bitbucket",
      [
        "## Review log",
        "### Round 1: changes requested (1 blocking, 1 nit)",
        "**Findings**",
        "The flush was never awaited\\.\\\nA name reads oddly\\.",
        "**Response**",
        "Awaited the flush\\.",
        "### Round 2: blocked (1 blocking, 0 nits)",
        "**Findings**",
        "No public account of these findings.",
        "**Response**",
        "Bounded at three\\.",
      ],
    ],
  ] as const)(
    "rewrites only its own log on %s, keeping a person's words above and below it",
    (format, log) => {
      const once = withReviewLog("Closes #24", [fix, held], format, Infinity);
      const person = `${once}\n\nA person's closing note.\n\n- with a list`;
      const answered = { ...held, answer: { published: "Bounded at three." } };
      const again = withReviewLog(person, [fix, answered], format, Infinity);
      expect(again).toBe(
        `Closes #24\n\n${log.join("\n\n")}\n\nA person's closing note.\n\n- with a list`,
      );
      expect(withReviewLog(again, [fix, answered], format, Infinity)).toBe(again);
    },
  );

  it.each([
    [
      "github",
      "<details>\n<summary>Deployment checklist</summary>\n\n- [ ] Run the migration\n\n</details>",
      [
        "## Review log",
        FIX_BLOCK.replace("Awaited the flush\\.", "Bounded at three\\."),
        HELD_BLOCK,
      ],
    ],
    [
      "bitbucket",
      "### Deployment checklist\n\n- [ ] Run the migration",
      [
        "## Review log",
        "### Round 1: changes requested (1 blocking, 1 nit)",
        "**Findings**",
        "The flush was never awaited\\.\\\nA name reads oddly\\.",
        "**Response**",
        "Bounded at three\\.",
        "### Round 2: blocked (1 blocking, 0 nits)",
        "**Findings**",
        "No public account of these findings.",
        "**Response**",
        "No answer yet.",
      ],
    ],
  ] as const)(
    "keeps a person's own section right after the log on %s",
    (format, checklist, log) => {
      const once = withReviewLog("Closes #24", [fix], format, Infinity);
      const edited = `${once}\n\n${checklist}`;
      const answered = { ...fix, answer: { published: "Bounded at three." } };
      expect(withReviewLog(edited, [answered, held], format, Infinity)).toBe(
        `Closes #24\n\n${log.join("\n\n")}\n\n${checklist}`,
      );
      expect(withoutReviewLog(edited)).toBe(`Closes #24\n\n${checklist}`);
    },
  );

  it("keeps an indented code block right after the log byte for byte when the log is set aside", () => {
    const code = "    Run with --dry-run\n    to see the plan.";
    const logged = `Closes #24\n\n## Review log\n\n${FIX_BLOCK}\n\n${code}`;
    expect(withoutReviewLog(logged)).toBe(`Closes #24\n\n${code}`);
    expect(besideReviewLog(logged, (words) => words.replace("#24", "#12"))).toBe(
      `Closes #12\n\n${code}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it("keeps the trailing spaces of a code line right above the log", () => {
    const code = "Closes #24\n\n    make plan  ";
    expect(withReviewLog(code, [fix], "github", Infinity)).toBe(
      `${code}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
    expect(withoutReviewLog(`${code}\n\n## Review log\n\n${FIX_BLOCK}\n\nA note.`)).toBe(
      `${code}\n\nA note.`,
    );
  });

  it("fills an empty Review log heading the description already carries, last or before another section", () => {
    const sections = "## Why\n\nThe flush.\n\n## What changed\n\nIt waits.";
    expect(withReviewLog(`${sections}\n\n## Review log\n`, [fix], "github", Infinity)).toBe(
      `${sections}\n\n## Review log\n\n${FIX_BLOCK}\n`,
    );
    expect(
      withReviewLog(
        `${sections}\n\n## Review log\n\n## Notes\n\nA note.`,
        [fix],
        "github",
        Infinity,
      ),
    ).toBe(`${sections}\n\n## Review log\n\n${FIX_BLOCK}\n\n## Notes\n\nA note.`);
    expect(withoutReviewLog(`${sections}\n\n## Review log\n\n## Notes\n\nA note.`)).toBe(
      `${sections}\n\n## Notes\n\nA note.`,
    );
    expect(
      withReviewLog(`${sections}\n\n## Review log\n\nNotes\n-----`, [fix], "github", Infinity),
    ).toBe(`${sections}\n\n## Review log\n\n${FIX_BLOCK}\n\nNotes\n-----`);
    expect(
      withReviewLog(`${sections}\n\n## Review log\nNotes\n-----`, [fix], "github", Infinity),
    ).toBe(`${sections}\n\n## Review log\n\n${FIX_BLOCK}\n\nNotes\n-----`);
    expect(withReviewLog(`${sections}\n\n## Review log\n## Notes`, [fix], "github", Infinity)).toBe(
      `${sections}\n\n## Review log\n\n${FIX_BLOCK}\n\n## Notes`,
    );
    expect(
      withReviewLog(`${sections}\n\n## Review log\n\n## Notes ###`, [fix], "github", Infinity),
    ).toBe(`${sections}\n\n## Review log\n\n${FIX_BLOCK}\n\n## Notes ###`);
  });

  it("writes the log after a template whose closed HTML comment a blank line runs through hides a Review log heading", () => {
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
    expect(withReviewLog(`Closes #24\n\n${template}`, [fix], "github", Infinity)).toBe(
      `Closes #24\n\n${template}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
    expect(withoutReviewLog(`Closes #24\n\n${template}`)).toBe(`Closes #24\n\n${template}`);
  });

  it("keeps a person's Review log section whose quote holds a heading", () => {
    const section =
      "Closes #24\n\n## Review log\n\n> ## QA handoff\n> Reviewed on a fresh install.";
    expect(withoutReviewLog(section)).toBe(section);
    expect(withReviewLog(section, [fix], "github", Infinity)).toBe(
      `${section}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it.each([
    ["a longer fence than a line inside it", "````md\n```\n## Review log\n\n## Verification\n````"],
    ["a tilde fence", "~~~\n## Review log\n\n## Verification\n~~~"],
    ["a fence past a line indented as code", "```\n    ```\n## Review log\n\n## Verification\n```"],
    [
      "a fence below a list item's own code block",
      "- ```md\n  An example.\n  ```\n\n```\n## Review log\n\n## Verification\n```",
    ],
  ])("keeps a heading inside %s out of the log", (_, example) => {
    expect(withoutReviewLog(example)).toBe(example);
    expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
      `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it.each([
    ["an HTML comment", "<!-- Fill in each section.\n## Review log\n\n## Verification\n-->"],
    [
      "an indented HTML comment",
      "   <!--\n## Review log\n\n<details>\n<summary>Round 1: passed (0 blocking, 0 nits)</summary>\n</details>\n-->",
    ],
  ])("keeps a heading or a round inside %s out of the log", (_, comment) => {
    expect(withoutReviewLog(comment)).toBe(comment);
    expect(withReviewLog(comment, [fix], "github", Infinity)).toBe(
      `${comment}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it("ends an HTML comment on the line that closes it, its opening line included", () => {
    const comment = "<!-- A note to the reviewer. -->";
    expect(withReviewLog(`${comment}\n\n## Review log\n`, [fix], "github", Infinity)).toBe(
      `${comment}\n\n## Review log\n\n${FIX_BLOCK}\n`,
    );
  });

  it.each([
    ["a fence", "```\n## Review log\n\nAn example left open."],
    ["a list item's fence", "- ```md\n  ## Review log"],
    ["a list item's indented fence", "- Run tests:\n\n    ```sh\n  npm test"],
    ["an HTML comment", "<!--\n## Review log\n\n## Verification"],
    [
      "a later numbered item's fence",
      "1. Windows:\n\n   ```ps1\n   winget install\n   ```\n\n1. Linux:\n\n   ```sh\n   apt install",
    ],
    [
      "a fence whose last line is a fence indented as code",
      "```markdown\nExample from the README:\n    ```",
    ],
    ["an HTML comment a blank line runs through", "<div>\n<!--\n\nNotes on install"],
    [
      "an HTML comment that blocks below it still run through",
      "<div>\n<!--\n\nNotes on install\n\n```sh\nnpm test\n```",
    ],
  ])(
    "writes the log above %s the description leaves open, once however often it is written",
    (_, open) => {
      const once = withReviewLog(`Closes #24\n\n${open}`, [fix], "github", Infinity);
      expect(once).toBe(`Closes #24\n\n## Review log\n\n${FIX_BLOCK}\n\n${open}`);
      const twice = withReviewLog(once, [fix, held], "github", Infinity);
      expect(twice).toBe(`Closes #24\n\n## Review log\n\n${FIX_BLOCK}\n\n${HELD_BLOCK}\n\n${open}`);
      expect(withReviewLog(open, [fix], "github", Infinity)).toBe(
        `## Review log\n\n${FIX_BLOCK}\n\n${open}`,
      );
      expect(withoutReviewLog(twice)).toBe(`Closes #24\n\n${open}`);
    },
  );

  it("ends a list item's code block its fence leaves open where the item ends", () => {
    const item = "- ```\n  An example left open.";
    expect(withReviewLog(`${item}\n\n## Review log\n`, [fix], "github", Infinity)).toBe(
      `${item}\n\n## Review log\n\n${FIX_BLOCK}\n`,
    );
  });

  it.each([
    ["an ordered", "1. Run it:"],
    ["a bulleted", "- Run it:"],
  ])(
    "writes the log after %s list item's code block whose opening fence is indented past its closing fence",
    (_, item) => {
      const example = `${item}\n\n    \`\`\`md\n   npm run plan\n   \`\`\``;
      expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
        `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
      );
    },
  );

  it.each(["* * *", "- - -"])(
    "writes the log after a code block indented under the divider %s, which starts no list item",
    (divider) => {
      const example = `${divider}\n\n  \`\`\`sh\nnpm test\n  \`\`\``;
      expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
        `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
      );
    },
  );

  it.each([
    ["at the top", "An example:\n\n    ```sh\nnpm test\n    ```"],
    ["past a list item's words", "- Run it:\n\n      ```sh\n      npm test\n      ```"],
  ])(
    "writes the log after a fence indented as code %s, which opens no code block",
    (_, example) => {
      expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
        `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
      );
    },
  );

  it("writes the log after a block indented as code that quotes a list item and a fence", () => {
    const example =
      "### Markdown example\n\n    Copy this:\n    - Run tests\n\n       ```sh\n      npm test";
    expect(withReviewLog(`Closes #24\n\n${example}`, [fix], "github", Infinity)).toBe(
      `Closes #24\n\n${example}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
    expect(
      besideReviewLog(`Closes #24\n\n## Review log\n\n${FIX_BLOCK}\n\n${example}`, (words) =>
        words.replace("#24", "#12"),
      ),
    ).toBe(`Closes #12\n\n${example}\n\n## Review log\n\n${FIX_BLOCK}`);
  });

  it("writes the log after a code block below a paragraph's line numbered past one, which starts no list item", () => {
    const example = "Continue with step\n2. Run tests.\n\n   ```sh\nnpm test\n   ```";
    expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
      `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it.each([
    ["at the start of a line", "- Run tests:\n\n  ```sh\n\tnpm test\n  ```"],
    ["one column short of a stop", "- Run tests:\n\n   \t```sh\n  npm test\n  ```"],
  ])(
    "reads a tab %s in a list item's code block as indentation to the next four columns",
    (_, example) => {
      expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
        `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
      );
    },
  );

  it("writes the log after a code block in a list item opened inside another on the same line", () => {
    const example = "- - Run tests:\n\n    ```sh\n    npm test\n      ```";
    expect(withReviewLog(example, [fix], "github", Infinity)).toBe(
      `${example}\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it.each([
    [
      "a fold and a code block",
      [
        "<details>",
        "<summary>Build output</summary>",
        "",
        "```html",
        "</details>",
        "```",
        "",
        "</details>",
      ],
    ],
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
  ])("ends a forge round at its own closing fold, past %s in its findings", (_, findings) => {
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
      "Closed the fold.",
      "",
      "</details>",
    ].join("\n");
    expect(withoutReviewLog(`Closes #24\n\n${byForge}\n\nA person's note.`)).toBe(
      "Closes #24\n\nA person's note.",
    );
  });

  it("ends a forge round where GitHub does, at a closing fold tag a sentence's comment uncovers", () => {
    const byForge = [
      "## Review log",
      "",
      "<details>",
      "<summary>Round 1: changes requested (1 blocking, 0 nits)</summary>",
      "",
      "<div>",
      "<!--",
      "",
      "See <!-- the log --> below.",
      "",
      "</details>",
      "",
      "**Response**",
      "",
      "</details>",
    ].join("\n");
    expect(withoutReviewLog(`Closes #24\n\n${byForge}`)).toBe(
      "Closes #24\n\n**Response**\n\n</details>",
    );
  });

  it("replaces a log forge-pr wrote by hand with the rounds the app recorded", () => {
    const byHand =
      "Closes #24\n\n## Review log\n\n<details>\n<summary>Round 1: changes requested (2 blocking, 0 nits)</summary>\n\n**Findings**\n\n1. **F1** - the flush\n\n**Response**\n\nFixed.\n\n</details>";
    expect(withReviewLog(byHand, [fix], "github", Infinity)).toBe(
      `Closes #24\n\n## Review log\n\n${FIX_BLOCK}`,
    );
  });

  it("writes no log on a change with no round of its own", () => {
    const byHand =
      "Closes #24\n\n## Review log\n\n<details>\n<summary>Round 1: converged (0 blocking, 0 nits)</summary>\n\n</details>";
    expect(withReviewLog(byHand, [], "github", Infinity)).toBe("Closes #24");
    expect(withReviewLog("Closes #24", [], "github", Infinity)).toBe("Closes #24");
  });

  it("folds the oldest rounds to their summary line when the description would pass the host's limit", () => {
    const whole = withReviewLog("Closes #24", [fix, held], "github", Infinity);
    const folded = withReviewLog("Closes #24", [fix, held], "github", Array.from(whole).length - 1);
    expect(folded).toBe(
      `Closes #24\n\n## Review log\n\n${[
        "<details>",
        "<summary>Round 1: changes requested (1 blocking, 1 nit)</summary>",
        "",
        "Folded to fit the description: the full findings and answer are in the app.",
        "",
        "</details>",
      ].join("\n")}\n\n${HELD_BLOCK}`,
    );
    expect(withReviewLog("Closes #24", [fix, held], "github", Array.from(whole).length)).toBe(
      whole,
    );
    expect(withReviewLog("Closes #24", [fix, held], "github", 20)).toBe("Closes #24");
  });

  it("is left out of a squash's words, which carry only a person's", () => {
    const body = withReviewLog("Closes #24\n\nThe story.", [fix], "github", Infinity);
    expect(withoutReviewLog(`${body}\n\nA person's note.`)).toBe(
      "Closes #24\n\nThe story.\n\nA person's note.",
    );
    expect(messageWithoutPresentation(body, "ab12cd34", ["The story."])).toBe("Closes #24");
  });
});
