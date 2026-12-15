import releaseSource from "../../packaging/release-source.json" with { type: "json" };

const file: { repository: string; activeMarks?: boolean } = releaseSource;

/**
 * Whether this build's installed copies send the update check's active mark
 * (docs/sharing.md, "The update check's active mark"). A release source that
 * predates the field is Infinitary's own, whose copies do.
 */
export const SENDS_ACTIVE_MARKS = file.activeMarks ?? true;
