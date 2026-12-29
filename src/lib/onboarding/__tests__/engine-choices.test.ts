import { expect, it } from "vite-plus/test";
import { ENGINE_CHOICES, RECOMMENDED_ENGINE_ID, visibleEngineChoices } from "../engine-choices.js";

it("lists kale, tiny-voca, and edge as onboarding cards, the recommended engine first", () => {
  expect(ENGINE_CHOICES.map((choice) => choice.id)).toEqual(["kale", "tiny-voca", "edge"]);
  expect(ENGINE_CHOICES[0].id).toBe(RECOMMENDED_ENGINE_ID);
});

it("recommends Kale TTS on every platform and shows its installer everywhere", () => {
  expect(RECOMMENDED_ENGINE_ID).toBe("kale");
  for (const platform of ["windows", "macos", "linux"]) {
    const visible = visibleEngineChoices(platform);
    expect(
      visible.map((choice) => choice.id),
      platform
    ).toEqual(["kale", "tiny-voca", "edge"]);
    const kale = visible.find((choice) => choice.id === "kale");
    expect(kale?.installer, platform).toBe("kale");
    expect(kale?.installVoices[0], platform).toBe("Kenzie");
  }
  for (const choice of ENGINE_CHOICES) {
    if (choice.installer !== null) {
      expect(choice.installVoices.length, choice.id).toBeGreaterThan(0);
    }
  }
});
