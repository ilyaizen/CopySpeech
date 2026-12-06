import { expect, it } from "vite-plus/test";
import { ENGINE_CHOICES, RECOMMENDED_ENGINE_ID, visibleEngineChoices } from "../engine-choices.js";

it("lists only tiny-voca, kale, and edge as onboarding cards, tiny-voca first", () => {
  expect(ENGINE_CHOICES.map((choice) => choice.id)).toEqual(["tiny-voca", "kale", "edge"]);
});

it("recommends tiny-voca on every platform", () => {
  expect(RECOMMENDED_ENGINE_ID).toBe("tiny-voca");
  for (const platform of ["windows", "macos", "linux"]) {
    const visible = visibleEngineChoices(platform);
    const ids = visible.map((choice) => choice.id);
    expect(ids.includes("kale"), platform).toBe(platform === "windows");
    expect(ids).toContain(RECOMMENDED_ENGINE_ID);
  }
  for (const choice of ENGINE_CHOICES) {
    if (choice.installer !== null) {
      expect(choice.installVoices.length, choice.id).toBeGreaterThan(0);
    }
  }
});
