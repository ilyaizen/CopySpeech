import { isStringTag, type ParsedJson } from "./untrusted";

// Kale TTS voices in kale-tts-1-nano (voices.json at the pinned revision).
// The picker reads names and descriptions from voices.json at runtime; these
// ids are the static contract used to validate persisted settings and to show
// something sensible if the catalog file cannot be read.
export const DEFAULT_VOICE_ID = "s057b"; // Kenzie
export const DEFAULT_VOICE_NAME = "Kenzie";
export const VOICE_IDS = [
  "s057b", // Kenzie
  "f06", // Simone
  "d03", // Amy (en-gb)
  "w165", // Frankie
  "w602", // Darlene
  "m3", // Owen
  "t071", // Toby
  "d13", // Jack (en-gb)
  "x328", // Earl
  "h013f" // Magnus
] as const;

export function isVoiceId(id: ParsedJson): id is (typeof VOICE_IDS)[number] {
  return VOICE_IDS.some((known) => known === id);
}

export interface VoiceInfo {
  id: string;
  name: string;
  description: string;
  accent: string;
  label: string;
}

interface VoicesJson {
  voices?: Array<{
    id?: string;
    name?: string;
    description?: string;
    accent?: string;
    order?: number;
  }>;
}

export async function loadVoices(baseUrl: string = document.baseURI): Promise<VoiceInfo[]> {
  try {
    const url = new URL("kale/models/kale-tts-1-nano/voices.json", baseUrl);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // SAFETY: response.json() is typed any; voices.json is the catalog packaged with the app, and every field read below is optional and tag-checked.
    const data = (await response.json()) as VoicesJson;
    const voices = (data.voices ?? [])
      .filter(
        (voice): voice is Required<Pick<NonNullable<typeof voice>, "id" | "name">> & typeof voice =>
          isStringTag(voice?.id) && isStringTag(voice?.name)
      )
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map((voice) => ({
        id: voice.id,
        name: voice.name,
        description: voice.description ?? "",
        accent: voice.accent ?? "en-us",
        label: voice.description ? `${voice.name} · ${voice.description}` : voice.name
      }));
    if (voices.length > 0) return voices;
  } catch {
    // Fall through to the static list below.
  }
  return VOICE_IDS.map((id) => ({ id, name: id, description: "", accent: "en-us", label: id }));
}
