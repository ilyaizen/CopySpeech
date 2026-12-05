//! Abort state: the generation that readings check, reading identities, and the
//! one orchestration that stops synthesis and playback together.

use crate::speak_requests;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager};

/// Bumped by each synthesis abort. Readings compare against the value they
/// began under, so an abort reaches only the readings already running.
static ABORT_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Allocates one identity per reading (a speak call with all its fragments).
/// Starts at 1: 0 means "not a reading", the value of a helper scope.
static READING_SEQ: AtomicU64 = AtomicU64::new(1);

/// The current abort generation. A reading that began under an older one is aborted.
pub(crate) fn generation() -> u64 {
    ABORT_GENERATION.load(Ordering::Relaxed)
}

/// The abort generation a synthesis began under, the control-server request it
/// serves (`speak_requests::NO_REQUEST` for every other reading), and the
/// reading identity carried on its playback events (0 for a helper scope).
#[derive(Clone, Copy)]
pub(crate) struct AbortScope {
    generation: u64,
    request: u64,
    reading: u64,
}

impl AbortScope {
    pub fn begin() -> Self {
        Self::begin_for_request(speak_requests::NO_REQUEST)
    }

    /// A helper scope: it ends on abort but names no reading, so events it
    /// emits carry no reading id.
    pub fn begin_reading() -> Self {
        Self::begin_reading_for_request(speak_requests::NO_REQUEST)
    }

    /// A scope that also ends when its control-server request is cancelled
    /// (`POST /stop {"request_id"}`), without touching any other reading.
    pub fn begin_for_request(request: u64) -> Self {
        Self {
            generation: ABORT_GENERATION.load(Ordering::Relaxed),
            request,
            reading: 0,
        }
    }

    /// A reading's scope: the abort generation and request of
    /// [`Self::begin_for_request`], plus a new process-wide reading identity
    /// that every playback event of this reading carries. When the scope
    /// serves a control-server request, the reading is attached to that
    /// request's registry entry, so a scoped stop can compare the audible
    /// reading with the request's own reading.
    pub fn begin_reading_for_request(request: u64) -> Self {
        Self::begin_reading_for_request_at_generation(
            request,
            ABORT_GENERATION.load(Ordering::Relaxed),
        )
    }

    /// Begin a reading under a generation captured before entering synthesis.
    pub fn begin_reading_for_request_at_generation(request: u64, generation: u64) -> Self {
        let reading = READING_SEQ.fetch_add(1, Ordering::Relaxed);
        speak_requests::attach_reading(request, reading);
        Self {
            generation,
            request,
            reading,
        }
    }

    pub fn request(self) -> u64 {
        self.request
    }

    /// The reading identity, or 0 for a helper scope.
    pub fn reading(self) -> u64 {
        self.reading
    }

    /// True once an abort has been requested after this scope began, or once
    /// this scope's own request has been cancelled.
    pub fn aborted(self) -> bool {
        ABORT_GENERATION.load(Ordering::Relaxed) != self.generation
            || speak_requests::is_cancelled(self.request)
    }
}

/// Abort any in-progress synthesis and stop playback.
/// Called from the abort_synthesis command and the tray Stop reading action.
pub(crate) fn do_abort_synthesis(app: &AppHandle) {
    log::info!("[Abort] Aborting synthesis");

    crate::tts::cli::kill_active_process();

    // Signal abort to the synthesis tasks already running
    ABORT_GENERATION.fetch_add(1, Ordering::Relaxed);

    // Reset synthesis state
    {
        let status = app.state::<crate::tray::JobStatus>();
        status.is_synthesizing.store(false, Ordering::Relaxed);
    }
    crate::tray::refresh(app);
    let _ = app.emit("synthesis-state-change", false);

    // Emit abort event for frontend feedback
    let _ = app.emit("synthesis-aborted", ());

    // Stop playback
    crate::commands::emit_playback_stop(app);
    {
        let player = app.state::<std::sync::Mutex<crate::audio::AudioPlayer>>();
        if let Ok(mut p) = player.lock() {
            p.stop();
            p.set_playing_entry_id(None);
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_scopes_allocate_distinct_identities_and_helpers_keep_zero() {
        let first = AbortScope::begin_reading().reading();
        let second =
            AbortScope::begin_reading_for_request(crate::speak_requests::NO_REQUEST).reading();
        assert_ne!(first, 0, "a reading scope must carry a reading identity");
        assert_ne!(second, 0, "a reading scope must carry a reading identity");
        assert_ne!(first, second, "each reading must get a fresh identity");
        assert_eq!(AbortScope::begin().reading(), 0);
        assert_eq!(
            AbortScope::begin_for_request(crate::speak_requests::NO_REQUEST).reading(),
            0
        );
    }

    #[test]
    fn a_reading_scope_attaches_its_reading_to_the_control_request() {
        let id = "main-attach-reading-test";
        let crate::speak_requests::Registration::Proceed(seq) = crate::speak_requests::register(id)
        else {
            panic!("must register");
        };
        let scope = AbortScope::begin_reading_for_request(seq);
        assert_ne!(scope.reading(), 0);
        assert_eq!(
            crate::speak_requests::reading_for_id(id),
            Some(scope.reading())
        );
        drop(crate::speak_requests::Ticket::new(seq));
    }
}
