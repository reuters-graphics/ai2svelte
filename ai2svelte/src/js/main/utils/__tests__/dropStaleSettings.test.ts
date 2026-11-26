import { describe, expect, it, vi } from "vitest";
import { evalTS } from "../../../lib/utils/bolt";
import { dropStaleSettings } from "../utils";

const savedBy = (version?: string) =>
  vi.mocked(evalTS).mockResolvedValueOnce(version ? { version } : {});

describe("dropStaleSettings", () => {
  it.each([false, true, "no", "yes"])(
    "renames saved png_transparent: %s without mutating the source",
    async (value) => {
      const settings = { png_transparent: value, image_format: "webp" };
      expect(await dropStaleSettings(settings)).toEqual({
        image_transparent: value,
        image_format: "webp",
      });
      expect(settings).toEqual({
        png_transparent: value,
        image_format: "webp",
      });
    },
  );

  it("keeps the new transparency setting when both names exist", async () => {
    savedBy("1.0.10");
    expect(
      await dropStaleSettings({
        png_transparent: true,
        image_transparent: false,
        use_lazy_loader: true,
      }),
    ).toEqual({ image_transparent: false, use_lazy_loader: true });
  });

  it("drops use_lazy_loader saved before 1.0.10 (an old no-op default)", async () => {
    savedBy("1.0.9");
    expect(
      await dropStaleSettings({
        use_lazy_loader: true,
        max_width: 1,
        png_transparent: false,
      }),
    ).toEqual({
      max_width: 1,
      image_transparent: false,
    });
    savedBy(undefined); // no saved version: pre-1.0.2 file
    expect(await dropStaleSettings({ use_lazy_loader: true })).toEqual({});
  });

  it("keeps use_lazy_loader saved by 1.0.10 or later", async () => {
    savedBy("1.0.10");
    expect(await dropStaleSettings({ use_lazy_loader: true })).toEqual({
      use_lazy_loader: true,
    });
  });
});
