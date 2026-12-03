const sessions: Array<{ document: Document; token: number }> = [];
let nextToken = 1;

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
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (!isDocumentOpen(sessions[i].document)) sessions.splice(i, 1);
  }
  for (let i = 0; i < sessions.length; i++) {
    if (sessions[i].document === doc) {
      return "session-" + sessions[i].token;
    }
  }
  const token = nextToken++;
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
