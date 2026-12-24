import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import { setupWithFlagship } from "../../../tests/helpers/firstmateFlagship";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import { FIRSTMATE_ROLE, writeRoleRunbook, writeRunbook } from "../../../tests/helpers/roleRunbook";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { FIRSTMATE_GUIDES } from "../prompts/firstmateGuides";
import { ROLE_GUIDES } from "../prompts/roleGuides";
import { FIRSTMATE_ROLE_MECHANICS } from "../prompts/roleMechanics";
import { Runbooks } from "../runbooks/runbooks";
import { FIRSTMATE_TOOLS } from "../session/tools";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import { seedTask } from "../tasks/seedTask";

// Intent: the fork's issue #14: "A role change reaches the first mate at its next idle turn, never
// in the middle of a turn, with no restart", and with no role on "every prompt is the built-in
// text byte for byte".

fakeClockEachTest();

/** One running first mate beside a personal runbook with a first mate role, off. */
function running(backend: "claude" | "pi" = "pi", commands = false) {
  const personal = join(scratchDir("inf-fm-role-"), "runbooks");
  const role = join(writeRoleRunbook(personal, "method", { firstmate: FIRSTMATE_ROLE }), "main.md");
  const books = new Runbooks(
    join(__dirname, "../../../resources/runbooks"),
    new SettingsStore(openInMemoryDatabase()),
    () => [],
    personal,
  );
  const model =
    backend === "claude"
      ? { provider: CLAUDE_PROVIDER_ID, id: "claude-opus" }
      : { provider: "openai-codex", id: "gpt-5.5" };
  let attaching = () => {};
  const { agent, settings, specs, sessions, tasks } = setupWithFlagship({
    accounts: ["one", "two"].map((id) => ({
      id,
      providerId: model.provider,
      label: id,
      enabled: true,
    })),
    availableModels: [model],
    claudeSeat: true,
    runbooks: books,
    attachReady: async () => attaching(),
    ...(commands ? { appToolCommands: () => true } : {}),
  });
  settings.setFirstmateBinding(model, "one");
  const end = async () => {
    sessions.at(-1)?.emitTurnEnd("Noted.");
    sessions.at(-1)?.resolveNextPrompt();
    await tick();
  };
  return {
    books,
    personal,
    role,
    agent,
    specs,
    tasks,
    end,
    startPlan: async (task: string) => {
      const tool = specs.at(-1)?.tools.find((entry) => entry.name === "update_task");
      return (await tool?.run({ task, start_plan: {} }))?.text;
    },
    turn: async (text: string) => {
      await agent.converse(text);
      await end();
    },
    /** Another account serves from the next idle turn, and `during` happens while its seat opens. */
    moveAccount: (during: () => void) => {
      settings.setFirstmateBinding(model, "two");
      attaching = during;
    },
    /** What the model reads now: its prompt, then the text last served after it. */
    reads: () => {
      const spec = specs.at(-1);
      const shape = spec?.shape;
      return {
        prompt: spec?.instructions.base ?? "",
        served: (sessions.at(-1)?.served.at(-1) ?? spec?.instructions.served)?.text ?? "",
        stamp: shape?.turns === "rolling" ? shape.record.stamp : undefined,
      };
    },
    guide: async (name: string) => {
      const tool = specs.at(-1)?.tools.find((entry) => entry.name === "app_state");
      const answer = await tool?.run({ read: "firstmate.guide", args: { name } });
      const text = answer?.text ?? "";
      return text.includes("No runbook guide") ? "withheld" : JSON.parse(text).value.text;
    },
  };
}

/** What a read of the built-in sequences guide holds while no role withholds it. */
const SEQUENCES = expect.stringContaining("# Common workflows");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** The mechanics' first line, which no built-in prompt holds. */
const MECHANICS = FIRSTMATE_ROLE_MECHANICS.split("\n")[0] ?? "";

describe("a first mate role on one running first mate", () => {
  it.each([
    ["pi", false],
    ["pi", true],
    ["claude", false],
    ["claude", true],
  ] as const)(
    "reaches a %s seat between turns, commands %s, and leaves it as it was",
    async (backend, commands) => {
      const { books, role, specs, reads, turn } = running(backend, commands);
      await turn("first");
      const builtin = reads();
      expect(specs.at(-1)?.binding.backend).toBe(backend);
      expect(builtin.prompt).not.toContain(MECHANICS);
      expect(builtin.served).not.toContain(FIRSTMATE_ROLE);

      books.set("method", true);
      await turn("second");
      expect(reads().prompt).toContain(MECHANICS);
      expect(reads().served.startsWith(FIRSTMATE_ROLE)).toBe(true);
      expect(reads().stamp?.promptSha).toBe(sha256(reads().prompt));
      expect(reads().stamp?.promptSha).not.toBe(builtin.stamp?.promptSha);
      expect(reads().stamp?.toolsSha).toBe(builtin.stamp?.toolsSha);

      const edited = `${FIRSTMATE_ROLE}\n\nName the round in every report.`;
      writeFileSync(role, edited);
      await turn("third");
      expect(reads().prompt).toContain(MECHANICS);
      expect(reads().served.startsWith(edited)).toBe(true);

      books.set("method", false);
      await turn("fourth");
      expect(reads()).toEqual(builtin);
    },
  );

  it.each([
    ["on", [FIRSTMATE_GUIDES.plans, SEQUENCES], [ROLE_GUIDES.plans, "withheld"]],
    ["off", [ROLE_GUIDES.plans, "withheld"], [FIRSTMATE_GUIDES.plans, SEQUENCES]],
  ])("turned %s inside a turn, changes nothing the turn reads", async (to, during, after) => {
    const { books, agent, reads, guide, turn, end } = running();
    books.set("method", to === "off");
    await turn("first");
    await agent.converse("second");
    const before = reads();

    books.set("method", to === "on");
    await agent.converse("while it works");
    expect(reads()).toEqual(before);
    expect([await guide("plans"), await guide("sequences")]).toEqual(during);

    await end();
    await turn("third");
    expect(reads().prompt.includes(MECHANICS)).toBe(to === "on");
    expect(reads().served.startsWith(FIRSTMATE_ROLE)).toBe(to === "on");
    expect([await guide("plans"), await guide("sequences")]).toEqual(after);
  });

  it("keeps the guides its own text names while another role replaces it", async () => {
    const { books, personal, agent, reads, guide, turn, end } = running();
    for (const id of ["first", "second"])
      writeRunbook(
        personal,
        id,
        { roles: { firstmate: "main.md" }, firstmate: "guide.md" },
        { "main.md": `# Role ${id}`, "guide.md": `The ${id} guide.` },
      );
    books.set("first", true);
    await turn("first");
    expect([await guide("first"), await guide("second")]).toEqual(["The first guide.", "withheld"]);
    await agent.converse("second");
    books.set("second", true);
    expect(reads().served).toContain("# Role first");
    expect([await guide("first"), await guide("second")]).toEqual(["The first guide.", "withheld"]);
    await end();
    await turn("third");
    expect(reads().served).toContain("# Role second");
    expect([await guide("first"), await guide("second")]).toEqual([
      "withheld",
      "The second guide.",
    ]);
  });

  it.each([false, true])("reads a guide as its prompt says to, commands %s", async (commands) => {
    const { books, specs, reads, turn } = running("pi", commands);
    books.set("method", true);
    await turn("first");
    const tool = (name: string) => specs.at(-1)?.tools.find((entry) => entry.name === name);
    const args = '\\{"name": "<guide>"\\}';
    const said = reads()
      .prompt.match(
        new RegExp(
          `${commands ? "\\S+ \\S+ --read" : "app_state read"} (\\S+?),? (?:--)?args '?${args}'?`,
        ),
      )
      ?.map((words) => words.replace("<guide>", "plans"));
    const answer = commands
      ? await tool("app_command")?.run({ command: said?.[0] })
      : await tool("app_state")?.run({ read: said?.[1], args: { name: "plans" } });
    expect(answer?.text).toContain("is your role's to decide");
  });

  it("names no tool or field its tools do not have", async () => {
    const { books, specs, reads, turn } = running();
    books.set("method", true);
    await turn("first");
    const held = JSON.stringify([specs.at(-1)?.tools, FIRSTMATE_TOOLS]);
    const said = [reads().prompt, ...Object.values(ROLE_GUIDES)].join("\n");
    const names = new Set(said.match(/\b[a-z]+(?:_[a-z]+)+\b/g));
    expect(names.size).toBeGreaterThan(20);
    // A card reply's field and a hold's two, which no tool's schema lists.
    const elsewhere = ["anything_else", "on_event", "on_update"];
    expect([...names].filter((name) => !held.includes(name)).sort()).toEqual(elsewhere);
  });

  it("turned on while a seat opens, waits for the next turn", async () => {
    const { books, reads, guide, turn, moveAccount } = running();
    await turn("first");
    const builtin = reads();
    moveAccount(() => books.set("method", true));
    await turn("second");
    expect(reads()).toEqual(builtin);
    expect(await guide("plans")).toBe(FIRSTMATE_GUIDES.plans);

    await turn("third");
    expect(reads().prompt).toContain(MECHANICS);
    expect(reads().served.startsWith(FIRSTMATE_ROLE)).toBe(true);
  });

  it("is not told to file the pieces of a plan whose card declared none", async () => {
    const { books, tasks, startPlan, turn } = running();
    seedTask(tasks, { id: "plan", title: "Plan the guard", status: "completed" });
    await turn("first");
    expect(await startPlan("plan")).toContain("file its pieces with create_task");
    books.set("method", true);
    await turn("second");
    expect(await startPlan("plan")).toMatch(/declared no parts .* so nothing was filed\.$/);
  });
});
