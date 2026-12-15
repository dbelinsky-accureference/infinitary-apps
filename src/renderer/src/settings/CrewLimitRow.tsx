import { CREW_LIMIT_CHOICES, type CrewLimitChange } from "@shared/crewLimit";
import * as m from "@shared/i18n/messages.generated";
import { useEffect } from "react";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { SETTINGS_QUIET_TEXT, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

const NO_LIMIT = "none";

/** A number the first mate set that is not among the choices is offered too. */
export function CrewLimitSelect({
  label,
  limit,
  disabled = false,
  onChange,
}: {
  label: string;
  limit: number | null | undefined;
  disabled?: boolean;
  onChange: (limit: number | null) => void;
}) {
  const choices =
    limit && !CREW_LIMIT_CHOICES.includes(limit)
      ? [...CREW_LIMIT_CHOICES, limit].sort((a, b) => a - b)
      : CREW_LIMIT_CHOICES;
  return (
    <select
      aria-label={label}
      value={limit ? String(limit) : NO_LIMIT}
      disabled={disabled}
      onChange={(event) =>
        onChange(event.target.value === NO_LIMIT ? null : Number(event.target.value))
      }
      style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)" }}
    >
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
  const pick = (
    label: string,
    limit: number | null | undefined,
    apply: (n: number | null) => CrewLimitChange,
  ) => (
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
        limit={limit}
        disabled={view === null || saving}
        onChange={(n) => change(apply(n))}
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
          {pick(m.settingsCrewLimitBuilders(), view?.builders, (builders) => ({ builders }))}
          {pick(m.settingsCrewLimitReviews(), view?.reviews, (reviews) => ({ reviews }))}
        </div>
      }
    />
  );
}
