import { config } from "@workspace/eslint-config/base";

export default [
  ...config,
  {
    files: ["**/*.ts"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", Buffer: "readonly" },
    },
    rules: {
      "turbo/no-undeclared-env-vars": [
        "error",
        {
          allowList: [
            "GITHUB_STEP_SUMMARY",
            "GITHUB_OUTPUT",
            "GITHUB_WORKSPACE",
            "RUNNER_TEMP",
            "INPUT_FINDINGS-FILE",
            "INPUT_MANIFEST-FILE",
          ],
        },
      ],
    },
  },
];
