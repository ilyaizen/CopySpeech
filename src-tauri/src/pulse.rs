//! Minimal PipeWire/Pulse client backed by the `pactl` CLI (Linux only).
//!
//! CopySpeech's audible playback runs in the WebKit webview, and the audio
//! server on Omarchy/Arch desktops is PipeWire through pipewire-pulse. `pactl`
//! ships with libpulse, which pipewire-pulse depends on, so shelling out to it
//! avoids linking another client library. Helpers return `None` when `pactl`
//! is missing or the server refuses a request; callers log and skip.

use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};
use std::process::Command;

/// Normal volume (100%) as a raw PipeWire/Pulse channel value.
pub const PA_VOLUME_NORM: f32 = 65536.0;

#[derive(Debug, Clone, Deserialize)]
pub struct ChannelVolume {
    pub value: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SinkInput {
    pub index: u32,
    #[serde(default)]
    pub sink: u32,
    #[serde(default)]
    pub volume: BTreeMap<String, ChannelVolume>,
    #[serde(default)]
    pub properties: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
struct Sink {
    index: u32,
    name: String,
}

/// Run `pactl` with `args`, returning stdout on success.
pub fn run(args: &[&str]) -> Option<String> {
    let out = Command::new("pactl").args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Name of the desktop's current default output sink.
pub fn default_sink() -> Option<String> {
    run(&["get-default-sink"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Every live playback stream on the audio server.
pub fn sink_inputs() -> Option<Vec<SinkInput>> {
    let json = run(&["-f", "json", "list", "sink-inputs"])?;
    serde_json::from_str(&json).ok()
}

/// Sink index to sink name, for matching a stream's `sink` field.
pub fn sink_names() -> BTreeMap<u32, String> {
    let Some(json) = run(&["-f", "json", "list", "sinks"]) else {
        return BTreeMap::new();
    };
    let Ok(sinks) = serde_json::from_str::<Vec<Sink>>(&json) else {
        return BTreeMap::new();
    };
    sinks.into_iter().map(|s| (s.index, s.name)).collect()
}

/// Loudest channel's volume as a ratio (1.0 = 100%).
pub fn volume_ratio(input: &SinkInput) -> Option<f32> {
    input
        .volume
        .values()
        .map(|c| c.value as f32 / PA_VOLUME_NORM)
        .reduce(f32::max)
}

/// Raw PipeWire/Pulse channel value for a volume ratio.
pub fn raw_volume(ratio: f32) -> u32 {
    (ratio.max(0.0) * PA_VOLUME_NORM).round() as u32
}

/// Set a stream's volume on every channel. `pactl` treats a bare integer as a
/// raw channel value, so `raw_volume` keeps the full 0..65536 precision.
pub fn set_sink_input_volume(index: u32, ratio: f32) {
    let index = index.to_string();
    let raw = raw_volume(ratio).to_string();
    let _ = run(&["set-sink-input-volume", &index, &raw]);
}

/// Move a stream to `sink` (index or name).
pub fn move_sink_input(index: u32, sink: &str) -> bool {
    let index = index.to_string();
    run(&["move-sink-input", &index, sink]).is_some()
}

/// Our PID plus every process it transitively spawned, from `/proc/<pid>/stat`.
pub fn own_tree() -> HashSet<u32> {
    let mut pairs = Vec::new();
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return HashSet::from([std::process::id()]);
    };
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // The comm field can hold spaces and parentheses; the fields after the
        // last ')' start with state, then ppid.
        if let Some((_, rest)) = stat.rsplit_once(')') {
            if let Some(ppid) = rest
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse::<u32>().ok())
            {
                pairs.push((pid, ppid));
            }
        }
    }
    crate::audio_duck::descendants(std::process::id(), &pairs)
}

/// True for streams CopySpeech opened: its named webview audio or any process
/// in our tree (WebKitGTK spawns a separate web process per window).
pub fn is_own(input: &SinkInput, own: &HashSet<u32>) -> bool {
    if input
        .properties
        .get("application.name")
        .is_some_and(|name| name == "CopySpeech")
    {
        return true;
    }
    input
        .properties
        .get("application.process.id")
        .and_then(|pid| pid.parse::<u32>().ok())
        .is_some_and(|pid| own.contains(&pid))
}

/// Desktop event sounds carry `media.role=event`; leave them alone, like the
/// Windows backend leaves system sounds alone.
pub fn is_system_sound(input: &SinkInput) -> bool {
    input
        .properties
        .get("media.role")
        .is_some_and(|role| role == "event")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"[{"index": 4148, "sink": 3868, "mute": false, "volume": {"front-left": {"value": 65536}, "front-right": {"value": 98304}}, "properties": {"application.name": "CopySpeech", "application.process.id": "289744", "media.role": "webaudio"}}]"#;

    #[test]
    fn parses_sink_inputs_and_scales_volume() {
        let inputs: Vec<SinkInput> = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(inputs.len(), 1);
        let input = &inputs[0];
        assert_eq!(input.index, 4148);
        assert_eq!(input.sink, 3868);
        let ratio = volume_ratio(input).unwrap();
        assert!((ratio - 1.5).abs() < 1e-6);
        assert_eq!(raw_volume(ratio), 98304);
        assert_eq!(raw_volume(0.1), 6554);
        assert_eq!(raw_volume(-1.0), 0);
    }

    #[test]
    fn identifies_own_streams_and_system_sounds() {
        let inputs: Vec<SinkInput> = serde_json::from_str(SAMPLE).unwrap();
        let own = HashSet::from([289744]);
        assert!(is_own(&inputs[0], &own));
        assert!(is_own(&inputs[0], &HashSet::new()));
        assert!(!is_system_sound(&inputs[0]));

        let other = SinkInput {
            index: 7,
            sink: 1,
            volume: BTreeMap::new(),
            properties: BTreeMap::from([
                ("application.name".to_string(), "Spotify".to_string()),
                ("application.process.id".to_string(), "999".to_string()),
                ("media.role".to_string(), "event".to_string()),
            ]),
        };
        assert!(!is_own(&other, &own));
        assert!(is_system_sound(&other));
        assert!(volume_ratio(&other).is_none());
    }
}
