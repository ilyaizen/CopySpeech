// Onboarding engine cards, in display order. Names are brand names and stay
// untranslated; every piece of copy renders through an i18n key so all nine
// locales ship the same card structure.
export type EngineChoice = {
  // TtsEngine serde id. Onboarding passes it to complete_onboarding.
  id: string;
  name: string;
  keyless: boolean;
  // Installer engine id for local engines that download during onboarding.
  installer: string | null;
  // Voices the installer receives. The first one becomes the profile default.
  installVoices: string[];
  // Operating systems that show the card. null shows it everywhere.
  platforms: string[] | null;
  detailKey: string;
};

export const ENGINE_CHOICES: EngineChoice[] = [
  {
    id: "tiny-voca",
    name: "tiny-voca",
    keyless: true,
    installer: "tiny-voca",
    installVoices: ["M2", "F2"],
    platforms: null,
    detailKey: "onboarding.engines.tinyvoca.detail"
  },
  {
    id: "kale",
    name: "Kale TTS",
    keyless: true,
    installer: "kale",
    installVoices: [
      "Kenzie",
      "Magnus",
      "Simone",
      "Amy",
      "Frankie",
      "Darlene",
      "Owen",
      "Toby",
      "Jack",
      "Earl"
    ],
    // Windows until the .sh twin gets a clean-install pass on macOS/Linux.
    platforms: ["windows"],
    detailKey: "onboarding.engines.kale.detail"
  },
  {
    id: "edge",
    name: "Edge-TTS",
    keyless: true,
    installer: null,
    installVoices: [],
    platforms: null,
    detailKey: "onboarding.engines.edge.detail"
  }
];

// Fresh-install default on every OS. Mirrors TtsEngine::default in
// src-tauri/src/config/tts.rs.
export const RECOMMENDED_ENGINE_ID = "tiny-voca";

export function visibleEngineChoices(platform: string): EngineChoice[] {
  return ENGINE_CHOICES.filter(
    (choice) => choice.platforms === null || choice.platforms.includes(platform)
  );
}
