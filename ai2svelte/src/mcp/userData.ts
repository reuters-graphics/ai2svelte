// The panel's user-data folder (CEP's getSystemPath("userData") + extension
// id), read and written from plain Node. Separate module because cssUtils reads
// it at import time (user shadow/animation libraries), see vite.mcp.config.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import { ns } from "../shared/shared";

export const userDataDir = () =>
  path.join(
    process.platform === "win32"
      ? process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
      : path.join(os.homedir(), "Library", "Application Support"),
    ns,
  );

export function readFile(fileName: string): unknown {
  try {
    return JSON5.parse(
      fs.readFileSync(path.join(userDataDir(), fileName), "utf8"),
    );
  } catch {
    return null;
  }
}

export function writeFile(fileName: string, data: unknown) {
  fs.mkdirSync(userDataDir(), { recursive: true });
  fs.writeFileSync(path.join(userDataDir(), fileName), JSON.stringify(data));
}
