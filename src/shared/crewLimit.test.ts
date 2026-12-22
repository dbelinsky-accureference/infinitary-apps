import { describe, expect, it } from "vitest";
import { automaticCrewLimit } from "./crewLimit";

const GIB = 1024 ** 3;

describe("the limit Automatic works out from a computer's memory", () => {
  it.each([
    { memory: "8 GB", bytes: 8 * GIB, builders: 2, reviews: 1 },
    { memory: "24 GB, a capped app", bytes: 24 * GIB, builders: 2, reviews: 1 },
    { memory: "48 GB as Linux reports it", bytes: 47.6 * GIB, builders: 3, reviews: 1 },
    { memory: "60 GB", bytes: 60 * GIB, builders: 3, reviews: 1 },
    { memory: "128 GB", bytes: 128 * GIB, builders: 8, reviews: 4 },
  ])("runs $builders crewmates and $reviews reviews on $memory", ({ bytes, builders, reviews }) => {
    expect(automaticCrewLimit(bytes)).toEqual({ builders, reviews });
  });
});
