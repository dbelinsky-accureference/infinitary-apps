import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

async function sharingSectionWith(activeMarks?: boolean) {
  vi.resetModules();
  vi.doMock("../../../../packaging/release-source.json", () => ({
    default: {
      repository: "someone/infinitary-fork",
      downloadBase: "https://github.com/someone/infinitary-fork/releases/download/",
      releasePage: "https://github.com/someone/infinitary-fork/releases",
      tap: null,
      ...(activeMarks === undefined ? {} : { activeMarks }),
    },
  }));
  const { SharingSectionView } = await import("./SharingSection");
  const noop = () => {};
  return renderToStaticMarkup(
    <SharingSectionView
      view={null}
      preview={null}
      viewerOpen={false}
      termsOpen={false}
      onSwitch={noop}
      onViewer={noop}
      onTerms={noop}
    />,
  );
}

describe("the Sharing section's line about the update check's active mark", () => {
  for (const [activeMarks, named] of [
    [undefined, true],
    [false, false],
  ] as const) {
    it(`${named ? "is there" : "is left out"} when the build's release source says ${activeMarks}`, async () => {
      const html = await sharingSectionWith(activeMarks);
      expect(html.includes("data-sharing-update-check")).toBe(named);
    });
  }
});
