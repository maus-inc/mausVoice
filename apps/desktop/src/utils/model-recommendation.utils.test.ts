import { describe, expect, it } from "vitest";
import {
  getDeviceModelTier,
  getHardwareSummary,
  getModelDeviceTier,
  getModelFit,
  getRecommendedModel,
  getUsableGpu,
} from "./model-recommendation.utils";
import { SystemCapabilities } from "../types/system-capabilities.types";

const caps = (ramGb: number, withGpu = false): SystemCapabilities => ({
  ramGb,
  cpuCores: 8,
  gpus: withGpu
    ? [
        {
          name: "Test GPU",
          vendor: 0x10de,
          device: 1,
          deviceType: "DiscreteGpu",
          backend: "Vulkan",
        },
      ]
    : [],
});

describe("getDeviceModelTier", () => {
  it("lowers the tier for small-RAM machines and raises it with a GPU", () => {
    expect(getDeviceModelTier(caps(3))).toBe(0);
    expect(getDeviceModelTier(caps(6))).toBe(1);
    expect(getDeviceModelTier(caps(8))).toBe(1);
    expect(getDeviceModelTier(caps(12))).toBe(2);
    expect(getDeviceModelTier(caps(32))).toBe(3);
    expect(getDeviceModelTier(caps(3, true))).toBe(1);
    expect(getDeviceModelTier(caps(12, true))).toBe(3);
  });

  it("treats unknown capabilities as the most constrained tier", () => {
    expect(getDeviceModelTier(null)).toBe(0);
  });
});

describe("getModelFit", () => {
  it("discourages large on tiny machines", () => {
    expect(getModelFit(caps(3), "large").level).toBe("discouraged");
  });

  it("recommends small models on capable machines", () => {
    expect(getModelFit(caps(32), "small").level).toBe("recommended");
  });

  it("allows large with a GPU on an 8GB machine (one-tier relax)", () => {
    const fit = getModelFit(caps(8, true), "large");
    expect(fit.level === "acceptable" || fit.level === "caution").toBe(true);
  });

  it("warns about turbo and refuses large on the 8 GB board machine", () => {
    // The design board draws this machine: 8 GB, four cores, no GPU. Turbo
    // carries the amber warning and large the red one.
    const board = caps(8);
    expect(getModelFit(board, "turbo")).toEqual({
      level: "caution",
      tierGap: -1,
    });
    expect(getModelFit(board, "large").level).toBe("discouraged");
    expect(getModelFit(board, "medium").level).toBe("caution");
    expect(getModelFit(board, "base").level).toBe("recommended");
    expect(getModelFit(board, "small").level).toBe("acceptable");
  });

  it("does not relax an ONNX model's fit on a GPU machine", () => {
    // Parakeet, Canary and SenseVoice load through ONNX Runtime or sherpa-onnx,
    // which the sidecar runs on the CPU. A GPU must not make them look lighter.
    for (const model of [
      "canary-1b",
      "parakeet-ctc-0.6b",
      "parakeet-tdt-0.6b",
      "sense-voice",
    ] as const) {
      expect(getModelFit(caps(8, true), model)).toEqual(
        getModelFit(caps(8, false), model),
      );
    }
    expect(getModelFit(caps(8, true), "canary-1b").level).toBe("acceptable");
    // On 3 GB the old GPU step made SenseVoice look acceptable; RAM alone
    // cannot run it, and the GPU never runs it either.
    expect(getModelFit(caps(3, true), "sense-voice").level).toBe("caution");
    expect(getModelFit(caps(3, true), "sense-voice")).toEqual(
      getModelFit(caps(3, false), "sense-voice"),
    );
  });

  it("keeps the GPU relax for the family that can use it", () => {
    expect(getModelDeviceTier(caps(12, true), "medium")).toBe(3);
    expect(getModelDeviceTier(caps(12, false), "medium")).toBe(2);
    expect(getModelDeviceTier(caps(12, true), "canary-1b")).toBe(2);
  });
});

describe("getRecommendedModel", () => {
  it("picks base on constrained machines and turbo/large on strong ones", () => {
    expect(getRecommendedModel(caps(3))).toBe("base");
    expect(getRecommendedModel(caps(6))).toBe("base");
    expect(getRecommendedModel(caps(8))).toBe("base");
    expect(getRecommendedModel(caps(12))).toBe("medium");
    expect(getRecommendedModel(caps(32))).toBe("turbo");
    expect(getRecommendedModel(caps(32, true))).toBe("large");
  });

  it("never picks a model it then warns about", () => {
    for (const machine of [
      caps(3),
      caps(6),
      caps(8),
      caps(12),
      caps(32),
      caps(32, true),
      // A GPU machine below the ceiling is where the GPU tier relaxation can
      // regress without the 32 GB case noticing.
      caps(3, true),
      caps(6, true),
      caps(8, true),
      caps(12, true),
    ]) {
      const fit = getModelFit(machine, getRecommendedModel(machine));
      expect(["recommended", "acceptable"]).toContain(fit.level);
    }
    // One step below the ceiling is where the chip reads "Recommended".
    expect(getModelFit(caps(32), "turbo").level).toBe("recommended");
  });
});

describe("getUsableGpu", () => {
  it("accepts only a discrete Vulkan adapter", () => {
    expect(getUsableGpu(caps(8, true))?.name).toBe("Test GPU");
    expect(getUsableGpu(caps(8))).toBeNull();
    expect(getUsableGpu(null)).toBeNull();
    expect(
      getUsableGpu({
        ramGb: 8,
        cpuCores: 8,
        gpus: [
          {
            name: "Integrated",
            vendor: 0x8086,
            device: 2,
            deviceType: "IntegratedGpu",
            backend: "Vulkan",
          },
          {
            name: "Other backend",
            vendor: 0x10de,
            device: 3,
            deviceType: "DiscreteGpu",
            backend: "Dx12",
          },
        ],
      }),
    ).toBeNull();
  });
});

describe("getHardwareSummary", () => {
  it("keeps unknown distinct from an answered machine with no GPU", () => {
    expect(getHardwareSummary(null)).toBeNull();
    expect(getHardwareSummary(caps(8))).toEqual({
      ramGb: 8,
      cpuCores: 8,
      gpu: null,
    });
    expect(getHardwareSummary(caps(8, true))?.gpu?.name).toBe("Test GPU");
  });
});
