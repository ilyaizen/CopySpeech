import { describe, expect, it } from "vite-plus/test";
import en from "#lib/locales/en.json";
import { ALL_SETUP_ENTRIES } from "../engine-meta";
import { ENGINE_MODELS, modelChipLabel } from "../engine-models";

describe("engine row bubbles", () => {
  it("gives every trait an English label under engine.traits", () => {
    const labels: Record<string, string | undefined> = en.engine.traits;
    for (const entry of ALL_SETUP_ENTRIES) {
      for (const trait of entry.traits) {
        expect(labels[trait], `${entry.id}: ${trait}`).toBeTruthy();
      }
    }
  });

  it("marks every cloud engine as needing internet", () => {
    for (const entry of ALL_SETUP_ENTRIES.filter((e) => e.kind === "cloud")) {
      expect(entry.traits, entry.id).toContain("needsInternet");
    }
  });

  it("marks every engine with an API key field as needing an API key", () => {
    for (const entry of ALL_SETUP_ENTRIES.filter((e) => e.credential !== "none")) {
      expect(entry.traits, entry.id).toContain("needsApiKey");
    }
  });

  it("gives every local engine a download size and no cloud engine one", () => {
    for (const entry of ALL_SETUP_ENTRIES) {
      if (entry.kind === "local") expect(entry.downloadSize, entry.id).toBeTruthy();
      else expect(entry.downloadSize, entry.id).toBeUndefined();
    }
  });
});

describe("model chip labels", () => {
  it("drops the owner prefix and lowercases the name", () => {
    expect(modelChipLabel("KaleComputer/kale-tts-1-nano")).toBe("kale-tts-1-nano");
    expect(modelChipLabel("TontaubeAI/TontaubeV1.1-Flash")).toBe("tontaubev1.1-flash");
  });

  it("keeps a bare ID as it is, lowercased", () => {
    expect(modelChipLabel("eleven_v4_turbo")).toBe("eleven_v4_turbo");
    expect(modelChipLabel("gemini-3.8-flash-tts")).toBe("gemini-3.8-flash-tts");
  });

  it("shows the exact model ID in the tooltip, never the chip text", () => {
    for (const models of Object.values(ENGINE_MODELS)) {
      for (const model of models) {
        expect(model.id).toBe(model.id.trim());
        expect(modelChipLabel(model.id)).toBe(
          model.id.slice(model.id.lastIndexOf("/") + 1).toLowerCase()
        );
      }
    }
  });
});

describe("deprecated model notes", () => {
  it("dates and names a replacement for every OpenAI model that OpenAI deprecates", () => {
    const openai = ENGINE_MODELS.openai;
    expect(openai.map((m) => m.id)).toEqual(["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]);
    for (const model of openai) {
      expect(model.deprecation, model.id).toEqual({
        shutdown: "2027-01-06",
        replacement: "gpt-realtime-2.1-mini"
      });
    }
  });

  it("lists the Mistral model the app sends as a chip", () => {
    const ids = ENGINE_MODELS.mistral.map((m) => m.id);
    expect(ids).toContain("voxtral-mini-tts-3-0");
    for (const model of ENGINE_MODELS.mistral) {
      expect(Object.hasOwn(model, "deprecation"), model.id).toBe(false);
    }
  });

  it("gives the English note a {date} placeholder", () => {
    const dashboard: Record<string, string | undefined> = en.engines.dashboard;
    expect(dashboard.deprecatedNote).toContain("{date}");
  });
});
