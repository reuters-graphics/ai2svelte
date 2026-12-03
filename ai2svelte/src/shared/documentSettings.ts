export interface DocumentSettingsSnapshot {
  identity: string;
  name: string;
  openIdentities: string[];
  settings: unknown;
  css: unknown;
  version: unknown;
  lastSaved: unknown;
  revision?: string;
}

export const DOCUMENT_CHANGED_ERROR = "DocumentChangedError";
export const SAVE_CONSENT_CANCELLED_ERROR = "SaveConsentCancelledError";

export function isDocumentChangedError(
  error: unknown,
): error is { name: string; message?: unknown } {
  return (
    !!error &&
    typeof error === "object" &&
    "name" in error &&
    error.name === DOCUMENT_CHANGED_ERROR
  );
}
