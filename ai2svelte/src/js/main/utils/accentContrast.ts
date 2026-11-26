// WCAG contrast helpers for deciding how accent-filled buttons render.

const MIN_TEXT_CONTRAST = 3;

const luminance = (hex: string): number | null => {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3 || h.length === 4)
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/i.test(h)) return null;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Contrast ratio of white text on the given hex background (1–21). */
export const contrastWithWhite = (hex: string): number => {
  const l = luminance(hex);
  return l === null ? 21 : 1.05 / (l + 0.05);
};

/** True when white text on this accent would be hard to read. */
export const isAccentTooLight = (hex: string): boolean =>
  contrastWithWhite(hex) < MIN_TEXT_CONTRAST;

/**
 * CSS custom properties for accent-filled buttons: always a solid accent
 * fill, with white text, or dark text when the accent is too light for white.
 */
export const accentFillVars = (hex: string): Record<string, string> => ({
  "--color-accent-fill": hex,
  "--color-on-accent": isAccentTooLight(hex) ? "#111111" : "var(--color-white)",
  "--color-accent-fill-border": hex,
});
