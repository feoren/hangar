import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist",
      "node_modules",
      "src-tauri",
      // Build output of standalone crates (rustdoc writes JavaScript there).
      "crates/*/target",
      "docs",
      "tools",
      ".claude",
      "output",
      // Local, git-ignored test harnesses and previews; they are not part of the app.
      "tests/.tmp",
      "release",
      // Local launch videos made with the brag tool; untracked output, not part of the app.
      "brag-output*",
      "eslint.config.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  reactHooks.configs.flat.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      // Forbid unchecked casts (see CONTRIBUTING.md). `as const` stays allowed.
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "@typescript-eslint/no-non-null-assertion": "error",
    },
  },
  {
    // A direct import of a language file would put that language into the start bundle again.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/i18n.ts", "src/i18n/**", "src/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/i18n/*", "!**/i18n/everyLanguage"],
              message: "Import from ./i18n; it loads each language when it is needed.",
            },
          ],
        },
      ],
    },
  },
);
