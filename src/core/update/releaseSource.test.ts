import { describe, expect, it } from "vitest";
import { releaseSourceFor } from "./releaseSource";

const repository = "someone/infinitary-fork";
const downloadBase = "https://github.com/someone/infinitary-fork/releases/download/";
const releasePage = "https://github.com/someone/infinitary-fork/releases";

describe("a release source's tap", () => {
  // A stable promotes an older alpha's commit, whose release-source.json predates `tap`.
  it("is Infinitary's own tap when the file omits the tap field", () => {
    expect(releaseSourceFor(repository, downloadBase, releasePage).tapBuilds).toEqual({
      url: "https://raw.githubusercontent.com/infinitary-labs/homebrew-tap/HEAD/infinitary-builds.json",
      names: expect.objectContaining({ repo: "infinitary-labs/homebrew-tap" }),
    });
  });

  it("is the one the file names", () => {
    expect(
      releaseSourceFor(repository, downloadBase, releasePage, "someone/homebrew-tap").tapBuilds,
    ).toEqual({
      url: "https://raw.githubusercontent.com/someone/homebrew-tap/HEAD/infinitary-builds.json",
      names: expect.objectContaining({ repo: "someone/homebrew-tap" }),
    });
  });

  it("is absent when the file names null", () => {
    expect(releaseSourceFor(repository, downloadBase, releasePage, null).tapBuilds).toBeNull();
  });
});

describe("a release source's feeds", () => {
  it("sit below the download base when the file names no feed base", () => {
    const source = releaseSourceFor(repository, downloadBase, releasePage, null);
    expect(source.feedUrl).toBe(`${downloadBase}feeds/`);
  });

  it("sit below the feed base the file names, while downloads stay below the download base", () => {
    const feedBase = "https://raw.githubusercontent.com/someone/infinitary-fork/fork-feed/";
    const source = releaseSourceFor(repository, downloadBase, releasePage, null, feedBase);
    expect(source).toMatchObject({ feedUrl: `${feedBase}feeds/`, downloadBase });
  });

  it.each([
    "http://raw.githubusercontent.com/someone/infinitary-fork/fork-feed/",
    "https://token@raw.githubusercontent.com/someone/infinitary-fork/fork-feed/",
    "https://raw.githubusercontent.com/someone/infinitary-fork/fork-feed",
    "https://raw.githubusercontent.com/someone/infinitary-fork/fork-feed/?ref=1",
  ])("refuses the feed base %s", (feedBase) => {
    expect(() => releaseSourceFor(repository, downloadBase, releasePage, null, feedBase)).toThrow(
      "Invalid public download address",
    );
  });
});
