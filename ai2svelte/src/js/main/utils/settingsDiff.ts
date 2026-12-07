import { diffLines } from "diff";
import type { SettingsObject } from "../Tabs/types";

export type DiffStatus = "added" | "removed" | "modified" | "";

export type ComparisonRow = {
  value: string;
  status: DiffStatus;
  count: number;
};

export type SettingComparisonRow = ComparisonRow & {
  key: string;
  savedValue?: string;
  draftValue?: string;
};

export function compareSettings(
  savedSettings: SettingsObject,
  draftSettings: SettingsObject,
): SettingComparisonRow[] {
  const saved = new Map(
    Object.entries(savedSettings)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => [key, String(value)]),
  );
  const draft = new Map(
    Object.entries(draftSettings)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => [key, String(value)]),
  );

  return [...new Set([...saved.keys(), ...draft.keys()])].map((key) => {
    const savedValue = saved.get(key);
    const draftValue = draft.get(key);
    const status: DiffStatus = !saved.has(key)
      ? "added"
      : !draft.has(key)
        ? "removed"
        : savedValue !== draftValue
          ? "modified"
          : "";

    return {
      key,
      savedValue,
      draftValue,
      value:
        status === "added"
          ? `${key}: ${draftValue}`
          : status === "removed"
            ? `${key}: ${savedValue}`
            : status === "modified"
              ? `${key}: ${savedValue} → ${draftValue}`
              : `${key}: ${draftValue}`,
      status,
      count: 1,
    };
  });
}

export function compareStyles(
  savedText: string,
  draftText: string,
): ComparisonRow[] {
  return diffLines(savedText, draftText).map((row) => ({
    value: row.value,
    status: row.added ? "added" : row.removed ? "removed" : "",
    count: row.count,
  }));
}
