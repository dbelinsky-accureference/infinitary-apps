import configuration from "../../../packaging/release-source.json" with { type: "json" };
import { buildsUrlOf, INFINITARY_TAP, type TapNames } from "./updateChannels";

const REPOSITORY = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

/**
 * Build-owned destination, never a runtime environment override in a distributed app.
 * `tap` names the Homebrew tap whose builds file a copy reads when the download
 * server has none; a null tap leaves the download server the only source, and a
 * file that predates the field keeps Infinitary's own (docs/alpha.md, "Download storage").
 */
export function releaseSourceFor(
  repository: string,
  downloadBase: string,
  releasePage: string,
  tap: string | null = INFINITARY_TAP.repo,
) {
  if (!REPOSITORY.test(repository) || (tap !== null && !REPOSITORY.test(tap))) {
    throw new Error("Invalid public release destination");
  }
  const base = new URL(downloadBase);
  const page = new URL(releasePage);
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith("/") ||
    page.protocol !== "https:" ||
    page.username ||
    page.password ||
    page.hash
  ) {
    throw new Error("Invalid public download address");
  }
  const tapNames = tap === null ? null : { ...INFINITARY_TAP, repo: tap };
  return {
    repository,
    downloadBase: base.href,
    feedUrl: new URL("feeds/", base).href,
    releasesUrl: page.href,
    releaseUrl: (_version: string) => page.href,
    tapBuilds: tapNames && { url: buildsUrlOf(tapNames), names: tapNames },
  };
}

export const releaseSource = releaseSourceFor(
  configuration.repository,
  configuration.downloadBase,
  configuration.releasePage,
  configuration.tap,
);

/** The existing target/build schemas at the selected host, without cask publication. */
export const PUBLIC_RELEASE_NAMES: TapNames = {
  ...INFINITARY_TAP,
  repo: releaseSource.repository,
  downloadBase: releaseSource.downloadBase,
  releasePage: releaseSource.releasesUrl,
  stableTagPrefix: "v",
  alphaTagPrefix: "v",
};
export const publicBuildsUrl = new URL(PUBLIC_RELEASE_NAMES.buildsFile, releaseSource.feedUrl).href;
