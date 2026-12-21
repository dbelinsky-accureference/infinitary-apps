import { z } from "zod";
import { cardSectionAskSchema, cardSectionDeclarationSchema } from "./cardSections";
import { RUNBOOK_WAKES } from "./pullComments";
import { readerOfferDeclarationSchema } from "./readerOffers";

/**
 * A choice a runbook offers while it is on (docs/runbooks.md, "Built-ins"):
 * batched pull requests are a project's choice only while an enabled runbook
 * offers them. The host never names the runbook that offers; a personal copy
 * keeps the offer.
 */
export const BATCHED_PULL_REQUESTS_OFFER = "batched-pull-requests";

/**
 * The move's space line offers Look for space to free only while an enabled
 * runbook offers a disk look (docs/devices.md, "The Ready list").
 */
export const CLEANUP_LOOK_OFFER = "cleanup-look";

/**
 * The home reads no computer's file change service, and so raises no card or
 * note about it, unless an enabled runbook offers the watch (docs/fseventsd.md).
 */
export const FSEVENTSD_WATCH_OFFER = "fseventsd-watch";

/** Every choice a runbook may offer: the host's closed list. */
export const RUNBOOK_OFFERS = [
  BATCHED_PULL_REQUESTS_OFFER,
  CLEANUP_LOOK_OFFER,
  FSEVENTSD_WATCH_OFFER,
] as const;
export type RunbookOffer = (typeof RUNBOOK_OFFERS)[number];

/** Only closed facts already carried by a task may select prompt guidance. */
export const runbookMatchSchema = z.strictObject({
  kind: z.array(z.string()).optional(),
  place: z.array(z.enum(["project", "personal"])).optional(),
  delivery: z.array(z.string()).optional(),
  care: z.array(z.string()).optional(),
  backend: z.array(z.string()).optional(),
  project: z.array(z.string()).optional(),
  /** Whether the task is a side-effect task (`shape.side_effect`, docs/task-graph.md). */
  sideEffect: z.array(z.boolean()).optional(),
  /** Whether the task is an unsafe data reader (`shape.unsafe_data_reader`, docs/agents-reach.md). */
  reader: z.array(z.boolean()).optional(),
});
export type RunbookFacts = {
  kind: string;
  place: "project" | "personal";
  delivery: string;
  care: string;
  backend: string;
  project?: string;
  /** Absent reads as false: a caller that knows no task knows no side-effect task. */
  sideEffect?: boolean;
  /** Absent reads as false, as `sideEffect` does. */
  reader?: boolean;
};
/**
 * A naming runbook's data (docs/runbooks.md, "Built-ins"): the app holds no
 * naming convention of its own, so every name it checks or composes reads
 * the active runbook's.
 */
export const namingRuleSchema = z.strictObject({
  /** A commit subject or a pull request title must match it. */
  pattern: z.string(),
  /** What a refused name's author is told to do instead. */
  message: z.string(),
  /** The name of a commit the app writes itself; `{summary}` stands for its plain summary. */
  compose: z
    .string()
    .regex(/\{summary\}/)
    .optional(),
  /** Each footer of a pull request's own text that its squash commit message carries. */
  footer: z.string().optional(),
});
export type NamingRule = z.infer<typeof namingRuleSchema>;
/** One crew section: a text file, served when the task's facts match its selector. */
export const runbookSectionSchema = z.strictObject({
  file: z.string(),
  when: runbookMatchSchema.optional(),
  /**
   * The card sections every story of a crewmate served this section gives
   * (docs/runbooks.md, "Card sections"): once a conversation was served it,
   * the host refuses a story without one, so the ask is kept as a fact and
   * never parsed from the section's words.
   */
  asks: z.array(cardSectionAskSchema).max(8).optional(),
});
export type RunbookSection = z.infer<typeof runbookSectionSchema>;
/**
 * The two seats a runbook's roles replace the built-in rules of
 * (docs/runbooks.md, "Roles"): the first mate's and the crew's.
 */
export const RUNBOOK_ROLE_SIDES = ["firstmate", "crew"] as const;
export type RunbookRoleSide = (typeof RUNBOOK_ROLE_SIDES)[number];

/**
 * A role file's largest size in bytes, by side (docs/runbooks.md, "Roles").
 * Each is what the seat's prompt budget (`tests/helpers/promptBudget.ts`)
 * leaves once the rails text, the tool list and the rest of the seat's
 * served text are counted, so a role at the limit keeps the seat inside the
 * budget the built-in rules are held to; the fixed-context tests read the
 * seat at this limit. A role or an update that would need more lowers a
 * limit or trims a text, never raises a budget.
 */
export const RUNBOOK_ROLE_MAX_BYTES: Readonly<Record<RunbookRoleSide, number>> = {
  firstmate: 8_192,
  crew: 30_720,
};

/**
 * The role files a runbook declares (docs/runbooks.md, "Roles"): each a
 * plain-text file whose words replace the built-in rules of its side while
 * the runbook is the selected role provider.
 */
export const runbookRolesSchema = z
  .strictObject({
    firstmate: z.string().min(1).optional(),
    crew: z.string().min(1).optional(),
  })
  .refine((roles) => roles.firstmate !== undefined || roles.crew !== undefined, {
    // i18n-exempt: an admission refusal, shown as the row's error as every runbook's refusal is
    message: "A runbook's roles name a first mate role, a crew role or both.",
  });
export type RunbookRoles = z.infer<typeof runbookRolesSchema>;

/** The sides a runbook's roles replace, in the order the row names them. */
export function roleSidesOf(manifest: { roles?: RunbookRoles }): RunbookRoleSide[] {
  return RUNBOOK_ROLE_SIDES.filter((side) => manifest.roles?.[side] !== undefined);
}

/** A runbook's id: its folder's name in lower-case words joined by hyphens. */
export const runbookIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const runbookManifestSchema = z.strictObject({
  id: runbookIdSchema,
  name: z.string().min(1),
  description: z.string(),
  author: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  panels: z.array(z.string()).optional(),
  firstmate: z.string().optional(),
  /**
   * The moment the first mate reads its first-mate guide, as the one line
   * the guide index serves in its place (docs/runbooks.md, "Serving and
   * switches"); absent, the description stands in.
   */
  firstmateWhen: z.string().min(1).optional(),
  crew: z.union([runbookSectionSchema, z.array(runbookSectionSchema)]).optional(),
  skills: z.string().optional(),
  parts: z.string().optional(),
  projects: z.array(z.string()).optional(),
  replaces: z.string().optional(),
  naming: namingRuleSchema.optional(),
  /** Off until its switch is turned on, for a runbook that ships as an experiment. */
  startsOff: z.literal(true).optional(),
  /**
   * The host's wakes this runbook asks for while it is on, such as new
   * comments on a pull request (`RUNBOOK_WAKES`, docs/runbooks.md "Built-ins").
   */
  wakes: z.array(z.enum(RUNBOOK_WAKES)).optional(),
  /** The choices this runbook offers while it is on (`RUNBOOK_OFFERS`). */
  offers: z.array(z.enum(RUNBOOK_OFFERS)).optional(),
  /** The merge card sections this runbook declares in its own files (docs/runbooks.md, "Card sections"). */
  cardSections: z.array(cardSectionDeclarationSchema).max(8).optional(),
  /**
   * The kinds of task an unsafe data reader may propose from an open issue,
   * with the choices its row gives the captain (docs/runbooks.md, "Reader offers").
   */
  readerOffers: z.array(readerOfferDeclarationSchema).max(8).optional(),
  /**
   * The role files that replace the built-in first mate's and crew's rules
   * while this runbook is the selected role provider (docs/runbooks.md, "Roles").
   */
  roles: runbookRolesSchema.optional(),
});
export type RunbookManifest = z.infer<typeof runbookManifestSchema>;
export const runbookViewSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  path: z.string().optional(),
  source: z.enum(["builtin", "installed", "personal"]).optional(),
  error: z.string().optional(),
  /**
   * The organization's policy keeps the person's own runbooks from being
   * served (`disablePersonalResources`, docs/managed-policy.md): a personal
   * one shows why, quietly, with no switch.
   */
  policyOff: z.literal(true).optional(),
  /**
   * The organization's policy locks this runbook on or off (`runbooks`,
   * docs/managed-policy.md): it shows its state and who set it, with no switch.
   */
  policyLocked: z.literal(true).optional(),
  /**
   * The name of the runbook the policy keeps on in this built-in's place
   * (`runbooks`, docs/managed-policy.md): the built-in is kept off, and its
   * row says which runbook replaces it, with no switch.
   */
  policyReplacedBy: z.string().optional(),
  /**
   * The panels it shows on the rail while it is on (docs/runbooks.md,
   * "Panels"), each by its panel id and title; absent when it lists none.
   */
  panels: z.array(z.strictObject({ id: z.string(), title: z.string() })).optional(),
  /**
   * Its roles (docs/runbooks.md, "Roles"): the sides whose built-in rules it
   * replaces, whether they replace them now, and the runbook that keeps them
   * from it. Absent for a runbook with no roles.
   */
  roles: z
    .strictObject({
      sides: z.array(z.enum(RUNBOOK_ROLE_SIDES)).min(1),
      /**
       * serving: its roles replace the built-in rules now. off: they do not,
       * as its switch or the policy says. held: it is on, but the runbooks
       * `heldBy` names, which the policy keeps on, keep its roles from
       * serving. failed: it cannot be read, so the built-in rules serve.
       */
      state: z.enum(["serving", "off", "held", "failed"]),
      /** The names of the runbooks that keep its roles from serving, when `state` is held. */
      heldBy: z.array(z.string()).min(1).optional(),
    })
    .optional(),
});
export type RunbookView = z.infer<typeof runbookViewSchema>;
export const runbookStateSchema = z.record(z.string(), z.boolean());

/**
 * A runbook panel's id (docs/runbooks.md, "Panels"): its runbook's and its
 * folder's names. A runbook that replaces a built-in names it by the
 * built-in's id, so a copy keeps the captain's place for the built-in's panel.
 */
export function runbookPanelId(
  manifest: Pick<RunbookManifest, "id" | "replaces">,
  folder: string,
): string {
  const name =
    folder
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .pop() ?? folder;
  return `${manifest.replaces ?? manifest.id}-${name}`;
}

/**
 * Where a runbook's panel keeps its saved data: its own runbook's id and
 * folder, never the id it shows under, so a panel holding that id, or a copy
 * of the same runbook, never reads or loses another's data. The colon is
 * outside every panel id.
 */
export function runbookPanelSlice(runbookId: string, folder: string): string {
  return `${runbookId}:${folder}`;
}

export function crewSectionsOf(manifest: Pick<RunbookManifest, "crew">): RunbookSection[] {
  if (!manifest.crew) return [];
  return Array.isArray(manifest.crew) ? manifest.crew : [manifest.crew];
}

/** An absent selector is unrestricted; an empty selector deliberately matches nothing. */
export function runbookMatches(
  when: z.infer<typeof runbookMatchSchema> | undefined,
  facts: RunbookFacts,
): boolean {
  return (
    !when ||
    Object.entries(when).every(([key, values]) =>
      (values as readonly (string | boolean)[]).includes(
        key === "sideEffect" || key === "reader"
          ? facts[key] === true
          : (facts[key as keyof RunbookFacts] ?? ""),
      ),
    )
  );
}

/** Plain files travel with the session; no path on the home is assumed to exist on a work computer. */
export const runbookSkillFilesSchema = z.strictObject({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  files: z.record(z.string(), z.string()),
});
export type RunbookSkillFiles = z.infer<typeof runbookSkillFilesSchema>;

/**
 * A runbook the home served a crew session, by id and where it came from,
 * so the computer that runs the session can hold it to its own policy's
 * `runbooks` locks and `disablePersonalResources` (`sessionPolicy`).
 */
export const servedRunbookSchema = z.strictObject({
  id: runbookIdSchema,
  source: z.enum(["builtin", "installed", "personal"]),
});
export type ServedRunbook = z.infer<typeof servedRunbookSchema>;
