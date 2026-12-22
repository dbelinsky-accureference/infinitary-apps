import { describe, expect, it } from "vitest";
import {
  type EffectivePolicy,
  type ManagedPolicyValues,
  managedPolicySchema,
  NO_POLICY,
  POLICY_KEY_RULES,
  type PolicySource,
  policyOf,
  strictestPolicy,
} from "./managedPolicy";

/**
 * The required hook answers key's merge (docs/managed-policy.md, "The
 * strictest value wins"; the required hook answers spec, phase 1 clause 1):
 * a choice of `everywhere` before `windows`, so any source naming
 * `everywhere`, an unreadable source and a choice this version does not
 * know each come to `everywhere`, while no read source naming the key
 * leaves it off. A bounded check on the real merge over every list of up to
 * three sources, and every pair of a task's two policies, the expected
 * value worked out here from those sentences.
 */

/** What the named values come to by those sentences: none is off, only `windows` is `windows`. */
function chosen(named: readonly unknown[]): string | null {
  const values = named.filter((value) => typeof value === "string");
  if (values.length === 0) return null;
  return values.every((value) => value === "windows") ? "windows" : "everywhere";
}

const requirement = (policy: object | null | undefined): unknown =>
  (policy as Record<string, unknown> | null | undefined)?.requireHookAnswers;

const base = {
  kind: "file",
  location: "/policy",
  unknownKeys: [],
  unknownValues: [],
} satisfies Partial<PolicySource>;

describe("the required hook answers choice", () => {
  it("is a choice in the shipped table, everywhere first", () => {
    expect((POLICY_KEY_RULES as Record<string, unknown>).requireHookAnswers).toEqual({
      kind: "choice",
      choices: ["everywhere", "windows"],
    });
  });

  it("for every list of up to three sources, in every order", () => {
    const sources: PolicySource[] = [{ ...base, state: "unreadable", values: {} }];
    for (const requireHookAnswers of [undefined, "everywhere", "windows", "later"])
      sources.push({
        ...base,
        state: "read",
        values: (requireHookAnswers === undefined
          ? {}
          : { requireHookAnswers }) as ManagedPolicyValues,
      });
    const want = (list: readonly PolicySource[]) =>
      list.some((source) => source.state === "unreadable")
        ? "everywhere"
        : chosen(list.map((source) => requirement(source.values)));
    let cases = 0;
    const wrong: string[] = [];
    const check = (list: PolicySource[]) => {
      cases++;
      const actual = requirement(policyOf(list).effective);
      if (actual !== want(list) && wrong.length < 5)
        wrong.push(JSON.stringify({ list: list.map((s) => [s.state, s.values]), actual }));
    };
    let lists: PolicySource[][] = [[]];
    check([]);
    for (let length = 1; length <= 3; length++) {
      lists = lists.flatMap((list) => sources.map((source) => [...list, source]));
      for (const list of lists) check(list);
    }
    expect(wrong).toEqual([]);
    expect(cases).toBe(1 + 5 + 5 ** 2 + 5 ** 3);
  });

  it("reads an older computer's report, which names no such key, as off", () => {
    const older = managedPolicySchema.parse({
      sources: [{ ...base, state: "read", values: { disableBrowser: true } }],
      effective: { disableBrowser: true },
    });
    expect(requirement(older.effective)).toBeNull();
  });

  it("a task's two policies, for every pair either way round", () => {
    const every: (EffectivePolicy | null)[] = [null];
    for (const requireHookAnswers of [null, "everywhere", "windows", "later"])
      every.push({ ...NO_POLICY, requireHookAnswers } as EffectivePolicy);
    for (const home of every)
      for (const computer of every) {
        const wanted = chosen([requirement(home), requirement(computer)]);
        expect(requirement(strictestPolicy([home, computer]))).toBe(wanted);
        expect(requirement(strictestPolicy([computer, home]))).toBe(wanted);
      }
  });
});
