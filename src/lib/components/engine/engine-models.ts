// Model IDs per engine, each with the provider page it was checked against.
// IDs come from the catalog (src-tauri/src/tts/catalog.rs) and the installers.
// Engines with no model choice (edge, xai) have no entry and show no row.

export interface EngineModel {
  /** Exact model ID as the provider or installer uses it. */
  id: string;
  sourceUrl: string;
  /** Set only when the provider's deprecation notice covers this model. */
  deprecation?: {
    /** Shutdown date, YYYY-MM-DD. */
    shutdown: string;
    /** Model the provider names as the replacement. */
    replacement: string;
  };
}

// OpenAI's deprecations page (checked 2026-12-05) names this replacement for
// tts-1, tts-1-hd, and gpt-4o-mini-tts. It runs on the Realtime API, not on
// /v1/audio/speech, so it is not a drop-in model swap.
const OPENAI_DEPRECATION = {
  shutdown: "2027-01-06",
  replacement: "gpt-realtime-2.1-mini"
};

// Mistral model card (checked 2026-12-05). The app sends voxtral-mini-tts-3-0.
const MISTRAL_VOXTRAL_TTS = "https://docs.mistral.ai/models/voxtral-mini-tts-3-0";

const ELEVENLABS_MODELS = "https://elevenlabs.io/docs/overview/models";
const FISH_CAPABILITIES = "https://docs.fish.audio/overview/capabilities";
const CARTESIA_LATEST = "https://docs.cartesia.ai/build-with-cartesia/tts-models/latest";
const CARTESIA_OLDER = "https://docs.cartesia.ai/build-with-cartesia/tts-models/older-models";
const GEMINI_FLASH = "https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-tts";
const GEMINI_FLASH_LITE = "https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash-lite-tts";
// The en-us page documents MAI-Voice-2.1 and MAI-Voice-2.1-Flash (checked 2026-12-05).
const MAI_VOICES = "https://learn.microsoft.com/en-us/azure/ai-services/speech-service/mai-voices";
// Kept from the earlier source: the en-us page above does not confirm these two IDs.
const MAI_VOICES_PREVIOUS =
  "https://learn.microsoft.com/vi-vn/Azure/ai-services/speech-service/mai-voices";
const PIPER_VOICES = "https://huggingface.co/rhasspy/piper-voices";

function hf(repo: string): string {
  return `https://huggingface.co/${repo}`;
}

export const ENGINE_MODELS = {
  kitten: [
    { id: "KittenML/kitten-tts-nano-0.8", sourceUrl: hf("KittenML/kitten-tts-nano-0.8") },
    { id: "KittenML/kitten-tts-micro-0.8", sourceUrl: hf("KittenML/kitten-tts-micro-0.8") },
    { id: "KittenML/kitten-tts-mini-0.8", sourceUrl: hf("KittenML/kitten-tts-mini-0.8") },
    { id: "KittenML/kitten-tts-nano-0.8-int8", sourceUrl: hf("KittenML/kitten-tts-nano-0.8-int8") }
  ],
  qwen: [
    {
      id: "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice",
      sourceUrl: hf("Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
    },
    {
      id: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
      sourceUrl: hf("Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice")
    }
  ],
  piper: [
    { id: "en_US-amy-medium", sourceUrl: PIPER_VOICES },
    { id: "en_US-lessac-medium", sourceUrl: PIPER_VOICES },
    { id: "en_US-ryan-medium", sourceUrl: PIPER_VOICES },
    { id: "en_US-joe-medium", sourceUrl: PIPER_VOICES },
    { id: "en_US-libritts-medium", sourceUrl: PIPER_VOICES }
  ],
  kokoro: [{ id: "kokoro-v1.0-duration.onnx", sourceUrl: hf("hexgrad/Kokoro-82M") }],
  pocket: [{ id: "kyutai/pocket-tts", sourceUrl: hf("kyutai/pocket-tts") }],
  "tiny-voca": [{ id: "n4ze3m/tiny-voca", sourceUrl: hf("n4ze3m/tiny-voca") }],
  kale: [{ id: "KaleComputer/kale-tts-1-nano", sourceUrl: hf("KaleComputer/kale-tts-1-nano") }],
  "tontaube-flash": [
    { id: "TontaubeAI/TontaubeV1.1-Flash", sourceUrl: hf("TontaubeAI/TontaubeV1.1-Flash") }
  ],
  openai: [
    {
      id: "gpt-4o-mini-tts",
      sourceUrl: "https://developers.openai.com/api/docs/models/gpt-4o-mini-tts",
      deprecation: OPENAI_DEPRECATION
    },
    {
      id: "tts-1",
      sourceUrl: "https://developers.openai.com/api/docs/models/tts-1",
      deprecation: OPENAI_DEPRECATION
    },
    {
      id: "tts-1-hd",
      sourceUrl: "https://developers.openai.com/api/docs/models/tts-1-hd",
      deprecation: OPENAI_DEPRECATION
    }
  ],
  elevenlabs: [
    { id: "eleven_v4", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_v4_turbo", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_v3", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_v3_conversational", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_multilingual_v2", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_flash_v2_5", sourceUrl: ELEVENLABS_MODELS },
    { id: "eleven_flash_v2", sourceUrl: ELEVENLABS_MODELS }
  ],
  fish: [
    { id: "s2.1-pro", sourceUrl: FISH_CAPABILITIES },
    { id: "s2.1-pro-free", sourceUrl: FISH_CAPABILITIES },
    { id: "s2-pro", sourceUrl: FISH_CAPABILITIES },
    { id: "drama-3", sourceUrl: "https://docs.fish.audio/features/text-to-speech/drama-3" }
  ],
  cartesia: [
    { id: "sonic-3.6", sourceUrl: CARTESIA_LATEST },
    { id: "sonic-3.5", sourceUrl: CARTESIA_OLDER }
  ],
  google: [
    { id: "gemini-3.8-flash-tts", sourceUrl: GEMINI_FLASH },
    { id: "gemini-3.8-flash-lite-tts", sourceUrl: GEMINI_FLASH_LITE }
  ],
  mistral: [
    { id: "voxtral-mini-tts-3-0", sourceUrl: MISTRAL_VOXTRAL_TTS },
    { id: "voxtral-mini-tts-latest", sourceUrl: MISTRAL_VOXTRAL_TTS },
    { id: "voxtral-mini-tts-3", sourceUrl: MISTRAL_VOXTRAL_TTS }
  ],
  microsoft: [
    { id: "mai-voice-2", sourceUrl: MAI_VOICES_PREVIOUS },
    { id: "mai-voice-2-flash", sourceUrl: MAI_VOICES_PREVIOUS },
    { id: "mai-voice-2.1", sourceUrl: MAI_VOICES },
    { id: "mai-voice-2.1-flash", sourceUrl: MAI_VOICES }
  ]
} satisfies Record<string, EngineModel[]>;

// Named lookup for the panel: engines without a model choice (edge, xai) have
// no entry, so a lookup by engine id tolerates a miss.
export function engineModels(engineId: string): EngineModel[] {
  if (!Object.hasOwn(ENGINE_MODELS, engineId)) return [];
  // SAFETY: Object.hasOwn just proved `engineId` is a key of ENGINE_MODELS.
  return ENGINE_MODELS[engineId as keyof typeof ENGINE_MODELS];
}

// Chip text: the model name without its owner prefix, in lowercase. A
// projection of `id`, so the chip cannot drift from the real ID. The chip
// tooltip and its accessible name keep the full, exact `id`.
export function modelChipLabel(id: string): string {
  return id.slice(id.lastIndexOf("/") + 1).toLowerCase();
}
