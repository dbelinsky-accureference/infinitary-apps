import type { HookRun } from "@shared/hooks";
import { clientHookKey } from "./claudePermissionMode";

/**
 * A Claude crewmate's hooks with each organization's hook the client's own
 * managed tier already runs left out (docs/hooks.md, "An organization's
 * hooks"), so while hook answers are not required the same command never
 * gates one call twice. One the policy wrote in a way Infinitary refuses
 * stays, since its refusal is the stop. While hook answers are required
 * every one stays, read again at each call, and the client runs its own
 * as well, since the client's rules would let a call run on an answer
 * Infinitary refuses (docs/hooks.md, "Required hook answers").
 */
export function clientRunsOnce(
  runs: () => readonly HookRun[],
  clientHooks: readonly string[] | undefined,
  required: () => boolean,
): () => readonly HookRun[] {
  if (!clientHooks || clientHooks.length === 0) return runs;
  const held = new Set(clientHooks);
  return () =>
    runs().filter(
      (hook) =>
        required() ||
        !hook.organization ||
        hook.refuse !== undefined ||
        !held.has(
          clientHookKey(
            hook.event,
            hook.matcher,
            hook.parts.map((part) => (typeof part === "string" ? part : "")).join(""),
          ),
        ),
    );
}
