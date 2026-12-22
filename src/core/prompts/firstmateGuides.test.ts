import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAIN_SESSION, writeRoleRunbook, writeRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createAppTools } from "../pi/appTools";
import { FIRSTMATE_PROMPT_CORE } from "../pi/piResources";
import type { RolePin } from "../runbooks/runbookSelection";
import { BUILTIN_RUNBOOK_ORDER, Runbooks } from "../runbooks/runbooks";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import {
  ESCALATION_GUIDE,
  FIRSTMATE_GUIDE_CLASS,
  FIRSTMATE_GUIDES,
  FOLLOW_UPS_GUIDE,
  GUIDE_READ,
} from "./firstmateGuides";
import { FIRSTMATE_RAILS } from "./roleRails";

/**
 * The rule (INF-10098, docs/orchestrator-contract.md, "Guides read when
 * their moment comes"): every guide the first mate's instructions name, the
 * read they name answers whole. A guide the prompt names and the read cannot
 * answer is a rule the first mate is told exists and can never read.
 *
 * A bounded check over the real bundled runbooks: every switch setting with
 * none on, each alone on, every one but each on, and all on, each read
 * through `app_state` as the first mate calls it.
 */
const root = join(__dirname, "../../../resources/runbooks");
/** A turn served the built-in rules. */
const BUILT_IN: RolePin = { role: false };

/** A turn served the first mate role of the provider `books` serve now. */
function underRole(books: Runbooks): RolePin {
  const { provider } = books.firstmate();
  if (!provider) throw new Error("No role provider is on.");
  return { provider, role: true };
}

type Manifest = { id: string; name: string; firstmate?: string; startsOff?: boolean };
const manifests: Manifest[] = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => JSON.parse(readFileSync(join(root, entry.name, "runbook.json"), "utf8")));
const withGuide = manifests.filter((manifest) => manifest.firstmate);

/** The first mate's guide read; `pin` is the role selection its running turn's prompt was served. */
function appState(runbooks: Runbooks, pin: RolePin = BUILT_IN) {
  const tool = createAppTools({
    dispatch: () => {
      throw new Error("A guide read asks no core request.");
    },
    actor: () => ({ kind: "firstmate", wake: "captain" }),
    runbooks,
    firstmateRole: () => pin,
  }).find((candidate) => candidate.name === "app_state");
  if (!tool) throw new Error("Missing app_state");
  return async (name: string) => (await tool.run({ read: GUIDE_READ, args: { name } })).text;
}

/** The runbooks with exactly `on` switched on. */
function booksWith(on: ReadonlySet<string>): Runbooks {
  const settings = new SettingsStore(openInMemoryDatabase());
  settings.setRunbookStates(
    Object.fromEntries(BUILTIN_RUNBOOK_ORDER.map((id) => [id, on.has(id)])),
  );
  return new Runbooks(root, settings);
}

const ids = manifests.map((manifest) => manifest.id);
const settings: { label: string; on: Set<string> }[] = [
  { label: "none on", on: new Set() },
  { label: "all on", on: new Set(ids) },
  ...ids.map((id) => ({ label: `${id} alone`, on: new Set([id]) })),
  ...ids.map((id) => ({
    label: `all but ${id}`,
    on: new Set(ids.filter((other) => other !== id)),
  })),
];

describe("every guide the first mate is told of, its read answers whole", () => {
  it("checks the real bundle, which has guides to name", () => {
    expect(withGuide.length).toBeGreaterThan(10);
    expect(new Set(ids)).toEqual(new Set(BUILTIN_RUNBOOK_ORDER));
  });

  for (const { label, on } of settings) {
    it(`names exactly the on runbooks' guides and answers each whole: ${label}`, async () => {
      const books = booksWith(on);
      const index = books.firstmate().text;
      const named = [...index.matchAll(/^- ([^ ]+) \((.+?)\): /gm)].map((match) => match[1]);
      const expected = withGuide.filter((manifest) => on.has(manifest.id));
      expect(new Set(named)).toEqual(new Set(expected.map((manifest) => manifest.id)));
      if (expected.length === 0) expect(index).toBe("");
      const read = appState(books);
      for (const manifest of expected) {
        const whole = readFileSync(
          join(root, manifest.id, manifest.firstmate ?? ""),
          "utf8",
        ).trim();
        const byId = JSON.parse(await read(manifest.id));
        expect(byId.value, `${label}: ${manifest.id}`).toEqual({
          guide: manifest.id,
          runbook: manifest.name,
          text: whole,
        });
        // The index line shows the runbook's name beside its id, so a read by name answers the same.
        expect(JSON.parse(await read(manifest.name)).value.text).toBe(whole);
      }
      for (const manifest of withGuide.filter((each) => !on.has(each.id)))
        expect(await read(manifest.id)).toMatch(/could not answer: No runbook guide/);
    });
  }

  // The core names the sequences guide by the built-in's id; a person's copy that replaces it is
  // the guide that read must answer while it is on (INF-10098 review F2).
  it("answers a built-in's guide name with the on copy that replaces it, and says so on its line", async () => {
    const personal = join(scratchDir("inf-guide-replacement-"), "runbooks");
    const books = new Runbooks(root, new SettingsStore(openInMemoryDatabase()), () => [], personal);
    books.copy("sequences", "my-workflows", "My workflows");
    const guide = join(personal, "my-workflows", "guide.md");
    const edited = readFileSync(guide, "utf8").replace("# Common workflows", "# My workflows");
    writeFileSync(guide, edited);
    books.set("my-workflows", true);
    expect(books.firstmate().text).toContain(
      "- my-workflows (My workflows): in place of sequences, so a read of sequences answers it; ",
    );
    expect(books.firstmate().text).not.toMatch(/^- sequences /m);
    const { value } = JSON.parse(await appState(books)("sequences"));
    expect(value).toEqual({ guide: "my-workflows", runbook: "My workflows", text: edited.trim() });
  });

  // docs/runbooks.md lets a person turn the built-in back on beside its copy; the read of its id then
  // answers the built-in, so the copy's line must not claim it (INF-10098 review F7).
  it("names only the copy, and answers the built-in by its id, once the built-in is back on beside it", async () => {
    const personal = join(scratchDir("inf-guide-both-on-"), "runbooks");
    const books = new Runbooks(root, new SettingsStore(openInMemoryDatabase()), () => [], personal);
    books.copy("sequences", "my-workflows", "My workflows");
    books.set("my-workflows", true);
    books.set("sequences", true);
    const index = books.firstmate().text;
    expect(index).toMatch(/^- my-workflows \(My workflows\): /m);
    expect(index).not.toContain("in place of sequences");
    expect(index).toMatch(/^- sequences \(/m);
    const builtin = readFileSync(join(root, "sequences", "guide.md"), "utf8").trim();
    expect(JSON.parse(await appState(books)("sequences")).value.guide).toBe("sequences");
    expect(JSON.parse(await appState(books)("sequences")).value.text).toBe(builtin);
    expect(JSON.parse(await appState(books)("my-workflows")).value.guide).toBe("my-workflows");
  });

  it("answers each guide the core's GUIDES line names whole, and names every one it has", async () => {
    const line = FIRSTMATE_PROMPT_CORE.slice(FIRSTMATE_PROMPT_CORE.indexOf("GUIDES hold"));
    const sentence = line.slice(line.indexOf("Yours:"), line.indexOf("Your runbooks'"));
    const read = appState(booksWith(new Set()));
    for (const name of Object.keys(FIRSTMATE_GUIDES)) {
      expect(sentence, name).toMatch(new RegExp(`(^|[ :])${name}( |,)`));
      const { value } = JSON.parse(await read(name));
      expect(value).toEqual({
        guide: name,
        text: FIRSTMATE_GUIDES[name as keyof typeof FIRSTMATE_GUIDES],
      });
    }
    // The two moved whole from the core keep their first and last words.
    expect(JSON.parse(await read("escalation")).value.text).toBe(ESCALATION_GUIDE);
    expect(ESCALATION_GUIDE).toMatch(
      /^Only when the user rejects a result.*Carry the host's other hold ways as actions\.$/,
    );
    expect(JSON.parse(await read("follow-ups")).value.text).toBe(FOLLOW_UPS_GUIDE);
    expect(FOLLOW_UPS_GUIDE).toMatch(
      /^Search tasks first;.*Partial or unsure tasks stay with a verdict\.$/,
    );
  });
});

// Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): each
// built-in guide carries a class, enforced on the index and on every named read, aliases included.
describe("the guides a first mate role still reads", () => {
  /** A guide read in a turn served Forge's first mate role. */
  function underForge() {
    const personal = join(scratchDir("inf-guide-role-"), "runbooks");
    const books = new Runbooks(root, new SettingsStore(openInMemoryDatabase()), () => [], personal);
    writeRoleRunbook(personal);
    books.set("forge", true);
    return appState(books, underRole(books));
  }

  it("answers each guide the rails name by its class, by any case, and names every one it answers", async () => {
    const line = FIRSTMATE_RAILS.slice(
      FIRSTMATE_RAILS.indexOf('{"name": "<guide>"}: ') + '{"name": "<guide>"}: '.length,
      FIRSTMATE_RAILS.indexOf(" Your runbooks' guides"),
    );
    // "plans - …; tradeoffs, questions and figures - …": each moment's guide names lead its clause.
    const named = line
      .split("; ")
      .flatMap((clause) => (clause.split(" - ")[0] ?? "").split(/, | and /));
    const read = underForge();
    const answered: string[] = [];
    for (const name of Object.keys(FIRSTMATE_GUIDES)) {
      const answer = await read(name.toUpperCase());
      if (/could not answer/.test(answer)) continue;
      answered.push(name);
      const { value } = JSON.parse(answer);
      const kind: string = FIRSTMATE_GUIDE_CLASS[name as keyof typeof FIRSTMATE_GUIDE_CLASS];
      if (kind === "mechanics")
        expect(value).toEqual({
          guide: name,
          text: FIRSTMATE_GUIDES[name as keyof typeof FIRSTMATE_GUIDES],
        });
    }
    expect(new Set(named)).toEqual(new Set(answered));
    const classes: Record<string, string> = FIRSTMATE_GUIDE_CLASS;
    expect(answered).toEqual(Object.keys(classes).filter((name) => classes[name] !== "judgment"));
  });

  it("answers the mixed follow-ups guide with its takeover and continuation steps alone", async () => {
    const { value } = JSON.parse(await underForge()(" Follow-Ups "));
    expect(value.guide).toBe("follow-ups");
    expect(value.text).toMatch(
      /^For "Take over: …", reuse an existing takeover,.*No message comes per filing\.$/,
    );
    expect(FOLLOW_UPS_GUIDE).toContain(value.text);
    expect(value.text).not.toContain("Search tasks first");
    expect(value.text).not.toContain("Partial or unsure tasks stay with a verdict");
  });

  it("answers the mixed delivery, tradeoffs and figures guides with their mechanics alone", async () => {
    const read = underForge();
    const text = async (name: string): Promise<string> => JSON.parse(await read(name)).value.text;
    const delivery = await text("delivery");
    expect(delivery).toContain("Record every wait that turn with link_tasks blocks");
    expect(delivery).not.toContain("Carry the latest captain decision");
    expect(delivery).not.toContain("When a report wake names an unstarted dependency");
    expect(delivery).not.toContain("If only part would, split it");
    const tradeoffs = await text("tradeoffs");
    expect(tradeoffs).toContain("carries a <table data-inf-tradeoff> inside its <fieldset>");
    expect(tradeoffs).toContain("marks its input data-inf-current, tagged As built");
    expect(tradeoffs).not.toContain("Headings are qualities wanted more of");
    const figures = await text("figures");
    expect(figures).toContain("Draw figures as inline <svg> with a viewBox");
    expect(figures).not.toContain("Use --accent for the lit or current element");
    expect(figures).not.toContain("Use app label sizes");
  });

  it("refuses a rules built-in's guide by its id and its name, naming the guides it still reads", async () => {
    const read = underForge();
    for (const name of ["sequences", "Common workflows", "care"]) {
      const answer = await read(name);
      expect(answer).toMatch(new RegExp(`could not answer: No runbook guide "${name}" is on\\.`));
      expect(answer).toContain("Your own guides: plans, start-plan, escalation, follow-ups,");
    }
  });

  // Intent: the reconciled specification of runbook roles, change 1 (the fork's issue #14): a role
  // turned on or off reaches the first mate at its next idle turn, so a guide read answers by the
  // role selection its running turn was served, the provider's own guide included.
  it("answers by the running turn's role selection when the switch turns during the turn", async () => {
    const playbook = "# Forge playbook\n\nStart one crewmate per part of the plan.";
    const personal = join(scratchDir("inf-guide-role-"), "runbooks");
    const books = new Runbooks(root, new SettingsStore(openInMemoryDatabase()), () => [], personal);
    writeRunbook(
      personal,
      "forge",
      { roles: { firstmate: "roles/main.md" }, firstmate: "playbook.md" },
      { "roles/main.md": MAIN_SESSION, "playbook.md": playbook },
    );
    books.set("forge", true);
    const turn = underRole(books);
    const builtin = JSON.parse(await appState(books, BUILT_IN)("sequences")).value.text;
    expect(builtin).toMatch(/^# Common workflows/);
    expect(await appState(books, BUILT_IN)("forge")).toMatch(
      /could not answer: No runbook guide "forge" is on\./,
    );
    books.set("forge", false);
    expect(await appState(books, turn)("sequences")).toMatch(
      /could not answer: No runbook guide "sequences" is on\./,
    );
    expect(JSON.parse(await appState(books, turn)("forge")).value.text).toBe(playbook);
    books.set("forge", true);
    expect(JSON.parse(await appState(books, BUILT_IN)("sequences")).value.text).toBe(builtin);
    expect(JSON.parse(await appState(books, BUILT_IN)("follow-ups")).value.text).toBe(
      FOLLOW_UPS_GUIDE,
    );
  });
});
