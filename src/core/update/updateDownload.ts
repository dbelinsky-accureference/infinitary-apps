import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { createWriteStream, appendFileSync as diagAppend } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir as diagTmpdir } from "node:os";
import { join as diagJoin, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getCACertificates } from "node:tls";
import * as m from "@shared/i18n/messages.generated";
import type { UpdateChannel } from "@shared/update";
import { diagTrustNote as diagTrust } from "../trustedRoots";
import type { BuildDownload } from "./releaseBuilds";
import {
  readUpdateMarker,
  UPDATE_CHANNEL_MARKER,
  type UpdateChannelMarker,
} from "./updateChannels";

/**
 * Why an update did not install, in words the update panel shows as they
 * are. Nothing was replaced when one is thrown.
 */
export class UpdateInstallProblem extends Error {
  override name = "UpdateInstallProblem";
}

/** A download whose bytes did not match the published SHA-256: nothing of it is kept. */
export class UpdateChecksumProblem extends UpdateInstallProblem {
  override name = "UpdateChecksumProblem";
}

export type DownloadCheckedOptions = {
  /** Each count of bytes as they arrive, with the size the server said, if any. */
  onProgress?: (received: number, total?: number) => void;
  /** Stops the download, which then throws, leaving nothing of it. */
  signal?: AbortSignal;
};

/**
 * Downloads an offered build to `file` and keeps it only when its bytes
 * match the builds file's published SHA-256 (docs/alpha.md "Builds by
 * system and chip"): a download that fails, stops partway or does not
 * match is removed, and the problem says which.
 */
export async function downloadChecked(
  fetchImpl: typeof fetch,
  download: BuildDownload,
  file: string,
  options: DownloadCheckedOptions = {},
): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(download.url, {
      headers: { "User-Agent": "infinitary" },
      redirect: "follow",
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (diagError) {
    try {
      const describe = (e: unknown, depth = 0): string =>
        depth > 4 || !e
          ? ""
          : `${String(e)} code=${String((e as { code?: unknown }).code)} | ${describe((e as { cause?: unknown }).cause, depth + 1)}`;
      diagAppend(
        diagJoin(diagTmpdir(), "infinitary-fetch-trace.log"),
        `${new Date().toISOString()} ${download.url} ${describe(diagError)} system=${diagCa("system")} default=${diagCa("default")} bundled=${diagCa("bundled")} trust=${diagTrust()}\n`,
      );
    } catch {}
    throw new UpdateInstallProblem(m.updateDownloadUnreachable());
  }
  if (!response.ok || !response.body) {
    throw new UpdateInstallProblem(m.updateDownloadRefused({ status: String(response.status) }));
  }
  const hash = createHash("sha256");
  const length = Number(response.headers.get("content-length"));
  const total = Number.isSafeInteger(length) && length > 0 ? length : undefined;
  let received = 0;
  const hashing = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      received += chunk.length;
      options.onProgress?.(received, total);
      done(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      hashing,
      createWriteStream(file, { mode: 0o600 }),
      { signal: options.signal ?? new AbortController().signal },
    );
  } catch (caught) {
    await rm(file, { force: true });
    const code = (caught as NodeJS.ErrnoException).code;
    throw new UpdateInstallProblem(
      code === "EACCES" || code === "EROFS" || code === "EPERM"
        ? m.updateDownloadNoWrite({ folder: dirname(file) })
        : m.updateDownloadStopped(),
    );
  }
  if (hash.digest("hex") !== download.sha256) {
    await rm(file, { force: true });
    throw new UpdateChecksumProblem(m.updateDownloadChecksum());
  }
}

/**
 * Remembers the channel an update was installed from, for the version it
 * installed, so an alpha installation that took a stable version stays on
 * alpha (docs/alpha.md "Update channels"). The marker holds only while
 * that version runs, unless the person chose this channel in Settings: a
 * chosen channel names no version, and an update from it keeps it so.
 */
export async function rememberUpdateChannel(
  dataRoot: string,
  channel: UpdateChannel,
  version: string,
): Promise<void> {
  const chosen = readUpdateMarker(dataRoot);
  if (chosen && chosen.version === undefined && chosen.channel === channel) return;
  const marker: UpdateChannelMarker = { schemaVersion: 1, channel, version };
  await replaceChannelMarker(dataRoot, `${JSON.stringify(marker)}\n`);
}

/**
 * Saves the channel a person chose in Settings (docs/alpha.md "Update
 * channels"). It names no version, so it holds through every later
 * version, installed by the app or by hand, until the person chooses again.
 */
export async function chooseUpdateChannel(dataRoot: string, channel: UpdateChannel): Promise<void> {
  await mkdir(dataRoot, { recursive: true });
  const marker: UpdateChannelMarker = { schemaVersion: 1, channel };
  await replaceChannelMarker(dataRoot, `${JSON.stringify(marker)}\n`);
}

/** Writes the marker whole, through a file beside it, so a reader never sees half of it. */
async function replaceChannelMarker(dataRoot: string, text: string): Promise<void> {
  const path = join(dataRoot, UPDATE_CHANNEL_MARKER);
  const temporary = `${path}.${randomBytes(6).toString("hex")}`;
  try {
    await writeFile(temporary, text);
    await rename(temporary, path);
  } catch (caught) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw caught;
  }
}

/**
 * The channel marker's text as it is now, for an update that may have to
 * put it back; null only when there is none. A marker that cannot be read
 * throws, so nothing replaces what could not be kept.
 */
export async function readChannelMarker(dataRoot: string): Promise<string | null> {
  try {
    return await readFile(join(dataRoot, UPDATE_CHANNEL_MARKER), "utf8");
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw caught;
  }
}

/** Puts back the marker `readChannelMarker` read, or takes it away when there was none. */
export async function restoreChannelMarker(
  dataRoot: string,
  earlier: string | null,
): Promise<void> {
  if (earlier === null) await rm(join(dataRoot, UPDATE_CHANNEL_MARKER), { force: true });
  else await replaceChannelMarker(dataRoot, earlier);
}

function diagCa(list: "system" | "default" | "bundled"): string {
  try {
    const all = getCACertificates(list);
    const subjects = all.flatMap((pem) => {
      try {
        const subject = new X509Certificate(pem).subject;
        return /localhost|Infinitary check feed/.test(subject)
          ? [subject.replace(/\s+/g, " ")]
          : [];
      } catch {
        return [];
      }
    });
    return `${all.length}[${subjects.join(";")}]`;
  } catch (error) {
    return `err:${String(error)}`;
  }
}
