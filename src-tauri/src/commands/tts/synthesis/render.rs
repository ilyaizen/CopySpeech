use super::*;
use base64::Engine;
use config::TtsEngine;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RenderRequest {
    text: String,
    profile_id: Option<String>,
    #[serde(default)]
    post_process: bool,
}

impl RenderRequest {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.text.trim().is_empty() || self.text.encode_utf16().count() > 4000 {
            return Err("expected 1 to 4000 UTF-16 units of text".into());
        }
        if self
            .profile_id
            .as_ref()
            .is_some_and(|id| id.trim().is_empty())
        {
            return Err("empty profile id".into());
        }
        Ok(())
    }
}

// A valid alignment alone does not prove provenance: Fish and several
// wrappers send proportional estimates through the same caption channel.
fn native_timing(engine: &TtsEngine) -> bool {
    matches!(
        engine,
        TtsEngine::ElevenLabs
            | TtsEngine::Edge
            | TtsEngine::Cartesia
            | TtsEngine::Piper
            | TtsEngine::Kokoro
            | TtsEngine::Xai
            | TtsEngine::Neutts
    )
}

pub(crate) async fn render_segment(
    cfg: &AppConfig,
    request: RenderRequest,
) -> Result<String, (u16, String)> {
    let _turn = super::super::queued_gate::try_render_turn().ok_or((409, "reading busy".into()))?;
    let scope = AbortScope::begin();
    let id = request
        .profile_id
        .as_ref()
        .unwrap_or(&cfg.tts.active_profile_id);
    let profile = cfg
        .tts
        .profiles
        .iter()
        .find(|p| p.id == *id)
        .ok_or((400, "unknown profile".into()))?;
    let eff = super::super::helpers::resolve_profile(profile, &cfg.tts);
    let text = crate::sanitize::sanitize_text(&request.text, &cfg.sanitization);
    if text.trim().is_empty() {
        return Err((400, "nothing to render".into()));
    }
    let text = crate::post_process::try_process_for_profile(
        text,
        &post_process_for_profile(&cfg.post_process, &eff.post_process),
        eff.post_process.enabled,
        &cfg.sanitization,
        request.post_process,
        post_process_gate_for_effective(&eff, cfg.general.experimental_enabled),
    )
    .await;
    if text.trim().is_empty() || text.encode_utf16().count() > 4000 {
        return Err((400, "invalid processed text length".into()));
    }
    let backend = Arc::new(create_backend_from_effective(&eff, &cfg.tts));
    let mut parts = Vec::new();
    if pagination::should_paginate(&text, &cfg.pagination) {
        parts.extend(
            pagination::paginate_text(&text, &cfg.pagination)
                .into_iter()
                .map(|part| part.text),
        );
    }
    if parts.len() <= 1 {
        parts = vec![text.clone()];
    }
    let mut fragments = Vec::new();
    let mut bytes = 0;
    for part in parts {
        if scope.aborted() {
            return Err((409, "render cancelled".into()));
        }
        let mut audio = synthesize_async(backend.clone(), part.clone(), eff.voice.clone(), scope)
            .await
            .map_err(|_| (500, "synthesis failed".to_string()))?;
        if audio.bytes.is_empty() || scope.aborted() {
            return Err((500, "empty or cancelled render".into()));
        }
        bytes += audio.bytes.len();
        if bytes > 32 * 1024 * 1024 {
            return Err((413, "split this segment".into()));
        }
        if !native_timing(&eff.engine) {
            audio.captions = None;
        }
        fragments.push((audio, part));
    }
    // Normalize even a single compressed response to the same PCM16 wire format.
    let audio = crate::tts::captions::concat_speech(fragments)
        .map_err(|_| (500, "invalid audio".to_string()))?;
    if audio.bytes.len() <= 44 || audio.bytes.len() > 32 * 1024 * 1024 {
        return Err((500, "empty or oversized audio".into()));
    }
    Ok(serde_json::json!({
        "wav_base64": base64::engine::general_purpose::STANDARD.encode(audio.bytes),
        "text": text, "captions": audio.captions, "engine": engine_str(&eff.engine),
        "voice": eff.voice, "profile_id": profile.id, "speed": profile.speed, "pitch": profile.pitch
    })
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_are_not_native() {
        for engine in [
            TtsEngine::Fish,
            TtsEngine::Kitten,
            TtsEngine::Kale,
            TtsEngine::TinyVoca,
            TtsEngine::Qwen,
            TtsEngine::Local,
        ] {
            assert!(!native_timing(&engine));
        }
        assert!(native_timing(&TtsEngine::Kokoro));
        // NeuTTS Mini 1 reports its own word times from the model.
        assert!(native_timing(&TtsEngine::Neutts));
    }

    #[tokio::test]
    #[ignore = "requires the installed English Kokoro engine"]
    async fn live_render_kokoro() {
        let mut cfg = AppConfig::default();
        cfg.tts.profiles = vec![config::default_kokoro_profile()];
        let before = serde_json::to_value(&cfg).unwrap();
        for (id, text) in [
            ("array", "An array stores 3 values in JavaScript."),
            ("index", "Use index zero to read the first value."),
        ] {
            let request = RenderRequest {
                text: text.into(),
                profile_id: Some(cfg.tts.profiles[0].id.clone()),
                post_process: false,
            };
            let body = render_segment(&cfg, request).await.unwrap();
            let result: serde_json::Value = serde_json::from_str(&body).unwrap();
            assert!(result["captions"]["words"]
                .as_array()
                .is_some_and(|w| !w.is_empty()));
            if let Some(dir) = std::env::var_os("COPYSPEECH_RENDER_PROBE_DIR") {
                use std::io::Write;
                std::fs::File::create_new(std::path::PathBuf::from(dir).join(format!("{id}.json")))
                    .unwrap()
                    .write_all(body.as_bytes())
                    .unwrap();
            }
        }
        assert_eq!(before, serde_json::to_value(cfg).unwrap());
    }
}
