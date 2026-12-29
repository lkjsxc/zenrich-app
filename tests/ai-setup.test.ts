import { describe, expect, it } from "vitest";
import { localAiBadge } from "../src/ui/AiSetup";
import { formatBytes } from "../src/ui/local-names";

const status = (state: "missing" | "downloading" | "ready", bytes = 0) => ({
  state,
  asset: "model" as const,
  bytes,
  total: 5_060_482_240,
  model: "m",
});

describe("local AI setup labels", () => {
  it("names each state the student can be in", () => {
    const base = { checking: false, preparing: false, error: "" };
    expect(localAiBadge(base)).toBe("Checking…");
    expect(localAiBadge({ ...base, error: "x" })).toBe("Not available");
    expect(localAiBadge({ ...base, status: status("missing") })).toBe(
      "Not set up",
    );
    expect(
      localAiBadge({
        ...base,
        preparing: true,
        status: status("downloading", 2_530_241_120),
      }),
    ).toBe("Downloading 50%");
    expect(localAiBadge({ ...base, status: status("ready") })).toBe("Ready");
  });
  it("prints download sizes the way the setup copy does", () => {
    expect(formatBytes(5_060_482_240)).toBe("5.1 GB");
    expect(formatBytes(28_900_000)).toBe("29 MB");
  });
});
