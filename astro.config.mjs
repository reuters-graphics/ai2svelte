// @ts-check
import { defineConfig, fontProviders } from "astro/config";
import starlight from "@astrojs/starlight";
import svelte from "@astrojs/svelte";
import preprocess from "svelte-preprocess";
import starlightHeadingBadges from "starlight-heading-badges";
import starlightLlmsTxt from "starlight-llms-txt";
import exampleExportPaths from "./scripts/example-export-paths.mjs";

// https://astro.build/config
export default defineConfig({
  site: "https://reuters-graphics.github.io",
  base: "ai2svelte",
  outDir: "./docs",
  trailingSlash: "always",
  // Self-hosted at build time so the homepage can preload the woff2 files
  // instead of waiting on a Google Fonts stylesheet round-trip.
  fonts: [
    {
      provider: fontProviders.google(),
      name: "Geist Mono",
      cssVariable: "--font-geist-mono",
      weights: ["300 600"],
      subsets: ["latin"],
      fallbacks: ["ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
    },
    {
      provider: fontProviders.google(),
      name: "Inter",
      cssVariable: "--font-inter",
      weights: [400, 500],
      subsets: ["latin"],
      fallbacks: ["system-ui", "-apple-system", "Segoe UI", "sans-serif"],
    },
  ],
  integrations: [
    exampleExportPaths(),
    svelte({
      preprocess: preprocess(),
    }),
    starlight({
      title: "ai2svelte",
      logo: {
        light: "./src/assets/logo-light.svg",
        dark: "./src/assets/logo-dark.svg",
        replacesTitle: true,
      },
      favicon:
        "https://graphics.thomsonreuters.com/style-assets/images/logos/favicon/favicon.ico",
      head: [
        {
          tag: "link",
          attrs: {
            rel: "icon",
            href: "https://graphics.thomsonreuters.com/style-assets/images/logos/favicon/favicon.ico",
            sizes: "32x32",
          },
        },
        {
          tag: "meta",
          attrs: {
            property: "og:image",
            content: "https://reuters-graphics.github.io/ai2svelte/images/og.png",
          },
        },
        {
          tag: "meta",
          attrs: {
            name: "twitter:image",
            content: "https://reuters-graphics.github.io/ai2svelte/images/og.png",
          },
        },
      ],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/reuters-graphics/ai2svelte/",
        },
      ],
      customCss: [
        // Relative path to your custom CSS file
        "./src/styles/custom.css",
      ],
      sidebar: [
        {
          label: "Users",
          items: [{ autogenerate: { directory: "users" } }],
        },
        {
          label: "Contributors",
          items: [{ autogenerate: { directory: "contributors" } }],
        },
      ],
      plugins: [
        starlightHeadingBadges(),
        starlightLlmsTxt({
          projectName: "ai2svelte",
          description:
            "ai2svelte is an Adobe Illustrator CEP extension maintained by Reuters Graphics. It exports artboards and layers as responsive Svelte components.",
          details: [
            "Guidance for AI assistants:",
            "- ai2svelte generates Svelte 5 components. Use Svelte 5 syntax: runes such as `$props()`, `$state`, `$derived` and `$effect`; snippets with `{@render}`; and event attributes such as `onclick`. Do not use Svelte 4 syntax such as `export let`, `$:` or `<slot>`.",
            "- Users prepare artwork in Illustrator, can tag layers by name (for example, `:div`, `:svg` or `:png`), and export from the ai2svelte panel.",
            "- Each artboard represents a breakpoint. Its width in Illustrator determines the width at which it is shown. For phone and desktop layouts, use a narrow artboard (about 330px) and a wide artboard (about 1200px); add artboards for other target widths as needed. Layouts can differ by artboard. Artboard tags can override a breakpoint, and a name beginning with `-` excludes that artboard from export.",
            "- The bundled profile supplies default settings. Recommend a setting change only when the user's requirements differ from a documented default. When mentioning a setting, state its default if relevant.",
            "- Use setting names from the settings reference. The What's new page documents removed or renamed settings, including `png_transparent` (renamed `image_transparent`) and `jpg_quality` (renamed `image_quality`). Do not invent settings or features. If the documentation does not cover a question, state that rather than guessing; ai2html behavior may not apply to ai2svelte.",
            "- The panel does not include a Preview tab. Use `testing_mode` or render the component in the Svelte project to check the output.",
            "- ai2svelte has no built-in LLM integration. The AI agents guide explains how a local agent drives Illustrator (AppleScript `do javascript` on macOS) and the panel (Chrome DevTools Protocol on port 8860), and how to change and test the docs and extension.",
            "- Contributor documentation covers extension internals and testing.",
          ].join("\n"),
          promote: [
            "users/00-intro*",
            "users/06-tagged-layers*",
            "users/88-ai2svelte-settings-ref*",
            "index*",
          ],
          demote: ["users/01-whats-new*", "users/90-examples*"],
          exclude: ["contributors/**", "404*"],
          customSets: [
            {
              label: "User guide",
              description: "Everything for designers using the extension",
              paths: ["users/**"],
            },
            {
              label: "Settings",
              description: "Export settings reference and settings guide",
              paths: ["users/*ai2svelte-settings*"],
            },
            {
              label: "Contributors",
              description: "Extension internals, styles and testing",
              paths: ["contributors/**"],
            },
          ],
        }),
      ],
    }),
  ],
  vite: {
    assetsInclude: ["**/*.glb"],
    // model-viewer is imported dynamically in component3, so Vite only
    // discovers it on first use and re-optimizes mid-session (504 Outdated
    // Optimize Dep). Pre-bundling it at startup avoids that. Same for ogl,
    // which only the lazily-hydrated fluid simulation imports.
    optimizeDeps: {
      // graphics-components is excluded below, so its CommonJS deps still need
      // pre-bundling to get a default export in the browser.
      include: [
        "@google/model-viewer",
        "ogl",
        "@reuters-graphics/graphics-components > query-string",
        "@reuters-graphics/graphics-components > dayjs",
        "@reuters-graphics/graphics-components > dayjs/plugin/advancedFormat.js",
        "@reuters-graphics/graphics-components > dayjs/plugin/localizedFormat.js",
        "@reuters-graphics/graphics-components > dayjs/plugin/relativeTime.js",
        "@reuters-graphics/graphics-components > dayjs/plugin/timezone.js",
        "@reuters-graphics/graphics-components > dayjs/plugin/updateLocale.js",
        "@reuters-graphics/graphics-components > dayjs/plugin/utc.js",
        "@reuters-graphics/graphics-components > journalize",
        "@reuters-graphics/graphics-components > proper-url-join",
        "@reuters-graphics/graphics-components > pym.js",
        "@reuters-graphics/graphics-components > slugify",
        "@reuters-graphics/graphics-components > ua-parser-js",
      ],
      // graphics-components' TileMap imports a maplibre-gl worker with a
      // ?worker&url query, which the dep optimizer can't resolve. It crashes
      // the optimizer outright, which hangs every module request in dev. The
      // package is already noExternal below, so skipping the pre-bundle is
      // consistent, and nothing here imports TileMap.
      exclude: ["@reuters-graphics/graphics-components"],
    },
    ssr: {
      noExternal: ["@reuters-graphics/graphics-components", "svelte-fa"],
    },
    resolve: {
      noExternal: ["@reuters-graphics/graphics-components", "svelte-fa"],
    },
  },
});
