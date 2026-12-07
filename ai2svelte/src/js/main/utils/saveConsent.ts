import { evalTS } from "../../lib/utils/bolt";
import {
  DOCUMENT_CHANGED_ERROR,
  SAVE_CONSENT_CANCELLED_ERROR,
} from "../../../shared/documentSettings";
import { confirmAction } from "./confirmAction";

type SaveState = {
  identity: string;
  sessionIdentity?: string;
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
    throw documentChanged("The active Illustrator document changed.");
  }
  if (state.saved) return false;
  const operation =
    action === "preview"
      ? "save the original and preview"
      : "save the original and export";
  const label =
    action === "preview"
      ? "Save original and preview"
      : "Save original and export";
  const confirmed = await confirmAction({
    title: label,
    message: `“${state.name}” has unsaved changes. ${label}? Cancel leaves the original file unchanged and nothing is exported.`,
    confirmLabel: label,
  });
  if (!confirmed) {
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
    confirmedState.fullPath !== state.fullPath ||
    confirmedState.sessionIdentity !== state.sessionIdentity
  ) {
    throw documentChanged(
      "The active document changed during save confirmation.",
    );
  }
  return !confirmedState.saved;
}

function documentChanged(message: string) {
  const error = new Error(message);
  error.name = DOCUMENT_CHANGED_ERROR;
  return error;
}
