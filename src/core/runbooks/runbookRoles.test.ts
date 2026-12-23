import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runbookGuideNames } from "../../../tests/helpers/firstmateGuides";
import {
  CREW_ROLE,
  FIRSTMATE_ROLE,
  writeRoleRunbook,
  writeRunbook,
} from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { PolicyLocks } from "../../shared/managedPolicy";
import { RUNBOOK_ROLE_MAX_BYTES } from "../../shared/runbookRoles";
import type { RunbookFacts } from "../../shared/runbooks";
import { checkProjectRunbook } from "../projectFiles/runbookFolders";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { Runbooks } from "./runbooks";

// Intent: the fork's issue #14, section 1 and decisions A, B, D and E.

const root = join(__dirname, "../../../resources/runbooks");
const JUDGMENT = ["sequences", "care", "delivery", "naming", "testing", "outside-work-items"];
const careful: RunbookFacts = {
  kind: "implement",
  place: "project",
  delivery: "direct-pr",
  care: "reviewed",
  backend: "pi",
  project: "alpha",
};

function fixture(
  options: { personalAllowed?: () => boolean; locks?: PolicyLocks; installed?: string[] } = {},
) {
  const settings = new SettingsStore(openInMemoryDatabase());
  const personal = join(scratchDir("inf-runbook-roles-"), "runbooks");
  mkdirSync(personal, { recursive: true });
  const books = new Runbooks(
    root,
    settings,
    () => options.installed ?? [],
    personal,
    undefined,
    options.personalAllowed,
    () => options.locks ?? {},
  );
  const row = (id: string) =>
    books.list().find((book) => book.id === id || basename(book.path ?? "") === id);
  /** Everything both sides are served. */
  const served = () => ({ firstmate: books.firstmate(), crew: books.crew(careful) });
  return { settings, personal, books, row, served };
}

describe("a role runbook's files", () => {
  it.each([
    ["firstmate", 16_384, "The first mate role main.md is 16385 bytes, over the 16384 bytes"],
    ["crew", 30_720, "The crew role worker.md is 30721 bytes, over the 30720 bytes"],
  ] as const)("holds the %s role to %i bytes", (side, limit, refusal) => {
    expect(RUNBOOK_ROLE_MAX_BYTES[side]).toBe(limit);
    const { personal, books, row, served } = fixture();
    // Two bytes to a letter, so the limit is met in bytes and not in characters.
    const full = "é".repeat(limit / 2);
    writeRoleRunbook(personal, "method", { [side]: full });
    books.set("method", true);
    expect(row("method")?.error).toBeUndefined();
    expect(served()[side].role).toBe(side === "crew" ? full : true);

    writeRoleRunbook(personal, "method", { [side]: `${full}x` });
    expect(row("method")).toMatchObject({ enabled: true, error: expect.stringContaining(refusal) });
    expect(served()[side].role).toBeUndefined();
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["no side", { roles: {} }, "Check runbook.json"],
    ["an unknown side", { roles: { crew: "worker.md", reviewer: "x.md" } }, "Check runbook.json"],
    ["replaces", { roles: { crew: "worker.md" }, replaces: "care" }, "cannot replace another"],
    [
      "projects and a first mate role",
      { roles: { firstmate: "worker.md" }, projects: ["alpha"] },
      "serves every project",
    ],
    ["a file outside its folder", { roles: { crew: "../worker.md" } }, "inside their folder"],
    ["an id other than its folder's name", { id: "other", roles: { crew: "worker.md" } }, "folder"],
  ])("refuses a manifest with %s", (_case, manifest, reason) => {
    const { personal, row, served } = fixture();
    const before = served();
    writeRunbook(personal, "method", manifest, { "worker.md": CREW_ROLE });
    expect(row("method")).toMatchObject({
      id: expect.stringMatching(/^unreadable:/),
      error: expect.stringContaining(reason),
    });
    expect(served()).toEqual(before);
  });

  it.each<[string, string, string | Buffer | undefined, string]>([
    ["a missing file", "worker.md", undefined, "worker.md is missing"],
    ["another kind of file", "worker.json", '"text"', "worker.json must be a .md or .txt file"],
    ["bytes that are not text", "worker.md", Buffer.from([0x23, 0xff]), "is not UTF-8 text"],
    ["a control character", "worker.md", `${CREW_ROLE}\u0007`, "holds control characters"],
    ["no words", "worker.md", " \n\t\n", "is empty"],
    ["an unknown tool", "worker.md", "Call {{tool:no_such}}.", "{{tool:no_such}}"],
    ["a malformed tool", "worker.md", "Call {{tool:Emit-Card}}.", "malformed"],
  ])("serves the built-in text and says why for %s", (_case, file, text, reason) => {
    const { settings, personal, books, row, served } = fixture();
    const before = served();
    writeRunbook(
      personal,
      "method",
      { roles: { crew: file }, firstmate: "guide.md", crew: { file: "part.md" } },
      { "guide.md": "A guide.", "part.md": "A part.", ...(text ? { [file]: text } : {}) },
    );
    expect(() => books.set("method", true)).toThrow(reason);

    settings.setRunbookStates({ method: true });
    expect(row("method")).toMatchObject({ enabled: true, error: expect.stringContaining(reason) });
    const { firstmate, crew } = served();
    expect(crew).toEqual(before.crew);
    const [notice, ...rest] = firstmate.text.split("\n\n");
    expect(notice).toContain("Method method");
    expect(notice).toContain(reason);
    expect(rest.join("\n\n")).toBe(before.firstmate.text);
    expect(firstmate.role).toBeUndefined();
  });

  it("knows each side's own tools, and names them in that side's words", () => {
    const { personal, books, row, served } = fixture();
    writeRoleRunbook(personal, "method", { firstmate: "Answer with {{tool:emit_card}}." });
    books.set("method", true);
    expect(served().firstmate.text).toMatch(/^Answer with emit_card\.\n/);
    writeRoleRunbook(personal, "method", { firstmate: "Call {{tool:check_change}}." });
    expect(row("method")?.error).toContain("{{tool:check_change}}");
    writeRoleRunbook(personal, "method", { crew: "Call {{tool:check_change}}." });
    expect(served().crew.role).toMatch(/^Call .*check.change/);
    expect(served().crew.role).not.toContain("{{");
  });
});

describe("which role serves", () => {
  it("starts off, serves both sides while on, and leaves every other word as it was", () => {
    const { personal, books, row, served } = fixture();
    const before = served();
    const dir = writeRoleRunbook(personal);
    expect(row("method")).toMatchObject({ enabled: false });
    expect(row("method")?.error).toBeUndefined();
    expect(served()).toEqual(before);

    books.set("method", true);
    const on = served();
    expect(on.firstmate.text.startsWith(`${FIRSTMATE_ROLE}\n\n`)).toBe(true);
    expect(on.firstmate.role).toBe(true);
    expect(on.crew.role).toBe(CREW_ROLE);
    expect(on.crew.served).toContainEqual({ id: "method", source: "personal" });

    writeFileSync(join(dir, "worker.md"), `${CREW_ROLE} Then stop.`);
    expect(served().crew.sha).not.toBe(on.crew.sha);

    rmSync(join(dir, "worker.md"));
    expect(served().crew).toEqual(before.crew);
    expect(served().firstmate.text.endsWith(before.firstmate.text)).toBe(true);

    books.set("method", false);
    expect(served()).toEqual(before);
  });

  it("withholds the built-in judgment only from the side whose role serves", () => {
    const { personal, books, served } = fixture();
    const guides = runbookGuideNames(books);
    const before = served();
    books.copy("naming", "my-naming", "My naming");
    writeRoleRunbook(personal, "method", { firstmate: FIRSTMATE_ROLE });
    books.set("method", true);
    expect(runbookGuideNames(books)).toEqual(guides.filter((id) => !JUDGMENT.includes(id)));
    expect(() => books.firstmateGuide("sequences")).toThrow("No runbook guide");
    expect(served().crew).toEqual(before.crew);

    writeRoleRunbook(personal, "method", { crew: CREW_ROLE });
    expect(runbookGuideNames(books)).toEqual(guides);
    const { crew } = served();
    const kept = books
      .builtins()
      .filter(({ id }) => !JUDGMENT.includes(id) && books.isOn(id))
      .flatMap(({ id }) => books.crewPart(id).sections)
      .map(({ text }) => text);
    for (const section of books.crewSections(careful)) expect(kept).toContain(section);
    expect(crew.text).not.toBe(before.crew.text);

    // The report tool names the careful-change skill's schema, so that stays without its procedure.
    const files = (skills: typeof crew.skills) =>
      skills.find(({ name }) => name === "careful-change")?.files ?? {};
    const page = Buffer.from(files(crew.skills)["SKILL.md"] ?? "", "base64").toString("utf8");
    expect(page).toContain("name: careful-change");
    expect(page).not.toContain("Read before the first edit");
    expect(page).not.toContain("{{");
    const asBefore = crew.skills.map((skill) =>
      skill.name === "careful-change"
        ? { ...skill, files: { ...skill.files, "SKILL.md": files(before.crew.skills)["SKILL.md"] } }
        : skill,
    );
    expect(asBefore).toEqual(before.crew.skills);

    // The person's own copy serves as its switch says, on either side.
    books.set("my-naming", true);
    expect(books.crewSections(careful)).toContain(books.crewPart("my-naming").sections[0]?.text);
  });

  it("answers a policy notice by the role its conversation opened with", () => {
    const { personal, books } = fixture();
    const builtin = books.crewSections(careful);
    writeRoleRunbook(personal);
    const mechanics = books.crewSections(careful, { role: true });
    expect(mechanics.length).toBeLessThan(builtin.length);
    books.set("method", true);
    expect(books.crewSections(careful)).toEqual(mechanics);
    expect(books.crewSections(careful, { role: false })).toEqual(builtin);
    expect(books.crew(careful, { role: false }).role).toBeUndefined();
  });

  it("turns the other role runbook off in the same save", () => {
    const { settings, personal, books, served } = fixture();
    writeRoleRunbook(personal, "first", { crew: "First." });
    writeRoleRunbook(personal, "second", { crew: "Second." });
    books.set("first", true);
    books.set("second", true);
    expect(settings.getRunbookStates()).toMatchObject({ first: false, second: true });
    expect(served().crew.role).toBe("Second.");
  });

  it("serves neither of two that restored settings hold on, until a click settles it", () => {
    const { settings, personal, books, row, served } = fixture();
    const before = served();
    writeRoleRunbook(personal, "first", { crew: "First." });
    writeRoleRunbook(personal, "second", { crew: "Second." });
    settings.setRunbookStates({ first: true, second: true });
    for (const id of ["first", "second"])
      expect(row(id)).toMatchObject({
        enabled: true,
        error: expect.stringContaining("Method first, Method second"),
      });
    expect(served().crew).toEqual(before.crew);
    const { text } = served().firstmate;
    expect(text.split("Method first, Method second")).toHaveLength(2);
    expect(text.endsWith(`\n\n${before.firstmate.text}`)).toBe(true);

    books.set("first", false);
    expect(served().crew.role).toBe("Second.");
    expect(row("second")?.error).toBeUndefined();
    expect(served().firstmate).toEqual(before.firstmate);
  });
});

describe("where a role may come from", () => {
  it("refuses roles in an added runbook", () => {
    const dir = writeRoleRunbook(scratchDir("inf-added-roles-"), "added");
    const { settings, books, row } = fixture({ installed: [dir] });
    settings.setRunbookStates({ added: true });
    expect(row("added")).toMatchObject({
      enabled: false,
      error: expect.stringContaining("your own runbooks folder"),
    });
    expect(books.crew(careful).role).toBeUndefined();
  });

  it("refuses roles in a project's runbook, by name", async () => {
    const dir = writeRoleRunbook(scratchDir("inf-project-roles-"), "release");
    const identity = { author: "alpha", version: "1" };
    expect(await checkProjectRunbook(dir, "release", identity, [])).toMatchObject({
      faults: [{ kind: "unknown-key", key: "roles" }],
    });
  });

  it("shows a role runbook hidden by another with its id, with the reason", () => {
    const { personal, books, row } = fixture();
    writeRoleRunbook(personal, "lessons");
    expect(books.list().find((book) => book.path === join(personal, "lessons"))).toMatchObject({
      enabled: false,
      error: expect.stringContaining("Another runbook"),
    });
    expect(row("lessons")).toMatchObject({ source: "builtin" });
  });

  it.each<[string, Parameters<typeof fixture>[0]]>([
    ["turns personal runbooks off", { personalAllowed: () => false }],
    ["locks it off", { locks: { method: false } }],
  ])("serves the built-in text while the policy %s", (_case, options) => {
    const { settings, personal, served } = fixture(options);
    const before = served();
    writeRoleRunbook(personal);
    settings.setRunbookStates({ method: true });
    expect(served()).toEqual(before);
  });

  it("serves the built-in text to a crewmate whose computer turns personal runbooks off", () => {
    const { personal, books, served } = fixture();
    const before = served();
    writeRoleRunbook(personal);
    books.set("method", true);
    expect(books.crew(careful, { personal: false })).toEqual(before.crew);
  });
});
