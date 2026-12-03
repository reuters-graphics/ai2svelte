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
export const SAVE_CONSENT_REQUIRED_ERROR = "SaveConsentRequiredError";

export function isSaveConsentError(
  error: unknown,
): error is { name: string; message?: unknown } {
  return (
    !!error &&
    typeof error === "object" &&
    "name" in error &&
    (error.name === SAVE_CONSENT_CANCELLED_ERROR ||
      error.name === SAVE_CONSENT_REQUIRED_ERROR)
  );
}

// Refusals that must never be mistaken for an ordinary, retryable failure.
export function isExportRefusalError(error: unknown): boolean {
  return isDocumentChangedError(error) || isSaveConsentError(error);
}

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
