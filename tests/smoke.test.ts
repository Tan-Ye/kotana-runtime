import { describe, expect, it } from "vitest";
import { KOTANA_RUNTIME_VERSION } from "../src/index.js";

describe("Kotana Runtime", () => {
  it("exposes its runtime version", () => {
    expect(KOTANA_RUNTIME_VERSION).toBe("0.1.0");
  });
});
