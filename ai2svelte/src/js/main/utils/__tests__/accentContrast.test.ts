import { describe, expect, it } from "vitest";
import { accentFillVars, isAccentTooLight } from "../accentContrast";

describe("accentContrast", () => {
  it("keeps a solid fill for the default accent", () => {
    expect(isAccentTooLight("#dc4300")).toBe(false);
    expect(accentFillVars("#dc4300")["--color-accent-fill"]).toBe("#dc4300");
  });

  it("keeps the fill but uses dark text for light accents", () => {
    expect(isAccentTooLight("#ffee00")).toBe(true);
    const vars = accentFillVars("#ffee00");
    expect(vars["--color-accent-fill"]).toBe("#ffee00");
    expect(vars["--color-on-accent"]).toBe("#111111");
  });

  it("ignores unparseable colours", () => {
    expect(isAccentTooLight("nope")).toBe(false);
  });
});
