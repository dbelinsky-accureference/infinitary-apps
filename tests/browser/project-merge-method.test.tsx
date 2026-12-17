import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { seededHome } from "./freshHome";
import { openSize, openWindow } from "./window";

// docs/forge.md, "A project's merge method".

const PROJECT = { name: "wallet", key: "WAL" } as const;

test("a GitHub project's Merge method row shows Squash until Merge commit is chosen from the keyboard, and sends it", async () => {
  const home = await seededHome({ project: PROJECT });
  const wallet = (home["inf:repos:list"] as RepoView[]).find((repo) => repo.name === PROJECT.name);
  if (!wallet) throw new Error(`The seeded home lists no ${PROJECT.name}`);
  expect(wallet.mergeMethod).toBe("squash");
  const bridge = fakeBridge(home);
  bridge.answer("inf:repos:configure", () => ({ ...wallet, mergeMethod: "merge" }));

  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Projects", exact: true }));
  (await shown(`[data-project-line="${wallet.id}"]`)).focus();
  await userEvent.keyboard("{Enter}");

  const group = page.getByRole("radiogroup", { name: m.settingsProjectsMergeMethod() });
  await expect.element(group).toBeVisible();
  const squash = group.getByRole("radio", { name: m.settingsProjectsMergeMethodSquash() });
  await expect.element(squash).toBeChecked();
  await expect
    .element(page.getByText(m.settingsProjectsMergeMethodSquashDescription()))
    .toBeVisible();

  (squash.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(group.getByRole("radio", { name: m.settingsProjectsMergeMethodMerge() }))
    .toBeChecked();
  await expect
    .poll(() => bridge.requests("inf:repos:configure"))
    .toContainEqual([wallet.id, { mergeMethod: "merge" }]);
});
