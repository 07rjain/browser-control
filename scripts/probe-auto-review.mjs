import { defaultProbeConcurrency, probeCodexReviewerTools, runWithConcurrency } from "./probe-codex-tools.mjs";
import { probeReviewerConcurrency } from "../bridge/reviewer-compatibility.mjs";

const codexBinary = process.env.CODEX_BIN || "codex";
const models = ["gpt-6-luna", "gpt-6.1-sol", "gpt-6-astra", "probe-unknown-model"];
const tasks = [
  ...models.map((model) => async () => {
    const result = await probeCodexReviewerTools(codexBinary, model);
    return `Reviewer tool isolation passed for ${model}: ${JSON.stringify(result.names)}; user-input requests are rejected by the companion.\n`;
  }),
  async () => `Concurrent reviewer probe: ${JSON.stringify(await probeReviewerConcurrency(codexBinary))}\n`,
];
const lines = await runWithConcurrency(tasks, defaultProbeConcurrency(), (run) => run());
for (const line of lines) process.stdout.write(line);
