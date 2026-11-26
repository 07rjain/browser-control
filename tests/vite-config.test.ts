import { describe, expect, it } from "vitest";
import configure from "../vite.config";

const config = configure({ command: "build", mode: "production" });

describe("extension build configuration", () => {
  it("does not emit cross-world module preload links", () => {
    expect(config.build?.modulePreload).toBe(false);
  });

  it("builds the packaged page recorder beside the page executor", () => {
    const input = config.build?.rollupOptions?.input;
    expect(input).toMatchObject({
      pageExecutor: expect.stringContaining("page-executor.ts"),
      pageRecorder: expect.stringContaining("page-recorder.ts"),
    });
  });

  it("builds the Pomerado test extension in a separate directory", () => {
    expect(config.build?.outDir).toBe("dist");
    expect(configure({ command: "build", mode: "pomerado" }).build?.outDir).toBe("dist-pomerado");
  });
});
