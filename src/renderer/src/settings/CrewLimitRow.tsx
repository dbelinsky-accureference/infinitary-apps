import {
  type ComputerCrewLimit,
  CREW_LIMIT_CHOICES,
  type CrewLimitChange,
} from "@shared/crewLimit";
import * as m from "@shared/i18n/messages.generated";
import { useEffect } from "react";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { SETTINGS_QUIET_TEXT, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

const NO_LIMIT = "none";
const AUTOMATIC = "automatic";

export function CrewLimitSelect({
  label,
  limit,
  automatic,
  disabled = false,
  onChange,
}: {
  label: string;
  /** Undefined until it is read. */
  limit: ComputerCrewLimit | undefined;
  /** Offers Automatic, with the number it allows on the first mate's computer. */
  automatic?: { count: number; onPick: () => void };
  disabled?: boolean;
  onChange: (limit: number | null) => void;
}) {
  const choices =
    typeof limit === "number" && !CREW_LIMIT_CHOICES.includes(limit)
      ? [...CREW_LIMIT_CHOICES, limit].sort((a, b) => a - b)
      : CREW_LIMIT_CHOICES;
  return (
    <select
      aria-label={label}
      value={limit === undefined ? "" : String(limit ?? NO_LIMIT)}
      disabled={disabled}
      onChange={(event) => {
        const picked = event.target.value;
        if (picked === AUTOMATIC) automatic?.onPick();
        else onChange(picked === NO_LIMIT ? null : Number(picked));
      }}
      style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)" }}
    >
      {limit === undefined && <option value="" />}
      {automatic && (
        <option value={AUTOMATIC}>
          {m.settingsCrewLimitAutomatic({ count: String(automatic.count) })}
        </option>
      )}
      <option value={NO_LIMIT}>{m.settingsCrewLimitNone()}</option>
      {choices.map((choice) => (
        <option key={choice} value={String(choice)}>
          {String(choice)}
        </option>
      ))}
    </select>
  );
}

export function useCrewLimit() {
  const save = useSettingSave(() => window.infinitary.settings.getCrewLimit());
  useEffect(() => {
    void save.refresh();
  }, [save.refresh]);
  const change = (next: CrewLimitChange) =>
    void save.save(() =>
      window.infinitary.settings.setCrewLimit(next).catch(() => {
        throw new Error(m.settingsCrewLimitSaveFailed());
      }),
    );
  return { view: save.value, error: save.error, saving: save.saving, change };
}

export function CrewLimitRow() {
  const { view, error, saving, change } = useCrewLimit();
  const pick = (label: string, pool: "builders" | "reviews") => (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        fontSize: "var(--text-sm)",
        color: SETTINGS_QUIET_TEXT,
      }}
    >
      <span aria-hidden="true">{label}</span>
      <CrewLimitSelect
        label={label}
        limit={view?.[pool]}
        {...(view
          ? {
              automatic: {
                count: view.automatic[pool],
                onPick: () => change({ [pool]: "automatic" }),
              },
            }
          : {})}
        disabled={view === null || saving}
        onChange={(limit) => change({ [pool]: limit })}
      />
    </div>
  );
  return (
    <SettingRow
      id="crew-limit"
      error={error}
      title={m.settingsCrewLimitTitle()}
      description={m.settingsCrewLimitDescription()}
      control={
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)" }}>
          {pick(m.settingsCrewLimitBuilders(), "builders")}
          {pick(m.settingsCrewLimitReviews(), "reviews")}
        </div>
      }
    />
  );
}
