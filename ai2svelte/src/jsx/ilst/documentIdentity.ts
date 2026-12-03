type SessionRegistry = {
  sessions: Array<{ document: Document; token: number }>;
  nextToken: number;
};

const REGISTRY_KEY = "__ai2svelteDocumentSessions";
const fallbackRegistry: SessionRegistry = { sessions: [], nextToken: 1 };

// Held on the ExtendScript global object, not in this module: the MCP runner
// re-evaluates the engine bundle on every host call, which would otherwise
// restart tokens at 1 and let session-1 name a different document.
function registry(): SessionRegistry {
  if (typeof $ === "undefined" || !$.global) return fallbackRegistry;
  const host = $.global;
  if (!host[REGISTRY_KEY]) host[REGISTRY_KEY] = fallbackRegistry;
  return host[REGISTRY_KEY] as SessionRegistry;
}

export function isDocumentOpen(doc: Document): boolean {
  try {
    for (let i = 0; i < app.documents.length; i++) {
      if (app.documents[i] === doc) return true;
    }
  } catch (error) {
    // Illustrator invalidates native references when their document closes.
    return false;
  }
  return false;
}

export function documentSessionIdentity(doc = app.activeDocument): string {
  const state = registry();
  const sessions = state.sessions;
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (!isDocumentOpen(sessions[i].document)) sessions.splice(i, 1);
  }
  for (let i = 0; i < sessions.length; i++) {
    if (sessions[i].document === doc) {
      return "session-" + sessions[i].token;
    }
  }
  const token = state.nextToken++;
  sessions.push({ document: doc, token });
  return "session-" + token;
}

export function documentIdentity(doc?: Document): string {
  try {
    if (doc === undefined) doc = app.activeDocument;
    // an unsaved document has no path, but its fullName is "/Untitled-1"
    if (!String(doc.path)) return "";
    const path = String(doc.fullName.fsName);
    if (!path) return "";
    return path + "#" + documentSessionIdentity(doc);
  } catch (error) {
    return "";
  }
}

// The panel names settings owners by session ("session-N") and text/preview
// owners by saved identity ("path#session-N"); both name the same document.
export function matchesDocumentIdentity(
  doc: Document,
  expected?: string,
): boolean {
  if (!expected) return false;
  return (
    documentSessionIdentity(doc) === expected ||
    documentIdentity(doc) === expected
  );
}
