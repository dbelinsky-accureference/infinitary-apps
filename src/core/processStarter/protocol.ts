/** What the app and its starter process (./starterProcess.ts) say to each other. */

export type StartRequest = {
  file: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached: boolean;
  stdin: "pipe" | "ignore";
};

export type StreamName = "stdout" | "stderr";

export type StarterRequest =
  | ({ type: "start"; id: number } & StartRequest)
  /** The app has the program's number: the starter lets it run. */
  | { type: "go"; id: number }
  | { type: "input"; id: number; data: string | undefined }
  | { type: "kill"; id: number; signal: NodeJS.Signals }
  /** The app has taken this much output; the starter reads on. */
  | { type: "taken"; id: number; bytes: number }
  /** The app reads this stream no longer. */
  | { type: "drop"; id: number; stream: StreamName };

export type StartError = {
  message: string;
  code?: string | undefined;
  errno?: number | undefined;
  syscall?: string | undefined;
  path?: string | undefined;
};

export type StarterAnswer =
  | { type: "ready" }
  | { type: "started"; id: number; pid: number }
  | { type: "output"; id: number; stream: StreamName; chunk: Uint8Array }
  | { type: "error"; id: number; error: StartError }
  | { type: "exit"; id: number; code: number | null; signal: NodeJS.Signals | null }
  | { type: "close"; id: number; code: number | null; signal: NodeJS.Signals | null };
