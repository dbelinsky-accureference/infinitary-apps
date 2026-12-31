import type { Scenario } from "../mockProvider";

/** A crew shell that writes down which process started it and its own number, then stays. */
export const STARTER_PARENT_MARKER = "say who started your shell";
export const STARTER_PARENT_FILE = ".shell-parent";

export const processStarter: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (isFirstmate || !wantsStream || hasToolResults) return undefined;
    if (!latestUserTail.includes(STARTER_PARENT_MARKER)) return undefined;
    return {
      calls: [
        {
          name: "bash",
          args: { command: `echo $PPID $$ > ${STARTER_PARENT_FILE}; sleep 600`, background: true },
        },
      ],
    };
  };
