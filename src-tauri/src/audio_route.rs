//! Keep CopySpeech's own audio on the desktop's current default sink (Linux).
//!
//! WebKitGTK opens one long-lived WebAudio stream in its web process. When
//! that stream is moved away from the default sink, WirePlumber records an
//! explicit `target` for `CopySpeech` in its stream-properties state. On later
//! launches WirePlumber restores that target, so CopySpeech keeps playing on
//! the old device while other apps follow the desktop default (for example
//! after connecting Bluetooth speakers). Moving the stream back onto the
//! default sink clears the saved target, so this module does that at startup,
//! when the default sink changes, and when playback starts.

#[cfg(not(target_os = "linux"))]
use tauri::AppHandle;

#[cfg(not(target_os = "linux"))]
pub fn start(_app: &AppHandle) {}

#[cfg(target_os = "linux")]
pub use linux::start;

#[cfg(target_os = "linux")]
mod linux {
    use crate::pulse;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Listener};

    /// Minimum gap between reconciles, so a burst of server events (device
    /// connect, profile change) does not spawn `pactl` for every line.
    const SETTLE: Duration = Duration::from_millis(150);
    /// Grace period after a new sink-input before comparing sinks: the server
    /// reports the stream before WirePlumber links it, so `sink` is briefly
    /// unset and would look like a wrong route.
    const NEW_STREAM_SETTLE: Duration = Duration::from_millis(300);
    /// Wait before respawning `pactl subscribe` if it exits.
    const RETRY: Duration = Duration::from_secs(2);

    pub fn start(app: &AppHandle) {
        app.listen("playback-started", |_| reconcile());
        let spawned = std::thread::Builder::new()
            .name("audio-route".into())
            .spawn(watch_events);
        if let Err(e) = spawned {
            log::warn!("[AudioRoute] could not start default-sink watcher: {e}");
        }
    }

    /// Move our own playback streams onto the current default sink.
    fn reconcile() {
        let Some(default) = pulse::default_sink() else {
            return;
        };
        let Some(inputs) = pulse::sink_inputs() else {
            return;
        };
        let Some(default_index) = pulse::sink_names()
            .into_iter()
            .find_map(|(index, name)| (name == default).then_some(index))
        else {
            return;
        };
        let own = pulse::own_tree();
        for input in inputs.iter().filter(|i| pulse::is_own(i, &own)) {
            if input.sink != default_index && pulse::move_sink_input(input.index, &default) {
                log::info!(
                    "[AudioRoute] moved CopySpeech stream {} to default sink {default}",
                    input.index
                );
            }
        }
    }

    fn watch_events() {
        let mut warned = false;
        loop {
            let mut command = Command::new("pactl");
            command
                .arg("subscribe")
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            match crate::child_guard::die_with_parent(&mut command).spawn() {
                Ok(mut child) => {
                    warned = false;
                    // Heal a stream that already exists (stale target pin).
                    reconcile();
                    if let Some(stdout) = child.stdout.take() {
                        let mut last = Instant::now() - SETTLE;
                        for line in BufReader::new(stdout).lines() {
                            let Ok(line) = line else { break };
                            if !is_relevant(&line) {
                                continue;
                            }
                            if let Some(wait) = SETTLE.checked_sub(last.elapsed()) {
                                std::thread::sleep(wait);
                            }
                            if line.contains("'new' on sink-input") {
                                std::thread::sleep(NEW_STREAM_SETTLE);
                            }
                            reconcile();
                            last = Instant::now();
                        }
                    }
                    let _ = child.wait();
                }
                Err(e) => {
                    if !warned {
                        log::warn!("[AudioRoute] pactl subscribe unavailable: {e}");
                        warned = true;
                    }
                }
            }
            std::thread::sleep(RETRY);
        }
    }

    /// Default-sink changes and sink/card churn decide where streams go; a new
    /// sink-input is a CopySpeech stream appearing, possibly on a pinned
    /// device. Volume `change on sink-input` events are our own ducking and
    /// must not trigger a move.
    fn is_relevant(line: &str) -> bool {
        line.contains("on server")
            || line.contains("on sink #")
            || line.contains("on card #")
            || line.contains("'new' on sink-input")
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reacts_to_sink_and_default_events_only() {
            assert!(is_relevant("Event 'change' on server #4294967295"));
            assert!(is_relevant("Event 'new' on sink #3868"));
            assert!(is_relevant("Event 'change' on card #3864"));
            assert!(is_relevant("Event 'new' on sink-input #4700"));
            assert!(!is_relevant("Event 'change' on sink-input #4148"));
            assert!(!is_relevant("Event 'remove' on client #4314"));
        }
    }
}
