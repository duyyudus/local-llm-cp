import { describe, expect, it } from "vitest";

import { endpointUrl } from "./endpoint";

describe("endpointUrl", () => {
  it("replaces a wildcard bind address with the host address", () => {
    expect(endpointUrl({ engine: "llama.cpp", host: "0.0.0.0", port: 8080 }, "192.168.1.20")).toBe(
      "http://192.168.1.20:8080/v1",
    );
  });

  it("keeps an explicit bind address", () => {
    expect(endpointUrl({ engine: "tabbyapi", host: "10.0.0.5", port: 5000 }, "192.168.1.20")).toBe(
      "http://10.0.0.5:5000/v1",
    );
  });

  it("omits /v1 for ComfyUI and brackets IPv6", () => {
    expect(endpointUrl({ engine: "comfyui", host: "::", port: 8188 }, "fd00::2")).toBe(
      "http://[fd00::2]:8188",
    );
  });
});
