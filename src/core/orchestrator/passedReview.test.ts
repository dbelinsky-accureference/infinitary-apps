import { randomUUID } from "node:crypto";
import type { Slot } from "@shared/modelSlots";
import type { ModelPin } from "@shared/quota";
import type { WorkShape } from "@shared/routingPolicy";
import { describe, expect, it, vi } from "vitest";
import {
  catalogLessRouter,
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  reportTurn,
  reviewTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { solidPng } from "../../../tests/helpers/images";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { keepImages, loadImages } from "../attachments";
import { refuseUnreadablePictures } from "../pi/session";
import type { Router } from "../routing/router";
import type { SessionSpec } from "../session/session";
import { SettingsStore } from "../storage/settingsStore";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedProject } from "../workspace/seedProject";
import { passedReviewModel } from "./passedReview";
import type { ReviewerPick } from "./reviewerChoice";

fakeCrewTimersEachTest();

const OPUS = { provider: "anthropic-claude", id: "claude-opus-5-6" };
const ASTRA = { provider: "openai-codex", id: "gpt-6.3-astra" };
const SOL = { provider: "openai-codex", id: "gpt-6.2-sol" };
/** A Codex model placed at no level until a case places it. */
const TERRA = { provider: "openai-codex", id: "gpt-6.1-terra" };
const keyOf = (model: { provider: string; id: string }) => `${model.provider}/${model.id}`;
const LEVELS: Record<string, readonly Slot[]> = {
  [keyOf(OPUS)]: ["high"],
  [keyOf(ASTRA)]: ["high"],
  [keyOf(SOL)]: ["medium"],
};

const PASSED = "0123456789abcdef0123456789abcdef01234567";
const LATER = "fedcba9876543210fedcba9876543210fedcba98";
const READING = "a".repeat(64);
const EDITED = "b".repeat(64);
const REPORT =
  "Intent: await the meter flush. What changed: the test awaits it. Verified: ten runs.";

/** A builder that reported its change, over a real router with three placed models. */
async function reported(
  options: {
    builtOn?: { provider: string; id: string };
    pick?: ReviewerPick;
    pins?: ModelPin[];
  } = {},
) {
  /** Every conversation in the order it opened, each on the model it was asked for. */
  const opened: FakeCrewmate[] = [];
  const levels = { ...LEVELS };
  /** Models a case leaves no room on, each with the percent of its allowance left. */
  const spent: { provider: string; id: string; left: number }[] = [];
  const textOnly = new Set([TERRA.id]);
  /** What a case does as a model's conversation opens, by model; throwing opens nothing. */
  const onOpen = new Map<string, () => void | Promise<void>>();
  const open = async (spec: SessionSpec) => {
    if (spec.model) await onOpen.get(keyOf(spec.model))?.();
    const crewmate = fakeCrewmate(spec.model ? { model: spec.model } : {});
    const id = spec.model?.id;
    if (id && textOnly.has(id)) {
      const { prompt } = crewmate;
      crewmate.prompt = async (text, images, order) => {
        refuseUnreadablePictures({ name: id, input: ["text"] }, images);
        return prompt(text, images, order);
      };
    }
    opened.push(crewmate);
    return crewmate;
  };
  const env = setup(fakeCrewmate(), {
    open,
    realRouter: (db) => {
      if (options.pins)
        new SettingsStore(db).setRoutingSettings({ dynamicRouting: true, pins: options.pins });
      return catalogLessRouter(db, [OPUS, ASTRA, SOL, TERRA], {
        slotsFor: (model) => levels[keyOf(model)] ?? [],
        capabilityFor: ({ id }) => ({
          reasoning: true,
          input: textOnly.has(id) ? ["text"] : ["text", "image"],
          contextWindow: 272_000,
        }),
        spent,
      });
    },
    reviewerChooser: { pick: async () => options.pick },
  });
  const project = seedProject(env.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    delivery: "direct-pr",
  });
  const { taskId: builderId } = await env.supervisor.intake.commission({
    title: "Fix the meter test",
    intent: intentOf("fix it"),
    repoId: project.id,
    shape: { rigor_ask: "reviewed", override_model_id: keyOf(options.builtOn ?? OPUS) },
  });
  await tick();
  const [builder] = opened;
  if (!builder) throw new Error("The builder's conversation did not open.");
  await reportTurn(builder, builderId, REPORT);
  /** The version the builder's working copy holds, and its change reading. */
  const holds = (head: string, reading: string | null) => {
    vi.mocked(env.workspace.branchHead).mockResolvedValue(head);
    vi.mocked(env.workspace.reviewChangeReading).mockResolvedValue(reading);
  };
  const review = async (shape: Pick<WorkShape, "override_model_id"> = {}) => {
    const { taskId, started } = await env.supervisor.intake.commission({
      title: "Review",
      intent: intentOf("review it"),
      shape: { review_of: builderId, ...shape },
    });
    await started;
    await tick();
    return taskId;
  };
  /** What the review's record shows, unfolded, about the model that reads each round. */
  const roundLines = (reviewId: string) =>
    env.tasks
      .timeline(reviewId)
      .filter((event) => event.data?.news === true)
      .map((event) => event.text)
      .filter((text) => text.includes("reads this round"));
  return {
    ...env,
    open,
    opened,
    levels,
    spent,
    textOnly,
    onOpen,
    builder,
    builderId,
    holds,
    review,
    roundLines,
  };
}

/** The builder's record after a pass at `PASSED`, whose live proof no reviewer has read. */
const PASS: Partial<TaskDelivery> = {
  reviewVerdict: "pass",
  reviewSha: PASSED,
  reviewChange: READING,
  reviewLines: { added: 4, deleted: 2 },
  reviewedAt: 1,
  liveValidation: { ...noSurfaceProof(PASSED), reviews: [] },
};

describe("the model a new review reads on after a pass", () => {
  it.each([
    { name: "the commit that passed", head: PASSED, reading: READING, model: SOL },
    { name: "a new commit with the same change", head: LATER, reading: READING, model: SOL },
    {
      name: "a new commit with other code in as many lines",
      head: LATER,
      reading: EDITED,
      model: ASTRA,
    },
    { name: "the commit that passed, its change unreadable", head: PASSED, model: SOL },
    {
      name: "a new commit, the change unreadable at both",
      head: LATER,
      delivery: { reviewChange: undefined },
      model: ASTRA,
    },
    {
      name: "the commit a later review found something in",
      head: PASSED,
      reading: READING,
      delivery: { reviewVerdict: "findings" as const },
      model: ASTRA,
    },
    {
      name: "the commit that passed, with a model the captain named",
      head: PASSED,
      reading: READING,
      shape: { override_model_id: keyOf(ASTRA) },
      model: ASTRA,
    },
    {
      name: "the commit that passed, with a model a standing direction calls for",
      head: PASSED,
      reading: READING,
      pick: { mode: "prefer" as const, key: keyOf(ASTRA) },
      model: ASTRA,
    },
    {
      name: "the commit that passed, with a model pinned in Settings",
      head: PASSED,
      reading: READING,
      pins: [ASTRA],
      model: ASTRA,
    },
    {
      name: "the commit that passed, built on the provider that serves Sol",
      head: PASSED,
      reading: READING,
      builtOn: ASTRA,
      model: OPUS,
    },
  ])("reads $name on $model.id", async ({ head, reading, model, delivery, shape, ...options }) => {
    const env = await reported(options);
    seedDelivery(env.tasks, env.builderId, { ...PASS, ...delivery });
    env.holds(head, reading ?? null);
    vi.mocked(env.workspace.changeLines).mockResolvedValue({ added: 4, deleted: 2 } as never);

    const reviewId = await env.review(shape);

    expect(env.specs.at(-1)?.model).toEqual(model);
    expect(env.tasks.get(reviewId)?.model).toBe(keyOf(model));
    expect(env.roundLines(reviewId)).toEqual(
      model === SOL
        ? [expect.stringContaining("already passed review and has not changed since")]
        : [],
    );
  });
});

describe("the model an open review's next round reads on", () => {
  /** A review, on Astra by default, that passed the code and stays open for the live proof. */
  async function passedOnAstra(
    options: Parameters<typeof reported>[0] = {},
    shape: Pick<WorkShape, "override_model_id"> = {},
    reviewer = ASTRA,
  ) {
    const env = await reported(options);
    env.holds(PASSED, READING);
    seedDelivery(env.tasks, env.builderId, {
      liveValidation: { ...noSurfaceProof(PASSED), runs: [], reviews: [] },
    });
    const reviewId = await env.review(shape);
    expect(env.specs.at(-1)?.model).toEqual(reviewer);
    /** The reviewer's newest conversation passes the code and leaves the live proof open. */
    const passes = async () => {
      const spec = env.specs.length - 1;
      await reviewTurn(env, env.opened[spec] as FakeCrewmate, spec, reviewId, "Passed the code.", {
        code: "clear",
        verdict: "inconclusive",
        reason: "The live proof does not show it yet.",
      });
    };
    await passes();
    expect(env.tasks.get(env.builderId)?.delivery?.reviewVerdict).toBe("pass");
    expect(env.tasks.get(reviewId)?.status).toBe("active");
    /** The builder records a proof run at `head` and reports it, which returns it to the reviewer. */
    const returns = async (head: string, reading: string) => {
      env.holds(head, reading);
      const kept = env.tasks.get(env.builderId)?.delivery?.liveValidation;
      const [run] = noSurfaceProof(head).runs;
      if (!kept || !run) throw new Error("The builder has no live validation to add a run to.");
      const revision = kept.runs.length + 1;
      seedDelivery(env.tasks, env.builderId, {
        liveValidation: {
          ...kept,
          runs: [...kept.runs, { ...run, id: `run-${revision}`, revision }],
        },
      });
      await reportTurn(env.builder, env.builderId, `${REPORT} Proof run ${revision}.`);
      await tick();
    };
    const kept = keepImages(randomUUID(), [solidPng(40, 200, 120)]);
    const images = loadImages(kept);
    const sendsPicture = () =>
      env.supervisor.steer.steerCrewmate(reviewId, "Compare it with this.", "captain", {
        images,
        attachments: kept,
      });
    /** The pictures each prompt of a conversation carried, by their bytes. */
    const picturesOf = (crewmate: FakeCrewmate | undefined) =>
      crewmate?.promptImageCalls.map((sent) => sent?.map(({ data }) => data));
    const picture = images.map(({ data }) => data);
    return { ...env, reviewId, passes, returns, sendsPicture, picturesOf, picture };
  }

  it("moves to Sol for the passed commit, and back to Astra once the code changed", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: SOL });
    expect(env.tasks.get(env.reviewId)?.model).toBe(keyOf(SOL));
    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.opened[1]?.dispose).toHaveBeenCalled();
    expect(
      env.db
        .prepare("SELECT model FROM routing_decisions WHERE task_id = ? ORDER BY id DESC LIMIT 1")
        .get(env.reviewId),
    ).toMatchObject({ model: SOL.id });
    await env.passes();

    await env.returns(LATER, EDITED);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[3]?.promptCalls).toHaveLength(1);
    expect(env.opened[3]?.promptCalls[0]).toContain(LATER);
    expect(env.roundLines(env.reviewId)).toEqual([
      expect.stringMatching(/gpt-6\.2-sol reads this round: the code already passed/),
      expect.stringMatching(/gpt-6\.3-astra reads this round: no passed review covers/),
    ]);
  });

  it("keeps Astra for a message that returns no work", async () => {
    const env = await passedOnAstra();
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
  });

  it("leaves Sol for a message that arrives once the builder's code changed", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.holds(LATER, EDITED);
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();

    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[3]?.promptCalls).toHaveLength(1);
  });

  it("keeps Sol for changed code when no other model can read it, and later messages arrive", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.levels[keyOf(ASTRA)] = [];
    env.levels[keyOf(OPUS)] = [];
    env.levels[keyOf(SOL)] = ["high"];
    env.holds(LATER, EDITED);
    for (const [index, words] of ["Say what you read.", "Say what it changes."].entries()) {
      await env.supervisor.steer.steerCrewmate(env.reviewId, words);
      await tick();
      expect(env.opened).toHaveLength(3);
      expect(env.opened[2]?.promptCalls).toHaveLength(2 + index);
      expect(env.opened[2]?.promptCalls.at(-1)).toContain(words);
      await reportTurn(env.opened[2] as FakeCrewmate, env.reviewId, "Said it.");
    }
  });

  it("reads messages that arrive during one look in one turn on the model it settles", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.holds(LATER, EDITED);
    await Promise.all([
      env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last."),
      env.supervisor.steer.steerCrewmate(env.reviewId, "Then say what it changes."),
    ]);
    await tick();

    expect(env.opened).toHaveLength(4);
    expect(env.opened[3]?.promptCalls).toHaveLength(1);
    expect(env.opened[3]?.promptCalls[0]).toContain("Say which file you read last.");
    expect(env.opened[3]?.promptCalls[0]).toContain("Then say what it changes.");
  });

  it("reads the round on Astra again when Sol does not open", async () => {
    const env = await passedOnAstra();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    env.onOpen.set(keyOf(SOL), () => {
      throw new Error("The model did not open.");
    });
    await env.returns(PASSED, READING);

    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.opened[2]?.promptCalls[0]).toContain("Proof run 1.");
    expect(env.tasks.get(env.reviewId)?.model).toBe(keyOf(ASTRA));
    expect(env.roundLines(env.reviewId)).toEqual([]);
  });

  it("reads the round on the open model when the look at the models fails", async () => {
    const env = await passedOnAstra();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(env.router as unknown as Router, "reviewerModels").mockImplementationOnce(() => {
      throw new Error("no reading");
    });
    await env.returns(PASSED, READING);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
  });

  it("goes back to Astra when the code changes while Sol opens", async () => {
    const env = await passedOnAstra();
    env.onOpen.set(keyOf(SOL), () => env.holds(LATER, EDITED));
    await env.returns(PASSED, READING);

    expect(env.opened[2]?.promptCalls).toHaveLength(0);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[3]?.promptCalls).toHaveLength(1);
    expect(env.roundLines(env.reviewId)).toEqual([]);
  });

  /** A review on Sol whose code changed, with a text-only model as the only usual reviewer. */
  async function changedForTextOnly() {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.levels[keyOf(ASTRA)] = [];
    env.levels[keyOf(OPUS)] = [];
    env.levels[keyOf(TERRA)] = ["high"];
    env.holds(LATER, EDITED);
    return env;
  }

  it.each([
    { name: "a picture", pictures: 1, model: SOL },
    { name: "words alone", pictures: 0, model: TERRA },
  ])("reads $name for changed code on a model that takes it", async ({ pictures, model }) => {
    const env = await changedForTextOnly();
    if (pictures) await env.sendsPicture();
    else await env.supervisor.steer.steerCrewmate(env.reviewId, "Compare it with this.");
    await tick();

    expect(env.specs.at(-1)?.model).toEqual(model);
    expect(env.opened.at(-1)?.promptCalls.at(-1)).toContain("Compare it with this.");
    expect(env.picturesOf(env.opened.at(-1))?.at(-1)).toEqual(pictures ? env.picture : undefined);
    expect(env.tasks.get(env.reviewId)?.status).toBe("active");
  });

  it.each([
    { model: SOL, lines: [] },
    { model: ASTRA, lines: [expect.stringMatching(/astra .*no passed review/)] },
  ])(
    "reads a picture sent while a text-only model opens on $model.id",
    async ({ model, lines }) => {
      const env = await changedForTextOnly();
      let open: () => void = () => undefined;
      env.onOpen.set(keyOf(TERRA), () => new Promise<void>((resolve) => (open = resolve)));
      await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
      await tick();
      expect(env.specs.at(-1)?.model).toEqual(TERRA);
      if (model === ASTRA) env.levels[keyOf(ASTRA)] = ["high"];
      const sent = env.sendsPicture();
      await tick();
      open();
      await sent;
      await tick();

      const [textOnly, reader] = env.opened.slice(3);
      expect(textOnly?.promptCalls).toHaveLength(0);
      expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model });
      expect(reader?.promptCalls).toHaveLength(1);
      expect(reader?.promptCalls[0]).toContain("Say which file you read last.");
      expect(reader?.promptCalls[0]).toContain("Compare it with this.");
      expect(env.picturesOf(reader)).toEqual([env.picture]);
      expect(env.roundLines(env.reviewId).slice(1)).toEqual(lines);
    },
  );

  it("keeps a picture waiting while no model that reads it can take the review", async () => {
    const env = await changedForTextOnly();
    env.spent.push({ ...SOL, left: 0 }, { ...TERRA, left: 60 });
    let open: () => void = () => undefined;
    env.onOpen.set(keyOf(TERRA), () => new Promise<void>((resolve) => (open = resolve)));
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();
    const sent = env.sendsPicture();
    await tick();
    open();
    await sent;
    await tick();
    const sweeps = async () => {
      await env.supervisor.watch.sweepTaskLane(env.reviewId, Date.now());
      await tick();
    };
    await sweeps();

    expect(env.tasks.get(env.reviewId)?.status).toBe("active");
    expect(env.opened).toHaveLength(4);
    expect(env.opened[3]?.promptCalls).toHaveLength(0);
    expect(
      env.events.filter(
        (event) =>
          event.type === "firstmate_note" &&
          event.taskId === env.reviewId &&
          event.text.includes("cannot read its picture"),
      ),
    ).toHaveLength(1);
    expect(env.roundLines(env.reviewId)).toHaveLength(1);

    env.spent.length = 0;
    await sweeps();
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: SOL });
    expect(env.opened[4]?.promptCalls).toHaveLength(1);
    expect(env.opened[4]?.promptCalls[0]).toContain("Say which file you read last.");
    expect(env.opened[4]?.promptCalls[0]).toContain("Compare it with this.");
    expect(env.picturesOf(env.opened[4])).toEqual([env.picture]);
  });

  it("reads a picture that waited over a restart on a model that takes it", async () => {
    const env = await changedForTextOnly();
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();
    expect(env.tasks.get(env.reviewId)?.model).toBe(keyOf(TERRA));
    await env.sendsPicture();
    await env.supervisor.disposeAll();
    const before = env.opened.length;

    const again = reboot(
      { paths: env.paths, db: env.db, workspace: env.workspace as never },
      env.open,
      { specs: env.specs, router: env.router as unknown as Router },
    );
    await again.watch.sweepTaskLane(env.reviewId, Date.now());
    await tick();

    const [resumed, reader] = env.opened.slice(before);
    expect(resumed?.promptCalls).toHaveLength(0);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: SOL });
    expect(env.picturesOf(reader)?.at(-1)).toEqual(env.picture);
    await again.disposeAll();
  });

  it("reads a picture sent after the round moved to a text-only model on one that takes it", async () => {
    const env = await changedForTextOnly();
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();
    const textOnly = env.opened[3] as FakeCrewmate;
    expect(textOnly.promptCalls).toHaveLength(1);
    await env.sendsPicture();
    await reportTurn(textOnly, env.reviewId, "Said it.");
    await tick();

    expect(textOnly.promptCalls).toHaveLength(1);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: SOL });
    expect(env.picturesOf(env.opened.at(-1))).toEqual([env.picture]);
    expect(env.roundLines(env.reviewId).at(-1)).toMatch(
      /gpt-6\.2-sol reads this round: .*cannot read the pictures/,
    );
  });

  it("leaves Sol for the passed code when a message brings a picture Sol cannot read", async () => {
    const env = await passedOnAstra();
    env.textOnly.add(SOL.id);
    await env.returns(PASSED, READING);
    await env.passes();
    await env.sendsPicture();
    await tick();

    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.picturesOf(env.opened.at(-1))).toEqual([env.picture]);
  });

  it("leaves Sol for the passed code once Sol's allowance is nearly spent", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.spent.push({ ...ASTRA, left: 60 }, { ...SOL, left: 8 });
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();

    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[3]?.promptCalls).toHaveLength(1);
    expect(env.roundLines(env.reviewId).at(-1)).toMatch(
      /gpt-6\.3-astra reads this round: .*cannot take it now/,
    );
  });

  it("keeps Astra for the passed commit while Sol's allowance is nearly spent", async () => {
    const env = await passedOnAstra();
    env.spent.push({ ...ASTRA, left: 60 }, { ...SOL, left: 8 });
    await env.returns(PASSED, READING);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
    expect(env.roundLines(env.reviewId)).toEqual([]);
  });

  it("keeps Sol for the passed code while its allowance lasts", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();

    expect(env.opened).toHaveLength(3);
    expect(env.opened[2]?.promptCalls).toHaveLength(2);
  });

  it("reads changed code on Astra when the app restarted while it waited", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.supervisor.steer.steerCrewmate(env.builderId, "Await the second flush too.");
    await tick();
    await env.returns(LATER, EDITED);
    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    await env.supervisor.disposeAll();

    const again = reboot(
      { paths: env.paths, db: env.db, workspace: env.workspace as never },
      env.open,
      {
        specs: env.specs,
        router: env.router as unknown as Router,
      },
    );
    await again.watch.sweepTaskLane(env.reviewId, Date.now());
    await tick();

    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened.at(-1)?.promptCalls).toHaveLength(1);
    expect(env.opened.at(-1)?.promptCalls[0]).toContain(LATER);
    expect(
      env.opened.filter((one) => one.promptCalls.some((text) => text.includes(LATER))),
    ).toEqual([env.opened.at(-1)]);
    await again.disposeAll();
  });

  it("carries on with changed code on Astra in the new conversation of a full one", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    for (const full of [2, 3]) {
      const crewmate = env.opened[full] as FakeCrewmate;
      const error = "This request exceeds the context window.";
      crewmate.emit({ type: "turn_failed", taskId: env.reviewId, error, contextOverflow: true });
      crewmate.emit({ type: "turn_end", taskId: env.reviewId });
      crewmate.finishPrompt();
      await tick();
    }
    expect(env.specs.map((spec) => spec.model).slice(2)).toEqual([SOL, SOL]);
    env.holds(LATER, EDITED);
    await env.supervisor.turns.unstick(env.reviewId, "restart");
    await tick();

    expect(env.opened[4]?.promptCalls).toHaveLength(0);
    expect(env.specs.at(-1)).toMatchObject({ taskId: env.reviewId, model: ASTRA });
    expect(env.opened[5]?.promptCalls).toHaveLength(1);
  });

  it("opens nothing for a review closed while its next round's model is looked at", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    await env.passes();
    env.holds(LATER, EDITED);
    let answer: (reading: string) => void = () => undefined;
    vi.mocked(env.workspace.reviewChangeReading).mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await env.supervisor.steer.steerCrewmate(env.reviewId, "Say which file you read last.");
    await tick();
    await env.supervisor.settling.closing.closeTask(env.reviewId, {
      status: "dropped",
      reason: "discarded",
      actor: "captain",
    });
    expect(env.tasks.get(env.reviewId)?.status).not.toBe("active");
    answer(EDITED);
    await tick();

    expect(env.opened).toHaveLength(3);
    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.roundLines(env.reviewId)).toHaveLength(1);
  });

  it("keeps the open model when a pin saved since would take the round from Sol", async () => {
    const env = await passedOnAstra();
    env.levels[keyOf(TERRA)] = ["high"];
    new SettingsStore(env.db).setRoutingSettings({ dynamicRouting: true, pins: [TERRA] });
    await env.returns(PASSED, READING);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
  });

  it("keeps a reviewer on another provider when routing would now pick a Codex model", async () => {
    const env = await passedOnAstra({ builtOn: ASTRA }, {}, OPUS);
    env.levels[keyOf(OPUS)] = [];
    await env.returns(PASSED, READING);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
  });

  it("keeps the open model for changed code when routing would now pick another", async () => {
    const env = await passedOnAstra();
    env.levels[keyOf(ASTRA)] = [];
    env.levels[keyOf(SOL)] = ["high"];
    await env.returns(LATER, EDITED);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
  });

  it.each([
    { name: "the captain named", shape: { override_model_id: keyOf(ASTRA) }, options: {} },
    {
      name: "a standing direction calls for",
      shape: {},
      options: { pick: { mode: "prefer" as const, key: keyOf(ASTRA) } },
    },
    { name: "is pinned in Settings", shape: {}, options: { pins: [ASTRA] } },
  ])("keeps the model $name for the passed commit", async ({ shape, options }) => {
    const env = await passedOnAstra(options, shape);
    await env.returns(PASSED, READING);

    expect(env.opened).toHaveLength(2);
    expect(env.opened[1]?.promptCalls).toHaveLength(2);
    expect(env.tasks.get(env.reviewId)?.model).toBe(keyOf(ASTRA));
  });

  it("reads changed code on Astra when it came back while Sol was still reading", async () => {
    const env = await passedOnAstra();
    await env.returns(PASSED, READING);
    expect(env.specs.at(-1)?.model).toEqual(SOL);
    await env.supervisor.steer.steerCrewmate(env.builderId, "Await the second flush too.");
    await tick();
    await env.returns(LATER, EDITED);
    expect(env.opened[2]?.promptCalls).toHaveLength(1);

    await reportTurn(env.opened[2] as FakeCrewmate, env.reviewId, "Read the proof.");
    await tick();

    expect(env.opened[2]?.promptCalls).toHaveLength(1);
    expect(env.specs.at(-1)?.model).toEqual(ASTRA);
    expect(env.opened[3]?.promptCalls[0]).toContain(LATER);
  });
});

describe("passedReviewModel", () => {
  const reading = (
    choice: { provider: string; id: string } | undefined,
    sol: { miss?: string; band?: "room" | "near_floor" | "credits" } | undefined,
  ) => ({
    usual: { result: { ...(choice ? { choice } : {}) } },
    models: [
      { ref: OPUS, miss: "it cannot take the review now", band: "near_floor" },
      ...(sol
        ? [{ ref: SOL, band: sol.band ?? "room", ...(sol.miss ? { miss: sol.miss } : {}) }]
        : []),
    ],
  });

  it("answers Sol when the usual reviewer is another Codex model", () => {
    expect(passedReviewModel(reading(ASTRA, {}) as never)).toBe(keyOf(SOL));
  });

  it.each([
    { name: "the usual reviewer is on another provider", choice: OPUS, sol: {} },
    { name: "no model can take the review", choice: undefined, sol: {} },
    { name: "Sol is not placed at a level", choice: ASTRA, sol: undefined },
    { name: "Sol's allowance is spent", choice: ASTRA, sol: { miss: "its allowance is spent" } },
    {
      name: "Sol's allowance is nearly spent",
      choice: ASTRA,
      sol: { band: "near_floor" as const },
    },
    { name: "Sol runs on credits", choice: ASTRA, sol: { band: "credits" as const } },
  ])("answers nothing when $name", ({ choice, sol }) => {
    expect(passedReviewModel(reading(choice, sol) as never)).toBeUndefined();
  });
});
