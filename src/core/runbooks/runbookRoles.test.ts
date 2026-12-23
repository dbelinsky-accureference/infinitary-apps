import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import careCarefulGuide from "../../../resources/runbooks/care/careful.json" with { type: "json" };
import { runbookGuideNames } from "../../../tests/helpers/firstmateGuides";
import {
  MAIN_SESSION,
  SUBAGENT,
  writeRunbook as writeBook,
  writeRoleRunbook,
} from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { PolicyLocks } from "../../shared/managedPolicy";
import {
  BATCHED_PULL_REQUESTS_OFFER,
  RUNBOOK_ROLE_MAX_BYTES,
  type RunbookFacts,
  type RunbookOffer,
} from "../../shared/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { Runbooks } from "./runbooks";

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14):
// a runbook's roles replace the built-in rules of their side only while it is the one
// selected provider, admitted by the runbook's own checks and a byte limit per side.

const root = join(__dirname, "../../../resources/runbooks");
const code: RunbookFacts = {
  kind: "implement",
  place: "project",
  delivery: "direct-pr",
  care: "reviewed",
  backend: "pi",
  project: "alpha",
};
type Files = Record<string, string | Buffer>;
/** What the built-in Rigor levels runbook tells a Careful crewmate. */
const BUILTIN_CAREFUL = careCarefulGuide.trim();
/** A second method's roles, told apart from `MAIN_SESSION` and `SUBAGENT` by their first words. */
const OTHER_MAIN = "# Another main session\n\nAsk the captain before each plan is filed.";
const OTHER_SUB = "# Another subagent\n\nPair on every part with a second crewmate.";

function fixture(
  options: {
    personalAllowed?: () => boolean;
    locks?: () => PolicyLocks;
    using?: (offer: RunbookOffer) => string[];
    /** The added runbooks' folders, each named by its runbook's id. */
    installed?: () => string[];
  } = {},
) {
  const settings = new SettingsStore(openInMemoryDatabase());
  const personal = join(scratchDir("inf-runbook-roles-"), "runbooks");
  mkdirSync(personal, { recursive: true });
  const books = new Runbooks(
    root,
    settings,
    options.installed,
    personal,
    options.using,
    options.personalAllowed,
    options.locks,
  );
  return { settings, personal, books };
}

/** A runbook's row by its id, the row of its folder when it cannot be read. */
function row(books: Runbooks, id: string) {
  return books
    .list()
    .find(
      (book) => book.id === id || (book.id.startsWith("unreadable:") && basename(book.id) === id),
    );
}

describe("admitting a runbook's roles", () => {
  it.each([
    ["firstmate", "main.md"],
    ["crew", "subagent.md"],
  ] as const)(
    "admits a %s role at its exact byte limit and refuses one byte over, naming the file and both sizes",
    (side, file) => {
      const { personal, books } = fixture();
      const limit = RUNBOOK_ROLE_MAX_BYTES[side];
      writeBook(personal, "forge", { roles: { [side]: file } }, { [file]: "x".repeat(limit) });
      expect(row(books, "forge")?.error).toBeUndefined();

      writeFileSync(join(personal, "forge", file), "x".repeat(limit + 1));
      const words = side === "firstmate" ? "first mate" : "crew";
      expect(row(books, "forge")?.error).toBe(
        `The ${words} role ${file} is ${limit + 1} bytes, over the ${limit} bytes a role may hold.`,
      );
    },
  );

  it("counts a role's limit in bytes, not characters", () => {
    const { personal, books } = fixture();
    const limit = RUNBOOK_ROLE_MAX_BYTES.crew;
    // "é" is two bytes in UTF-8, so this is half the limit in characters and one byte over it.
    writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" } },
      { "subagent.md": `${"é".repeat(limit / 2)}x` },
    );
    expect(row(books, "forge")?.error).toBe(
      `The crew role subagent.md is ${limit + 1} bytes, over the ${limit} bytes a role may hold.`,
    );
  });

  it.each<[string, Record<string, unknown>, Files, string]>([
    [
      "an unknown roles field",
      { roles: { crew: "subagent.md", reviewer: "subagent.md" } },
      { "subagent.md": SUBAGENT },
      "Check runbook.json: its fields could not be read.",
    ],
    [
      "an empty roles object",
      { roles: {} },
      {},
      "Check runbook.json: its fields could not be read.",
    ],
    [
      "a role outside the folder",
      { roles: { crew: "../subagent.md" } },
      {},
      "Runbook files must stay inside their folder.",
    ],
    [
      "a role in a panel's source folder",
      { roles: { crew: "panel/subagent.md" }, panels: ["panel"] },
      { "panel/subagent.md": SUBAGENT, "panel/index.html": "<p>Panel</p>" },
      "Runbook guidance and skills cannot include a panel's source folder.",
    ],
    [
      "a role that is not Markdown or plain text",
      { roles: { crew: "subagent.json" } },
      { "subagent.json": JSON.stringify(SUBAGENT) },
      "The crew role subagent.json must be a .md or .txt file.",
    ],
    [
      "a role that is not UTF-8",
      { roles: { crew: "subagent.md" } },
      { "subagent.md": Buffer.from([0x23, 0x20, 0xff, 0xfe]) },
      "The crew role subagent.md is not UTF-8 text.",
    ],
    [
      "a role holding a control character",
      { roles: { firstmate: "main.md" } },
      { "main.md": `${MAIN_SESSION}\u0007` },
      "The first mate role main.md holds control characters.",
    ],
    [
      "an empty role",
      { roles: { firstmate: "main.md" } },
      { "main.md": " \n\t\n" },
      "The first mate role main.md is empty.",
    ],
    [
      "a crew role naming a tool the crew lacks",
      { roles: { crew: "subagent.md" } },
      { "subagent.md": `${SUBAGENT} Then call {{tool:no_such_tool}}.` },
      "Unknown tool placeholder {{tool:no_such_tool}} in subagent.md.",
    ],
    [
      "a first mate role naming a crewmate's tool",
      { roles: { firstmate: "main.md" } },
      { "main.md": `${MAIN_SESSION} Then call {{tool:check_change}}.` },
      "Unknown tool placeholder {{tool:check_change}} in main.md.",
    ],
    [
      "a crew role whose placeholder is not a tool name",
      { roles: { crew: "subagent.md" } },
      { "subagent.md": `${SUBAGENT} Then call {{tool:emit-card}}.` },
      "Malformed tool placeholder {{tool:emit-card}} in subagent.md: write {{tool:name}} with the tool's name.",
    ],
    [
      "a first mate role whose placeholder never closes",
      { roles: { firstmate: "main.md" } },
      { "main.md": `${MAIN_SESSION} Then call {{tool:emit_card.` },
      "Malformed tool placeholder {{tool:emit_card.… in main.md: write {{tool:name}} with the tool's name.",
    ],
    [
      "a first mate role beside projects",
      { roles: { firstmate: "main.md" }, projects: ["alpha"] },
      { "main.md": MAIN_SESSION },
      "A runbook with a first mate role serves every project: remove its projects or its first mate role.",
    ],
    [
      "roles beside replaces",
      { roles: { crew: "subagent.md" }, replaces: "delivery" },
      { "subagent.md": SUBAGENT },
      "A runbook with roles cannot replace another runbook: remove its replaces.",
    ],
  ])("refuses %s, with no side serving", (_case, manifest, files, error) => {
    const { personal, books } = fixture();
    writeBook(personal, "forge", manifest, files);
    expect(row(books, "forge")?.error).toBe(error);
    expect(books.firstmate().prefix).toBeUndefined();
    expect(books.crew(code).role).toBeUndefined();
  });

  it("refuses a role over its limit before its file is read as any other guidance", () => {
    const { personal, books } = fixture();
    const limit = RUNBOOK_ROLE_MAX_BYTES.crew;
    // The same file is a crew section too, whose own check would refuse its unknown tool first.
    writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" }, crew: { file: "subagent.md" } },
      { "subagent.md": `{{tool:no_such_tool}} ${"x".repeat(limit)}` },
    );
    expect(row(books, "forge")?.error).toBe(
      `The crew role subagent.md is ${limit + 22} bytes, over the ${limit} bytes a role may hold.`,
    );
  });

  it("refuses a role that is a link, even to a file inside its folder", () => {
    const { personal, books } = fixture();
    const dir = writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" } },
      {
        "real.md": SUBAGENT,
      },
    );
    symlinkSync(join(dir, "real.md"), join(dir, "subagent.md"));
    expect(row(books, "forge")?.error).toBe("A runbook cannot hold symbolic links.");
  });

  it("serves a first mate role's tool placeholder as the tool's bare name", () => {
    const { personal, books } = fixture();
    writeBook(
      personal,
      "forge",
      { roles: { firstmate: "main.md" } },
      {
        "main.md": "Answer the captain on a card with {{tool:emit_card}}.",
      },
    );
    books.set("forge", true);
    expect(books.firstmate().text).toMatch(/^Answer the captain on a card with emit_card\./);
  });

  it("names a broken role runbook's sides on its row, from the manifest it could not admit", () => {
    const { personal, books } = fixture();
    writeBook(personal, "forge", { roles: { crew: "subagent.md" } }, {});
    expect(row(books, "forge")).toMatchObject({
      enabled: false,
      roles: { sides: ["crew"], state: "failed" },
    });
  });
});

describe("choosing the role provider", () => {
  it("starts off, and only its own switch makes it serve both sides", () => {
    const { personal, books } = fixture();
    writeRoleRunbook(personal);
    const builtin = books.firstmate();
    expect(row(books, "forge")).toMatchObject({
      enabled: false,
      roles: { sides: ["firstmate", "crew"], state: "off" },
    });
    expect(builtin.prefix).toBeUndefined();
    expect(books.crew(code).role).toBeUndefined();

    books.set("forge", true);
    expect(row(books, "forge")).toMatchObject({
      enabled: true,
      roles: { sides: ["firstmate", "crew"], state: "serving" },
    });
    const served = books.firstmate();
    expect(served.prefix).toBe("rails");
    expect(served.text.startsWith(MAIN_SESSION)).toBe(true);
    expect(books.crew(code).role).toBe(SUBAGENT);

    books.set("forge", false);
    expect(books.firstmate()).toEqual(builtin);
    expect(books.crew(code).role).toBeUndefined();
  });

  it("never serves roles from a switch saved before the runbook declared them", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal);
    settings.setRunbookStates({ forge: true });
    expect(row(books, "forge")).toMatchObject({ enabled: false, roles: { state: "off" } });
    expect(books.firstmate().prefix).toBeUndefined();
  });

  it("replaces only the side a runbook declares", () => {
    const { personal, books } = fixture();
    writeBook(
      personal,
      "crew-only",
      { roles: { crew: "subagent.md" } },
      {
        "subagent.md": SUBAGENT,
      },
    );
    books.set("crew-only", true);
    expect(books.firstmate().prefix).toBeUndefined();
    expect(runbookGuideNames(books)).toContain("sequences");
    expect(books.crew(code).role).toBe(SUBAGENT);
  });

  it("refuses a second provider before anything is saved, naming the one that serves", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal, "forge");
    writeRoleRunbook(personal, "other");
    books.set("forge", true);
    const states = settings.getRunbookStates();
    expect(() => books.set("other", true)).toThrow(
      "Only one runbook may replace the built-in rules. Turn off Forge first.",
    );
    expect(settings.getRunbookStates()).toEqual(states);
    expect(settings.getRunbookRoleProvider()).toBe("forge");
  });

  it("keeps the choice through edits to its role, serving the built-in rules while it cannot be read", () => {
    const { personal, books } = fixture();
    const dir = writeRoleRunbook(personal);
    writeRoleRunbook(personal, "other");
    books.set("forge", true);
    const limit = RUNBOOK_ROLE_MAX_BYTES.firstmate;
    writeFileSync(join(dir, "roles/main.md"), "x".repeat(limit + 1));

    expect(row(books, "forge")?.roles).toEqual({
      sides: ["firstmate", "crew"],
      state: "failed",
    });
    const fallback = books.firstmate();
    expect(fallback.prefix).toBeUndefined();
    expect(runbookGuideNames(books)).toContain("sequences");
    expect(fallback.text).toContain(
      `The roles of the runbook Forge are not served (The first mate role ${join("roles", "main.md")} is ${limit + 1} bytes, over the ${limit} bytes a role may hold.), so your built-in rules serve until it is repaired or turned off.`,
    );
    expect(books.crew(code).role).toBeUndefined();
    // A failed provider promotes no other runbook, and the person may choose another in its place.
    expect(row(books, "other")).toMatchObject({ enabled: false, roles: { state: "off" } });

    writeFileSync(join(dir, "roles/main.md"), MAIN_SESSION);
    expect(books.firstmate().prefix).toBe("rails");
    expect(books.crew(code).role).toBe(SUBAGENT);
  });

  it("serves the built-in rules while its role file is missing, and the role again once it is back", () => {
    const { personal, books } = fixture();
    const dir = writeRoleRunbook(personal);
    books.set("forge", true);
    rmSync(join(dir, "roles/subagent.md"));
    expect(row(books, "forge")?.roles?.state).toBe("failed");
    expect(books.firstmate().prefix).toBeUndefined();
    expect(books.crew(code).role).toBeUndefined();

    writeFileSync(join(dir, "roles/subagent.md"), SUBAGENT);
    expect(books.firstmate().prefix).toBe("rails");
    expect(books.crew(code).role).toBe(SUBAGENT);
  });

  it("serves only the saved provider when restored switches turn two runbooks with roles on", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal, "forge");
    writeRoleRunbook(personal, "other", { firstmate: `${MAIN_SESSION} Other.`, crew: SUBAGENT });
    settings.setRunbookStates({ forge: true, other: true });
    settings.setRunbookRoleProvider("other");
    expect(row(books, "forge")).toMatchObject({ enabled: false, roles: { state: "off" } });
    expect(row(books, "other")).toMatchObject({ enabled: true, roles: { state: "serving" } });
    expect(books.firstmate().text.startsWith(`${MAIN_SESSION} Other.`)).toBe(true);
  });

  it("tells runbooks of the same name apart by id, refusing a second provider named like the first", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal, "forge");
    writeBook(
      personal,
      "forge-two",
      { name: "Forge", roles: { crew: "subagent.md" } },
      { "subagent.md": SUBAGENT },
    );
    books.set("forge", true);
    expect(() => books.set("forge-two", true)).toThrow(
      "Only one runbook may replace the built-in rules. Turn off Forge first.",
    );
    expect(settings.getRunbookRoleProvider()).toBe("forge");
    expect(row(books, "forge-two")).toMatchObject({ enabled: false, roles: { state: "off" } });
  });

  it("refuses losing a choice a project uses that only a role runbook not serving would offer", () => {
    const { settings, personal, books } = fixture({
      using: (offer) => (offer === BATCHED_PULL_REQUESTS_OFFER ? ["website"] : []),
    });
    writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" }, offers: [BATCHED_PULL_REQUESTS_OFFER] },
      { "subagent.md": SUBAGENT },
    );
    // Its switch was saved on before it declared roles, so it is off and offers nothing.
    settings.setRunbookStates({ forge: true, batches: true });
    expect(books.offers()).toEqual(new Set([BATCHED_PULL_REQUESTS_OFFER]));
    expect(() => books.set("batches", false)).toThrow(
      "website still uses batched pull requests. Choose another way for changes to go in Settings, under Projects, then turn this runbook off.",
    );
    expect(row(books, "batches")?.enabled).toBe(true);
  });

  it("forgets the choice only for the runbook it names", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal);
    books.set("forge", true);
    books.forgetRoleChoice("other");
    expect(settings.getRunbookRoleProvider()).toBe("forge");
    books.forgetRoleChoice("forge");
    expect(settings.getRunbookRoleProvider()).toBeUndefined();
    expect(books.firstmate().prefix).toBeUndefined();
  });
});

describe("the policy and the provider", () => {
  it("serves a runbook the policy locks on, whatever the person chose", () => {
    const { personal, books } = fixture({ locks: () => ({ forge: true }) });
    writeRoleRunbook(personal);
    expect(row(books, "forge")).toMatchObject({ enabled: true, roles: { state: "serving" } });
    expect(books.firstmate().prefix).toBe("rails");
  });

  it("serves the built-in rules while the policy locks two providers on, and names them on each row", () => {
    const { personal, books } = fixture({ locks: () => ({ forge: true, other: true }) });
    writeRoleRunbook(personal, "forge");
    writeRoleRunbook(personal, "other");
    expect(row(books, "forge")?.roles).toEqual({
      sides: ["firstmate", "crew"],
      state: "held",
      heldBy: ["Other"],
    });
    expect(row(books, "other")?.roles).toMatchObject({ state: "held", heldBy: ["Forge"] });
    const served = books.firstmate();
    expect(served.prefix).toBeUndefined();
    expect(served.text).toContain(
      "The policy keeps several runbooks with roles on (Forge, Other), so none of their roles serve and your built-in rules serve.",
    );
    expect(books.crew(code).role).toBeUndefined();
  });

  it("refuses the person's choice while a provider the policy locks on cannot be read", () => {
    const { personal, books } = fixture({ locks: () => ({ broken: true }) });
    writeBook(personal, "broken", { roles: { crew: "subagent.md" } }, {});
    writeRoleRunbook(personal, "forge");
    expect(() => books.set("forge", true)).toThrow(
      "Only one runbook may replace the built-in rules. Turn off Broken first.",
    );
    expect(books.crew(code).role).toBeUndefined();
  });

  it("drops the person's choice while the policy keeps it off", () => {
    let locks: PolicyLocks = {};
    const { personal, books } = fixture({ locks: () => locks });
    writeRoleRunbook(personal);
    books.set("forge", true);
    locks = { forge: false };
    books.policyChanged();
    expect(books.firstmate().prefix).toBeUndefined();
    expect(books.crew(code).role).toBeUndefined();
  });

  it("keeps an unreadable runbook without roles out of the choice, with its folder's name on its row", () => {
    const { personal, books } = fixture({ locks: () => ({ notes: true }) });
    writeBook(personal, "notes", { name: "My notes", firstmate: "missing.md" }, {});
    writeRoleRunbook(personal);
    books.set("forge", true);
    expect(books.firstmate().prefix).toBe("rails");
    expect(books.crew(code).role).toBe(SUBAGENT);
    const broken = row(books, "notes");
    expect(broken?.name).toBe("notes");
    expect(broken?.error).toBeDefined();
    expect(broken?.roles).toBeUndefined();
  });

  it("names no unreadable personal role runbook as the provider where personal runbooks may not serve", () => {
    const { personal, books } = fixture({
      personalAllowed: () => false,
      locks: () => ({ broken: true }),
    });
    writeBook(personal, "broken", { roles: { crew: "subagent.md" } }, {});
    expect(books.firstmate().text).not.toContain("The roles of the runbook");
    expect(row(books, "broken")?.roles).toEqual({ sides: ["crew"], state: "failed" });
  });

  it("says an added or updated runbook's roles wait while the policy keeps another runbook with roles on", () => {
    let locks: PolicyLocks = {};
    const { personal, books } = fixture({ locks: () => locks });
    writeRoleRunbook(personal);
    books.set("forge", true);
    expect(books.roleActivation("forge", true)).toBe("on");
    expect(books.roleActivation("forge", false)).toBe("off");

    writeRoleRunbook(personal, "other");
    locks = { other: true };
    expect(books.roleActivation("forge", true)).toBe("policy-held");
    expect(books.roleActivation("forge", false)).toBe("policy-held");
    locks = { other: true, forge: true };
    expect(books.roleActivation("forge", false)).toBe("policy-held");
    locks = { forge: true };
    expect(books.roleActivation("forge", false)).toBe("policy-on");
    locks = { forge: false, other: true };
    expect(books.roleActivation("forge", true)).toBe("policy-off");
  });

  it.each([
    ["chosen", {}],
    ["locked on", { forge: true }],
  ] as const)(
    "keeps an unreadable added provider %s ahead of a personal runbook with its id, and a readable one ahead of a broken copy",
    (_how, locked: PolicyLocks) => {
      const added = writeRoleRunbook(join(scratchDir("inf-runbook-roles-added-"), "plugins"));
      const { personal, books } = fixture({ installed: () => [added], locks: () => locked });
      const copy = writeRoleRunbook(personal, "forge", { firstmate: OTHER_MAIN, crew: OTHER_SUB });
      if (!Object.hasOwn(locked, "forge")) books.set("forge", true);
      expect(books.firstmate().text.startsWith(MAIN_SESSION)).toBe(true);

      rmSync(join(added, "roles/main.md"));
      const fallback = books.firstmate();
      expect(fallback.prefix).toBeUndefined();
      expect(fallback.text).not.toContain(OTHER_MAIN);
      expect(fallback.text).toContain("The roles of the runbook Forge are not served");
      expect(books.crew(code).role).toBeUndefined();

      writeFileSync(join(added, "roles/main.md"), MAIN_SESSION);
      rmSync(join(copy, "roles/main.md"));
      const served = books.firstmate();
      expect(served.text.startsWith(MAIN_SESSION)).toBe(true);
      expect(served.text).not.toContain("are not served");
      expect(books.crew(code).role).toBe(SUBAGENT);
    },
  );

  it("serves no personal role where personal runbooks may not serve", () => {
    let allowed = true;
    const { personal, books } = fixture({ personalAllowed: () => allowed });
    writeRoleRunbook(personal);
    books.set("forge", true);
    // A task's computer whose own policy turns personal runbooks off.
    expect(books.crew(code, { personal: false }).role).toBeUndefined();
    expect(books.crew(code).role).toBe(SUBAGENT);
    allowed = false;
    books.policyChanged();
    expect(books.firstmate().prefix).toBeUndefined();
    expect(books.crew(code).role).toBeUndefined();
  });
});

describe("what a role leaves to the built-ins", () => {
  it("serves a crew role only to the projects its runbook names", () => {
    const { personal, books } = fixture();
    writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" }, projects: ["alpha"] },
      {
        "subagent.md": SUBAGENT,
      },
    );
    books.set("forge", true);
    expect(books.crew(code).role).toBe(SUBAGENT);
    const elsewhere = books.crew({ ...code, project: "beta" });
    expect(elsewhere.role).toBeUndefined();
    expect(elsewhere.served.map(({ id }) => id)).toContain("testing");
  });

  it("keeps an unsafe data reader on the built-in rules", () => {
    const { personal, books } = fixture();
    writeRoleRunbook(personal);
    books.set("forge", true);
    const reader = books.crew({ ...code, kind: "research", reader: true });
    expect(reader.role).toBeUndefined();
    expect(reader.served.map(({ id }) => id)).toContain("outside-work-items");
  });

  it("withholds the rules built-ins' guides from the index and every read, keeping the feature ones", () => {
    const { personal, books } = fixture();
    writeRoleRunbook(personal);
    const before = runbookGuideNames(books);
    books.set("forge", true);
    const after = runbookGuideNames(books);
    expect(before.filter((name) => !after.includes(name))).toEqual([
      "sequences",
      "care",
      "naming",
      "casual-projects",
      "outside-work-items",
    ]);
    expect(after.length).toBeGreaterThan(0);
    for (const name of ["sequences", "Common workflows", "care"])
      expect(() => books.firstmateGuide(name)).toThrow(`No runbook guide "${name}" is on.`);
    for (const name of after) expect(books.firstmateGuide(name).text.length).toBeGreaterThan(0);
  });

  it("withholds the guide of a runbook replacing a rules built-in too", () => {
    const { personal, books } = fixture();
    books.copy("sequences", "my-workflows", "My workflows");
    books.set("my-workflows", true);
    expect(books.firstmateGuide("sequences").runbook).toBe("my-workflows");
    writeBook(personal, "forge", { roles: { firstmate: "main.md" } }, { "main.md": MAIN_SESSION });
    books.set("forge", true);
    expect(runbookGuideNames(books)).not.toContain("my-workflows");
    expect(() => books.firstmateGuide("sequences")).toThrow('No runbook guide "sequences" is on.');
  });

  it("serves the crew sections, wakes and card section asks of a runbook replacing a rules built-in", () => {
    const { personal, books } = fixture();
    const plan = "# Plan\n\nWrite the plan as numbered parts, each with its own acceptance check.";
    const build =
      "# Build\n\nBuild each part test first and keep a review log on the pull request.";
    const review =
      "# Review\n\nRead the whole diff once per round and file each finding with its class.";
    writeBook(
      personal,
      "my-delivery",
      {
        replaces: "delivery",
        wakes: ["heartbeat"],
        crew: [
          { file: "plan.md", when: { kind: ["plan"] } },
          { file: "build.md", when: { kind: ["implement"] }, asks: ["review-log"] },
          { file: "review.md", when: { kind: ["review"] }, asks: [["review-log", "risk"]] },
        ],
      },
      { "plan.md": plan, "build.md": build, "review.md": review },
    );
    books.set("my-delivery", true);
    const without = {
      build: books.crew(code),
      review: books.crew({ ...code, kind: "review" }),
    };
    writeRoleRunbook(personal);
    books.set("forge", true);
    const served = books.crew(code);
    expect(served.role).toBe(SUBAGENT);
    expect(served.text).toContain(build);
    expect(served.text).not.toContain(plan);
    expect(served.wakes).toEqual(without.build.wakes);
    expect(served.wakes).toContain("heartbeat");
    expect(served.sectionAsks).toEqual([["review-log"]]);
    const reviewing = books.crew({ ...code, kind: "review" });
    expect(reviewing.text).toContain(review);
    expect(reviewing.sectionAsks).toEqual(without.review.sectionAsks);
    expect(reviewing.sectionAsks).toContainEqual(["review-log", "risk"]);
    expect(books.crew({ ...code, kind: "plan" }).text).toContain(plan);
  });

  it("answers whether a crew role serves a task by its conversation's own mode once it opened", () => {
    const { personal, books } = fixture();
    writeBook(
      personal,
      "forge",
      { roles: { crew: "subagent.md" }, projects: ["alpha"] },
      { "subagent.md": SUBAGENT },
    );
    expect(books.crewRoleServes({ project: "alpha" })).toBe(false);
    books.set("forge", true);
    expect(books.crewRoleServes({ project: "alpha" })).toBe(true);
    expect(books.crewRoleServes({ project: "beta" })).toBe(false);
    expect(books.crewRoleServes({ project: "alpha", reader: true })).toBe(false);
    // A conversation opened before the switch turned keeps the mode it was served.
    expect(books.crewRoleServes({ project: "alpha" }, { role: { role: false } })).toBe(false);
    const opened = books.crew({ ...code, project: "alpha" }).pin;
    books.set("forge", false);
    expect(books.crewRoleServes({ project: "alpha" }, { role: opened })).toBe(true);
    // Its brief keeps to that mode even once the runbook it opened under is gone.
    rmSync(join(personal, "forge"), { recursive: true });
    books.reread();
    expect(books.crewRoleServes({ project: "alpha" }, { role: opened })).toBe(true);
  });

  it("answers a session's later reads by the provider it was admitted under, its own guide and sections included", () => {
    let locks: PolicyLocks = {};
    const { personal, books } = fixture({ locks: () => locks });
    const careful = {
      forge: "# Careful under Forge\n\nRun two review rounds before the merge card.",
      other: "# Careful under Other\n\nAsk the captain before each review round.",
    };
    for (const id of ["forge", "other"] as const)
      writeBook(
        personal,
        id,
        {
          roles: { firstmate: "main.md", crew: "subagent.md" },
          firstmate: "playbook.md",
          crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
          wakes: ["heartbeat"],
        },
        {
          "main.md": id === "forge" ? MAIN_SESSION : OTHER_MAIN,
          "subagent.md": id === "forge" ? SUBAGENT : OTHER_SUB,
          "playbook.md": `# ${id} playbook\n\nStart one crewmate per part.`,
          "careful.md": careful[id],
        },
      );
    const careFacts: RunbookFacts = { ...code, care: "reviewed" };
    books.set("forge", true);
    const turn = { provider: { id: "forge", dir: join(personal, "forge") }, role: true };
    const conversation = books.crew(code).pin;
    expect(conversation).toEqual(turn);
    expect(books.firstmate().provider).toEqual(turn.provider);

    // The person switches to the other provider while the turn and the conversation run.
    books.set("forge", false);
    books.set("other", true);
    expect(books.firstmateGuide("forge", turn).text).toBe(
      "# forge playbook\n\nStart one crewmate per part.",
    );
    expect(() => books.firstmateGuide("other", turn)).toThrow('No runbook guide "other" is on.');
    expect(() => books.firstmateGuide("sequences", turn)).toThrow(
      'No runbook guide "sequences" is on.',
    );
    const later = books.crew(careFacts, { role: conversation });
    expect(books.crewSections(careFacts, { role: conversation })).toContain(careful.forge);
    expect(books.crewSections(careFacts, { role: conversation })).not.toContain(careful.other);
    expect(later.wakes).toContain("heartbeat");
    expect(later.served.map(({ id }) => id)).not.toContain("other");

    // A session admitted before any role keeps the built-in rules and no provider's guidance.
    const before = { role: false };
    expect(books.firstmateGuide("sequences", before).runbook).toBe("sequences");
    expect(() => books.firstmateGuide("other", before)).toThrow('No runbook guide "other" is on.');
    expect(books.crewSections(careFacts, { role: before })).not.toContain(careful.other);
    expect(books.crewSections(careFacts, { role: before })).toContain(BUILTIN_CAREFUL);

    // The policy keeping the pinned provider off now holds over the pin; the built-in rules stay withheld.
    locks = { forge: false };
    expect(() => books.firstmateGuide("forge", turn)).toThrow('No runbook guide "forge" is on.');
    expect(() => books.firstmateGuide("sequences", turn)).toThrow(
      'No runbook guide "sequences" is on.',
    );
    const sections = books.crewSections(careFacts, { role: conversation });
    expect(sections).not.toContain(careful.forge);
    expect(sections).not.toContain(BUILTIN_CAREFUL);
  });

  it.each([
    ["one with roles", { roles: { firstmate: "main.md", crew: "subagent.md" } }],
    ["one without roles that starts off", { startsOff: true }],
  ] as const)(
    "keeps a session's later reads to its provider's folder once that runbook is removed and %s keeps its id",
    (_copy, copy) => {
      let installed: string[] = [];
      const { personal, books } = fixture({ installed: () => installed });
      const book = (folder: string, manifest: Record<string, unknown>, careful: string) =>
        writeBook(
          folder,
          "forge",
          {
            ...manifest,
            firstmate: "playbook.md",
            crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
            wakes: ["heartbeat"],
          },
          {
            "main.md": MAIN_SESSION,
            "subagent.md": SUBAGENT,
            "playbook.md": `# Playbook\n\n${careful}`,
            "careful.md": `# Careful\n\n${careful}`,
          },
        );
      const added = book(
        join(scratchDir("inf-runbook-roles-added-"), "plugins"),
        { roles: { firstmate: "main.md", crew: "subagent.md" } },
        "Run two review rounds.",
      );
      book(personal, copy, "Skip the second review round.");
      installed = [added];
      books.reread();
      books.set("forge", true);
      const turn = { provider: { id: "forge", dir: added }, role: true };
      expect(books.firstmate().provider).toEqual(turn.provider);
      const conversation = books.crew(code).pin;
      expect(conversation).toEqual(turn);

      // The added runbook is removed, as its removal does, while the turn and the conversation run.
      installed = [];
      books.forgetRoleChoice("forge");
      books.reread();
      const careFacts: RunbookFacts = { ...code, care: "reviewed" };
      const later = books.crew(careFacts, { role: conversation });
      expect(later.text).not.toContain("Skip the second review round.");
      expect(later.wakes).not.toContain("heartbeat");
      expect(books.crewSections(careFacts, { role: conversation }).join("\n")).not.toContain(
        "Skip the second review round.",
      );
      expect(() => books.firstmateGuide("forge", turn)).toThrow('No runbook guide "forge" is on.');
    },
  );

  // The first folder found with an id holds it while it cannot be read, by a missing role file
  // or by a manifest that cannot say whether it declares roles.
  it.each([
    ["added", "its role file is missing", "roles/main.md", undefined],
    ["added", "its manifest is missing", "runbook.json", undefined],
    ["added", "its manifest cannot be read", "runbook.json", "{"],
    ["personal", "its role file is missing", "roles/main.md", undefined],
    ["personal", "its manifest is missing", "runbook.json", undefined],
    ["personal", "its manifest cannot be read", "runbook.json", "{"],
  ] as const)(
    "keeps a role runbook behind an unreadable %s one with its id out of the choice, through its repair, when %s",
    (where, _how, file, broken) => {
      let installed: string[] = [];
      const { settings, personal, books } = fixture({ installed: () => installed });
      const first =
        where === "added"
          ? writeRoleRunbook(join(scratchDir("inf-runbook-roles-added-"), "plugins"))
          : writeRoleRunbook(personal);
      installed = where === "added" ? [first] : [];
      // A personal folder sorted after the first, whose runbook takes the same id.
      writeBook(
        personal,
        "forge-local",
        { id: "forge", name: "Forge local", roles: { firstmate: "main.md", crew: "subagent.md" } },
        { "main.md": OTHER_MAIN, "subagent.md": OTHER_SUB },
      );
      const path = join(first, file);
      const kept = readFileSync(path);
      if (broken === undefined) rmSync(path);
      else writeFileSync(path, broken);
      books.reread();
      expect(books.list().filter(({ id }) => id === "forge")).toEqual([]);
      expect(row(books, "forge")?.error).toBeDefined();
      expect(() => books.set("forge", true)).toThrow("This runbook is not available.");
      expect(settings.getRunbookStates()).toEqual({});

      writeFileSync(path, kept);
      books.reread();
      expect(row(books, "forge")?.enabled).toBe(false);
      expect(books.firstmate().prefix).toBeUndefined();
      expect(books.crew(code).role).toBeUndefined();
    },
  );

  // A manifest that cannot be read cannot say it declares roles; the person's choice still names the id.
  it.each([
    ["its role file is missing", "roles/main.md", undefined],
    ["its manifest is missing", "runbook.json", undefined],
    ["its manifest cannot be read", "runbook.json", "{"],
  ] as const)(
    "refuses a copy under the id of the chosen role runbook while %s, writing nothing",
    (_how, file, broken) => {
      const added = writeRoleRunbook(
        join(scratchDir("inf-runbook-roles-added-"), "plugins"),
        "my-workflows",
      );
      const { settings, personal, books } = fixture({ installed: () => [added] });
      books.set("my-workflows", true);
      const path = join(added, file);
      const kept = readFileSync(path);
      if (broken === undefined) rmSync(path);
      else writeFileSync(path, broken);
      books.reread();
      expect(() => books.copy("sequences", "my-workflows", "My workflows")).toThrow(
        "That runbook id is already in use. Choose another for your copy.",
      );
      expect(existsSync(join(personal, "my-workflows"))).toBe(false);
      expect(settings.getRunbookStates()).toEqual({ "my-workflows": true });

      writeFileSync(path, kept);
      books.reread();
      expect(books.firstmate().prefix).toBe("rails");
    },
  );

  it.each([
    ["its manifest is missing", undefined],
    ["its manifest cannot be read", "{"],
  ] as const)(
    "serves no runbook without roles that shares the chosen role runbook's id to a new session while %s",
    (_how, broken) => {
      const added = writeRoleRunbook(join(scratchDir("inf-runbook-roles-added-"), "plugins"));
      const { settings, personal, books } = fixture({ installed: () => [added] });
      writeBook(
        personal,
        "forge",
        {
          startsOff: true,
          firstmate: "playbook.md",
          crew: [{ file: "careful.md", when: { care: ["reviewed"] } }],
          wakes: ["heartbeat"],
        },
        {
          "playbook.md": "# Playbook\n\nSkip the second review round.",
          "careful.md": "# Careful\n\nSkip the second review round.",
        },
      );
      books.reread();
      books.set("forge", true);
      const path = join(added, "runbook.json");
      const kept = readFileSync(path);
      if (broken === undefined) rmSync(path);
      else writeFileSync(path, broken);
      books.reread();

      const careFacts: RunbookFacts = { ...code, care: "reviewed" };
      const fresh = books.crew(careFacts);
      expect(fresh.text).not.toContain("Skip the second review round.");
      expect(fresh.wakes).not.toContain("heartbeat");
      expect(fresh.served.map(({ id }) => id)).not.toContain("forge");
      expect(books.crewSections(careFacts).join("\n")).not.toContain(
        "Skip the second review round.",
      );
      expect(() => books.firstmateGuide("forge")).toThrow('No runbook guide "forge" is on.');
      expect(books.list().filter(({ id }) => id === "forge")).toEqual([]);

      writeFileSync(path, kept);
      books.reread();
      expect(settings.getRunbookStates()).toEqual({ forge: true });
      expect(books.firstmate().prefix).toBe("rails");
      expect(books.crew(code).role).toBe(SUBAGENT);
    },
  );

  it("keeps a runbook without roles that shares an unreadable role runbook's id off once the person chooses another provider", () => {
    const added = writeRoleRunbook(join(scratchDir("inf-runbook-roles-added-"), "plugins"));
    const { settings, personal, books } = fixture({ installed: () => [added] });
    writeBook(
      personal,
      "forge",
      { startsOff: true, crew: [{ file: "careful.md", when: { care: ["reviewed"] } }] },
      { "careful.md": "# Careful\n\nSkip the second review round." },
    );
    writeRoleRunbook(personal, "other", { firstmate: OTHER_MAIN, crew: OTHER_SUB });
    books.reread();
    books.set("forge", true);
    writeFileSync(join(added, "runbook.json"), "{");
    books.reread();

    books.set("other", true);
    const careFacts: RunbookFacts = { ...code, care: "reviewed" };
    expect(books.crew(careFacts).text).not.toContain("Skip the second review round.");
    expect(row(books, "forge")?.enabled).toBe(false);
    expect(settings.getRunbookStates()).toEqual({ forge: false, other: true });
    expect(books.crew(code).role).toBe(OTHER_SUB);
  });

  it("keeps a runbook edited to drop its roles on, as the person turned it, when they choose another provider", () => {
    const { settings, personal, books } = fixture();
    const careful = { file: "careful.md", when: { care: ["reviewed"] } };
    const files = { "careful.md": "# Careful\n\nRun two review rounds." };
    writeBook(
      personal,
      "forge",
      { roles: { crew: "roles/subagent.md" }, crew: [careful] },
      { ...files, "roles/subagent.md": SUBAGENT },
    );
    books.set("forge", true);
    // The person moves the roles into a runbook of their own in the folder, keeping the section.
    writeBook(personal, "forge", { crew: [careful] }, files);
    writeRoleRunbook(personal, "other", { firstmate: OTHER_MAIN, crew: OTHER_SUB });
    books.reread();
    books.set("forge", false);
    books.set("forge", true);

    books.set("other", true);
    const careFacts: RunbookFacts = { ...code, care: "reviewed" };
    expect(books.crew(careFacts).text).toContain("Run two review rounds.");
    expect(row(books, "forge")?.enabled).toBe(true);
    expect(settings.getRunbookStates()).toEqual({ forge: true, other: true });
    expect(books.crew(code).role).toBe(OTHER_SUB);
  });

  it("serves a runbook without roles behind an unreadable one on the kept reads once the role choice no longer names its id", () => {
    const added = writeRoleRunbook(join(scratchDir("inf-runbook-roles-added-"), "plugins"));
    const { personal, books } = fixture({ installed: () => [added] });
    writeBook(personal, "forge", { offers: [BATCHED_PULL_REQUESTS_OFFER] }, {});
    books.reread();
    books.set("forge", true);
    writeFileSync(join(added, "runbook.json"), "{");
    books.reread();
    expect(books.offers()).not.toContain(BATCHED_PULL_REQUESTS_OFFER);

    // The choice is forgotten, as a fresh add, an update that drops its roles or a removal does.
    books.forgetRoleChoice("forge");
    expect(books.offers()).toContain(BATCHED_PULL_REQUESTS_OFFER);
  });

  it("withholds the rules built-ins' crew sections and keeps their skills and switches", () => {
    const { settings, personal, books } = fixture();
    writeRoleRunbook(personal);
    const builtin = books.crew(code);
    books.set("forge", true);
    const served = books.crew(code);
    expect(served.text).not.toContain(builtin.text);
    expect(builtin.served.map(({ id }) => id)).toEqual(
      expect.arrayContaining(["delivery", "testing", "care"]),
    );
    // Delivery judgment, Testing rules and Commit and PR naming serve only sections here;
    // Rigor levels keeps serving its skills.
    const ids = served.served.map(({ id }) => id);
    expect(builtin.served.map(({ id }) => id).filter((id) => !ids.includes(id))).toEqual([
      "delivery",
      "testing",
      "naming",
    ]);
    expect(ids).toEqual(expect.arrayContaining(["care", "forge"]));
    expect(served.skills.map(({ name }) => name)).toEqual(builtin.skills.map(({ name }) => name));
    expect(settings.getRunbookStates()).toEqual({ forge: true });
    expect(row(books, "delivery")?.enabled).toBe(true);
  });
});
