import file from "../../../packaging/release-source.json" with { type: "json" };
import { buildsUrlOf, INFINITARY_TAP, type TapNames } from "./updateChannels";

const configuration: {
  repository: string;
  downloadBase: string;
  releasePage: string;
  tap?: string | null;
  feedBase?: string;
} = file;

const REPOSITORY = /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

function isPublicBase(url: URL) {
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname.endsWith("/")
  );
}

/**
 * Build-owned destination, never a runtime environment override in a distributed app.
 * An omitted `tap` keeps Infinitary's own: a stable promotes an older alpha's
 * commit, whose file predates the field (docs/alpha.md, "Download storage").
 */
export function releaseSourceFor(
  repository: string,
  downloadBase: string,
  releasePage: string,
  tap: string | null = INFINITARY_TAP.repo,
  feedBase: string = downloadBase,
) {
  if (!REPOSITORY.test(repository) || (tap !== null && !REPOSITORY.test(tap))) {
    throw new Error("Invalid public release destination");
  }
  const base = new URL(downloadBase);
  const feeds = new URL(feedBase);
  const page = new URL(releasePage);
  if (
    !isPublicBase(base) ||
    !isPublicBase(feeds) ||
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
    feedUrl: new URL("feeds/", feeds).href,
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
  configuration.feedBase,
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
