//! Playback-completion signaling for callers that must block until the
//! webview finishes speaking (Hermes' control-server `wait` requests).
//!
//! Windows playback lives in the webview: the store's queue drain
//! (`finishPlayback`) and user stop (`handleStop`) are the only terminal
//! signals, so the frontend emits `playback-finished` there and the Rust side
//! waits on it here. Each active waiter records only its own reading's finish,
//! including finishes that arrive before synthesis returns.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Listener};

/// Freshness window for a reported caption snapshot. The webview reports every
/// 25 ms while playback runs, but a hidden or occluded webview throttles its
/// timers to about 1 Hz, so a 1 s window expired between reports and made the
/// Hermes plugin end its captions mid-reading. A stop still sends an explicit
/// `active: false` report, so this window only covers a silent webview.
const CAPTION_FRESH: Duration = Duration::from_secs(4);

lazy_static::lazy_static! {
    static ref WAITERS: Mutex<Vec<Weak<WaitState>>> = Mutex::new(Vec::new());
    static ref RECENT_CAPTION: Mutex<Option<CaptionSnapshot>> = Mutex::new(None);
    /// The last failed /speak request and a short reason, reported by GET /status
    /// until a new registration clears it.
    static ref LAST_FAILURE: Mutex<Option<FailureReport>> = Mutex::new(None);
}

struct WaitState {
    request_id: Option<String>,
    finished: AtomicBool,
}

/// A subscription registered before synthesis can emit a finish.
pub struct PlaybackWait(Arc<WaitState>);

impl PlaybackWait {
    pub fn new(request_id: Option<&str>) -> Self {
        let state = Arc::new(WaitState {
            request_id: request_id.map(str::to_owned),
            finished: AtomicBool::new(false),
        });
        WAITERS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(Arc::downgrade(&state));
        Self(state)
    }

    pub async fn wait(self, timeout: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.0.finished.load(Ordering::Acquire) {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
}

impl Drop for PlaybackWait {
    fn drop(&mut self) {
        let own = Arc::downgrade(&self.0);
        WAITERS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|waiter| !waiter.ptr_eq(&own));
    }
}

/// Record each finish for every active subscriber whose reading it ended.
pub fn signal_finished_for(reading: Option<u64>) {
    let mut waiters = WAITERS.lock().unwrap_or_else(|e| e.into_inner());
    waiters.retain(|waiter| {
        let Some(waiter) = waiter.upgrade() else {
            return false;
        };
        let matches = match waiter.request_id.as_deref() {
            None => true,
            Some(id) => reading.is_some() && crate::speak_requests::reading_for_id(id) == reading,
        };
        if matches {
            waiter.finished.store(true, Ordering::Release);
        }
        true
    });
}

/// The caption snapshot the webview last rendered, plus its report time.
struct CaptionSnapshot {
    at: Instant,
    json: String,
}

impl CaptionSnapshot {
    /// The JSON while the snapshot describes live playback; `None` once stale.
    fn fresh(&self) -> Option<&str> {
        if self.at.elapsed() < CAPTION_FRESH {
            Some(&self.json)
        } else {
            None
        }
    }
}

/// Frontend hook: remember the caption JSON the webview just rendered. Called
/// at most about every 100 ms while a reading plays.
pub fn remember_caption(json: String) {
    let mut recent = RECENT_CAPTION.lock().unwrap();
    *recent = Some(CaptionSnapshot {
        at: Instant::now(),
        json,
    });
}

/// The last reported caption while it is fresh; `None` after the webview
/// stopped reporting. The control server's `GET /status` reads this.
pub fn current_caption() -> Option<String> {
    let recent = RECENT_CAPTION.lock().unwrap();
    recent.as_ref()?.fresh().map(str::to_string)
}

/// Live playback progress the webview reported for the fragment now audible.
/// The JIT pagination gate decides from this when to submit the next fragment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlaybackProgress {
    /// Pagination fragment the playhead sits in, when the webview reports it.
    pub fragment_index: Option<usize>,
    /// Audible position inside that fragment, in milliseconds.
    pub position_ms: u64,
    /// Full duration of that fragment, in milliseconds; 0 while unknown.
    pub duration_ms: u64,
    /// Playback is paused: the position is frozen and not advancing.
    pub paused: bool,
    /// The player reports live playback rather than an idle webview.
    pub active: bool,
}

/// Parse a caption snapshot into playback progress. A missing, null or
/// non-finite field becomes absent or zero, so an older webview build that
/// sends no `fragment_index` still parses.
fn parse_progress(json: &str) -> Option<PlaybackProgress> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    if !value.is_object() {
        return None;
    }
    let number = |key: &str| -> Option<f64> {
        value
            .get(key)
            .and_then(serde_json::Value::as_f64)
            .filter(|value| value.is_finite())
    };
    let boolean = |key: &str| -> bool {
        value
            .get(key)
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false)
    };
    Some(PlaybackProgress {
        fragment_index: number("fragment_index").map(|value| value.max(0.0) as usize),
        position_ms: number("position_ms").unwrap_or(0.0).max(0.0) as u64,
        duration_ms: number("duration_ms").unwrap_or(0.0).max(0.0) as u64,
        paused: boolean("paused"),
        active: boolean("active"),
    })
}

/// The last reported playback progress while the caption is fresh; `None`
/// after the webview stopped reporting.
pub fn current_progress() -> Option<PlaybackProgress> {
    parse_progress(current_caption().as_deref()?)
}

/// A read failure reported by the control server: the request that failed and
/// a short, sanitized reason. `GET /status` exposes the last one until a new
/// registration clears it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailureReport {
    pub request_id: String,
    pub reason: String,
}

/// Record that request `request_id`'s read failed with `reason`, overwriting
/// any earlier failure. The status route reports it until it is cleared.
pub fn report_read_failure(request_id: String, reason: String) {
    let mut failure = LAST_FAILURE.lock().unwrap_or_else(|e| e.into_inner());
    *failure = Some(FailureReport { request_id, reason });
}

/// The last reported read failure, if any.
pub fn current_read_failure() -> Option<FailureReport> {
    let failure = LAST_FAILURE.lock().unwrap_or_else(|e| e.into_inner());
    failure.clone()
}

/// Clear the stored failure so a fresh read starts from a clean slate.
pub fn clear_read_failure() {
    let mut failure = LAST_FAILURE.lock().unwrap_or_else(|e| e.into_inner());
    *failure = None;
}

/// Tauri command: the webview reports its HUD caption snapshot for `GET
/// /status`. The snapshot is stored as sent; the status route serves it
/// verbatim.
#[tauri::command]
pub fn report_playback_caption(caption: serde_json::Value) {
    remember_caption(caption.to_string());
}

/// The reading id carried by a playback lifecycle event, or `None` for the
/// batch path. The store sends `{"reading_id": <number|null>}`: `null`, a
/// missing field, a zero or a malformed payload leaves the speaker owner
/// alone, so the batch path keeps its per-fragment claim.
fn playback_event_reading(payload: &str) -> Option<u64> {
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    value
        .get("reading_id")
        .and_then(serde_json::Value::as_u64)
        .filter(|reading| *reading != 0)
}

/// Route the webview's playback events to the control-server waiters and the
/// speaker claim. Register this before `audio_duck::listen`, so each event
/// reaches these handlers first.
pub fn listen(app: &AppHandle) {
    // Unblock control-server /speak --wait callers when any playback
    // run reaches its terminal state (natural end or user stop). A
    // streamed reading also releases the speakers here; the finish
    // carries the reading that ended, so a waiting request matches
    // its own playback and ignores every other reading's finish. A
    // batch path payload without a reading id stays unattributed.
    app.listen("playback-finished", |event| {
        let reading = playback_event_reading(event.payload());
        if let Some(reading) = reading {
            crate::speak_requests::release_audible(reading);
        }
        signal_finished_for(reading);
    });
    // A queued batch reading can end while the same playback run continues.
    app.listen("playback-reading-finished", |event| {
        if let Some(reading) = playback_event_reading(event.payload()) {
            signal_finished_for(Some(reading));
        }
    });
    app.listen("playback-started", |event| {
        // The store reports which reading became audible; that reading
        // now owns the speakers for scoped /stop and /pause, /resume,
        // /seek. The batch path sends no reading id and keeps its
        // per-fragment claim.
        if let Some(reading) = playback_event_reading(event.payload()) {
            crate::speak_requests::claim_audible(reading);
        }
        // Anchor for start-latency measurement: this line's timestamp is
        // when the webview first became audible, so the gap from the
        // audio emit line is the webview's decode and effect cost.
        log::info!("[Playback] webview playback started");
    });
}

/// Playback tests share process-global subscribers and finish signals.
#[cfg(test)]
static TEST_LOCK: Mutex<()> = Mutex::new(());

#[cfg(test)]
pub(crate) fn playback_wait_test_lock() -> std::sync::MutexGuard<'static, ()> {
    TEST_LOCK.lock().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playback_events_carry_a_reading_only_when_one_is_present() {
        assert_eq!(playback_event_reading(r#"{"reading_id":7}"#), Some(7));
        assert_eq!(playback_event_reading(r#"{"reading_id":null}"#), None);
        assert_eq!(playback_event_reading(r#"{"reading_id":0}"#), None);
        assert_eq!(playback_event_reading("{}"), None);
        assert_eq!(playback_event_reading("not json"), None);
    }

    #[tokio::test]
    async fn unscoped_wait_observes_only_finishes_after_subscription() {
        let _guard = TEST_LOCK.lock().unwrap();
        signal_finished_for(None);
        assert!(!PlaybackWait::new(None).wait(Duration::ZERO).await);
        let waiter = PlaybackWait::new(None);
        signal_finished_for(Some(7));
        assert!(waiter.wait(Duration::ZERO).await);
    }

    #[tokio::test]
    async fn scoped_wait_matches_only_its_own_reading_finish() {
        let _guard = TEST_LOCK.lock().unwrap();

        let id1 = "playback-finish-not-overwritten";
        let crate::speak_requests::Registration::Proceed(seq1) =
            crate::speak_requests::register(id1)
        else {
            panic!("request must register");
        };
        let _t1 = crate::speak_requests::Ticket::new(seq1);
        crate::speak_requests::attach_reading(seq1, 876543);
        let w1 = PlaybackWait::new(Some(id1));
        signal_finished_for(Some(876543));
        signal_finished_for(Some(876544));
        assert!(w1.wait(Duration::ZERO).await);

        let id2 = "playback-finish-before-reading";
        let crate::speak_requests::Registration::Proceed(seq2) =
            crate::speak_requests::register(id2)
        else {
            panic!("request must register");
        };
        let _t2 = crate::speak_requests::Ticket::new(seq2);
        let w2 = PlaybackWait::new(Some(id2));
        signal_finished_for(None);
        crate::speak_requests::attach_reading(seq2, 876545);
        assert!(!w2.wait(Duration::ZERO).await);

        let id3 = "playback-finish-foreign";
        let crate::speak_requests::Registration::Proceed(seq3) =
            crate::speak_requests::register(id3)
        else {
            panic!("request must register");
        };
        let _t3 = crate::speak_requests::Ticket::new(seq3);
        crate::speak_requests::attach_reading(seq3, 876546);
        let w3 = PlaybackWait::new(Some(id3));
        signal_finished_for(Some(876547));
        signal_finished_for(None);
        assert!(!w3.wait(Duration::ZERO).await);
    }

    #[test]
    fn dropping_subscribers_releases_their_registry_entries() {
        let _guard = TEST_LOCK.lock().unwrap();
        let waiter = PlaybackWait::new(None);
        let weak = Arc::downgrade(&waiter.0);
        assert!(WAITERS
            .lock()
            .unwrap()
            .iter()
            .any(|entry| entry.ptr_eq(&weak)));
        drop(waiter);
        assert!(!WAITERS
            .lock()
            .unwrap()
            .iter()
            .any(|entry| entry.ptr_eq(&weak)));
        assert!(weak.upgrade().is_none());
    }

    /// A caption snapshot describes live playback only inside the freshness
    /// window; the status route falls back to inactive after it goes stale.
    #[test]
    fn caption_snapshot_goes_stale_after_the_freshness_window() {
        let fresh = CaptionSnapshot {
            at: Instant::now(),
            json: r#"{"active":true}"#.to_string(),
        };
        assert_eq!(fresh.fresh(), Some(r#"{"active":true}"#));
        let stale = CaptionSnapshot {
            at: Instant::now() - CAPTION_FRESH - Duration::from_millis(1),
            json: r#"{"active":true}"#.to_string(),
        };
        assert_eq!(stale.fresh(), None);
    }

    #[test]
    fn progress_parses_valid_and_rejects_malformed_snapshots() {
        let progress = parse_progress(
            r#"{"active":true,"fragment_index":2,"position_ms":1234.7,"duration_ms":41000.2,"paused":false}"#,
        )
        .expect("captions with a position parse");
        assert_eq!(
            progress,
            PlaybackProgress {
                fragment_index: Some(2),
                position_ms: 1234,
                duration_ms: 41000,
                paused: false,
                active: true,
            }
        );

        let legacy = parse_progress(r#"{"active":true,"position_ms":20,"duration_ms":6000}"#)
            .expect("a webview build without a fragment index still parses");
        assert_eq!(legacy.fragment_index, None);
        assert_eq!(legacy.position_ms, 20);

        let undecoded = parse_progress(
            r#"{"active":true,"fragment_index":0,"position_ms":null,"duration_ms":null,"paused":true}"#,
        )
        .expect("null fields parse as zero");
        assert_eq!(undecoded.position_ms, 0);
        assert_eq!(undecoded.duration_ms, 0);
        assert!(undecoded.paused);

        assert_eq!(parse_progress("not json"), None);
        assert_eq!(parse_progress("[]"), None);
        assert_eq!(parse_progress("null"), None);
    }
}
