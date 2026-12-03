import { evalTS } from "../../lib/utils/bolt";
import { SAVE_CONSENT_CANCELLED_ERROR } from "../../../shared/documentSettings";

type SaveState = {
  identity: string;
  name: string;
  saved: boolean;
  fullPath: string;
};

export async function authorizeOriginalSave(
  expectedIdentity: string,
  action: "preview" | "export",
): Promise<boolean> {
  const state = (await evalTS("getDocumentSaveState", expectedIdentity)) as
    SaveState | undefined;
  if (!state || state.identity !== expectedIdentity) {
    throw new Error("The active Illustrator document changed.");
  }
  if (state.saved) return false;
  const operation =
    action === "preview"
      ? "save the original and preview"
      : "save the original and export";
  if (
    !window.confirm(
      `Save original “${state.name}” and ${action === "preview" ? "preview" : "export"}? Cancel leaves the original unchanged.`,
    )
  ) {
    const error = new Error(
      `Canceled ${operation}. No original save or preview copy was made.`,
    );
    error.name = SAVE_CONSENT_CANCELLED_ERROR;
    throw error;
  }
  const confirmedState = (await evalTS(
    "getDocumentSaveState",
    expectedIdentity,
  )) as SaveState | undefined;
  if (
    !confirmedState ||
    confirmedState.identity !== expectedIdentity ||
    confirmedState.fullPath !== state.fullPath
  ) {
    throw new Error("The active document changed during save confirmation.");
  }
  return !confirmedState.saved;
}
