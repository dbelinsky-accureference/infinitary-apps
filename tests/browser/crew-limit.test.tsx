import type { CrewLimitView } from "@shared/crewLimit";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// docs/task-graph.md, "A limit on running crewmates".

test("the limit on running crewmates starts on Automatic with its number, and sends a number, no limit and Automatic again", async () => {
  let limit: CrewLimitView = {
    builders: "automatic",
    reviews: "automatic",
    automatic: { builders: 3, reviews: 1 },
  };
  const bridge = fakeBridge(await freshHome());
  bridge.answer("inf:settings:crew-limit:get", () => limit);
  bridge.answer("inf:settings:crew-limit:set", (change) => {
    limit = { ...limit, ...(change as Partial<CrewLimitView>) };
    return limit;
  });

  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Intelligence", exact: true }));

  const crewmates = page.getByRole("combobox", {
    name: m.settingsCrewLimitBuilders(),
    exact: true,
  });
  const reviews = page.getByRole("combobox", { name: m.settingsCrewLimitReviews(), exact: true });
  await expect.element(crewmates).toHaveDisplayValue("Automatic (3)");
  await expect.element(reviews).toHaveDisplayValue("Automatic (1)");

  await userEvent.selectOptions(crewmates, "5");
  await expect.element(crewmates).toHaveDisplayValue("5");
  await userEvent.selectOptions(reviews, m.settingsCrewLimitNone());
  await expect.element(reviews).toHaveDisplayValue("No limit");
  await userEvent.selectOptions(crewmates, "Automatic (3)");
  await expect.element(crewmates).toHaveDisplayValue("Automatic (3)");
  expect(bridge.requests("inf:settings:crew-limit:set")).toEqual([
    [{ builders: 5 }],
    [{ reviews: null }],
    [{ builders: "automatic" }],
  ]);
});
