// Browser companion bridge: named pipe server accepting native host connections.
// Forwards protocol messages between browser extension and desktop playback.
//
// Word-highlight pipeline (all exact, no fuzzy matching):
//   raw selection (extension UTF-16 space)
//     → sanitize_text → spoken text          [TextAlignment: raw ↔ spoken words]
//     → paginate_text → fragment table        [per-fragment UTF-16 spans]
//     → synthesis events carry per-fragment CaptionAlignment (fragment-local)
//     → frontend reports (fragment_index, position_ms) from the audible clock
//   word = captions word at position → fragment-local UTF-16
//        → + fragment.text_start = spoken-page UTF-16
//        → TextAlignment.source_span_utf16 = raw UTF-16 sent to the extension.
//
// Degradation is per word and per fragment, never per reading: a word the
// sanitizer invented simply has no source span, and a fragment whose engine
// sent no usable captions falls back to passage-only while the rest of the
// reading keeps highlighting.
//
// Trigger speaks (double-copy, hotkey) run the same projection as a read-only
// mirror: the desktop speak path is untouched, the bridge only announces the
// speak (`trigger-started`) and streams `state` frames keyed by `trigger_id`,
// and the page decides whether its live selection is the spoken text.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
#[cfg(not(target_os = "windows"))]
use std::os::unix::net::UnixListener;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Listener, Manager, State};
#[cfg(target_os = "windows")]
use windows::core::Owned;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, HANDLE};
#[cfg(target_os = "windows")]
use windows::Win32::Storage::FileSystem::{
    ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_UNLIMITED_INSTANCES};
#[cfg(target_os = "windows")]
use windows::Win32::System::Threading::CreateEventW;
#[cfg(target_os = "windows")]
use windows::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

use crate::sanitize::tts_normalize::punct_equivalent;
use crate::text_map::{align, TextAlignment};
use crate::tts::captions::{CaptionAlignment, WordTiming};

pub const COMPANION_STATUS_EVENT: &str = "browser-companion-status";

#[derive(Debug, Clone, serde::Serialize)]
pub struct BrowserCompanionStatus {
    pub connected: bool,
    pub seen: bool,
    pub automatic: bool,
}

#[cfg(target_os = "windows")]
const PIPE_NAME: &str = r"\\.\pipe\copyspeech-browser";
const MAX_FRAME: usize = 256 * 1024;
/// Largest text (UTF-16 units) a page selection can carry, the same bound the
/// extension and native host put on captured readings.
pub(crate) const MAX_TEXT_UNITS: usize = 65536;
/// Sentinel for "no active fragment".
const NO_FRAGMENT: usize = usize::MAX;
/// How often the state ticker re-evaluates the projected word.
const TICK_MS: u64 = 50;

/// How long a trigger waits for the companion's connection before giving up.
/// The copy preceding the trigger wakes the extension worker (the page's
/// `copy` event pings it), so the fresh native-host port + `hello` land a few
/// hundred milliseconds after the copy — never synchronously with it. The
/// bound is generous enough for cold worker starts and stays finite so a
/// genuinely absent companion cancels the session instead of pinning it.
const TRIGGER_ANNOUNCE_WAIT: Duration = Duration::from_millis(2000);
/// Poll interval while waiting for the companion connection.
const TRIGGER_ANNOUNCE_POLL: Duration = Duration::from_millis(25);

/// What started a speak the browser companion can follow in the page.
/// The tray is deliberately absent: it speaks the clipboard, not a selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TriggerSource {
    DoubleCopy,
    Hotkey,
}

/// A trigger speak's page identity: its source and the text exactly as the
/// user copied it, before sanitize, truncation and condense. Word offsets on
/// the pipe index into `raw_text`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeakTrigger {
    pub source: TriggerSource,
    pub raw_text: String,
}

static TRIGGER_SEQ: AtomicU64 = AtomicU64::new(0);

/// Fresh id for a trigger speak: unique per app run, ASCII, and well under
/// the native host's 128-character id bound.
pub fn new_trigger_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!(
        "trigger-{millis}-{}",
        TRIGGER_SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

/// Which id family a session's `state` frames carry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionKind {
    /// Extension-initiated reading, keyed by `reading_id`.
    Reading,
    /// Desktop trigger speak mirrored to the page, keyed by `trigger_id`.
    Trigger,
}

impl SessionKind {
    fn id_field(self) -> &'static str {
        match self {
            SessionKind::Reading => "reading_id",
            SessionKind::Trigger => "trigger_id",
        }
    }
}

/// Lifecycle status, stored as u8 so it can live in an AtomicU8.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum SessionStatus {
    Buffering = 0,
    Playing = 1,
    Paused = 2,
    Completed = 3,
    Cancelled = 4,
    Error = 5,
}

impl SessionStatus {
    fn from_u8(v: u8) -> Option<Self> {
        Some(match v {
            0 => SessionStatus::Buffering,
            1 => SessionStatus::Playing,
            2 => SessionStatus::Paused,
            3 => SessionStatus::Completed,
            4 => SessionStatus::Cancelled,
            5 => SessionStatus::Error,
            _ => return None,
        })
    }

    fn as_str(&self) -> &'static str {
        match self {
            SessionStatus::Buffering => "buffering",
            SessionStatus::Playing => "playing",
            SessionStatus::Paused => "paused",
            SessionStatus::Completed => "completed",
            SessionStatus::Cancelled => "cancelled",
            SessionStatus::Error => "error",
        }
    }

    fn is_terminal(&self) -> bool {
        matches!(
            self,
            SessionStatus::Completed | SessionStatus::Cancelled | SessionStatus::Error
        )
    }
}

/// One pagination tile of the spoken text, with its UTF-16 span.
#[derive(Debug, Clone)]
struct FragmentEntry {
    /// UTF-16 [start, end) of the fragment text inside the spoken text.
    text_start: usize,
    text_end: usize,
    /// The exact text the pagination pass produced for this fragment.
    expected_text: String,
    /// Caption alignment received from synthesis events (fragment-local).
    captions: Option<CaptionAlignment>,
    /// True once captions arrived and their text matched `expected_text`.
    captions_ok: bool,
    /// False for a discovered tile whose text the spoken text does not
    /// contain: it keeps the fragment numbering but never takes captions.
    placed: bool,
}

struct BrowserSession {
    /// `reading_id` or `trigger_id`, per `kind`; the sessions map key.
    id: String,
    kind: SessionKind,
    sequence: AtomicU64,
    /// Sanitized text CopySpeech actually speaks.
    spoken_text: String,
    /// The raw selection or copy in UTF-16 units — the coordinate space the
    /// extension's word spans live in, scanned per tick for attached
    /// punctuation. Encoded once, never rebuilt.
    raw_text: Vec<u16>,
    /// Raw ↔ spoken word alignment; always present.
    source_map: TextAlignment,
    fragments: Mutex<Vec<FragmentEntry>>,
    active_fragment: AtomicUsize,
    /// Audible-clock position inside the active fragment (ms).
    position_ms: AtomicU64,
    status: AtomicU8,
    cancelled: AtomicBool,
    /// Set when any synthesis audio event reached the bridge. A reading that
    /// fails after delivery must not tear the session down mid-audio: the
    /// frontend reports the terminal state when the buffered audio drains.
    delivered: AtomicBool,
    // Weak links prevent a finished connection from surviving until playback ends.
    recipients: Mutex<Vec<Weak<Client>>>,
}

impl BrowserSession {
    /// Mark `index` as the audible fragment. A trigger's clip is audible only
    /// when its own tile holds the same text; any other clip leaves the session
    /// silent until its own audio starts.
    fn announce_audible(&self, index: usize, text: Option<&str>) {
        let own = text.is_some_and(|text| {
            self.fragments
                .lock()
                .unwrap()
                .get(index)
                .is_some_and(|entry| entry.expected_text == text)
        });
        let audible = if own { index } else { NO_FRAGMENT };
        self.active_fragment.store(audible, Ordering::Relaxed);
    }
}

// HANDLE wrapper for Send+Sync
#[cfg(target_os = "windows")]
struct SafeHandle(Owned<HANDLE>);
#[cfg(target_os = "windows")]
unsafe impl Send for SafeHandle {}
#[cfg(target_os = "windows")]
unsafe impl Sync for SafeHandle {}

/// Each operation owns its event until completion, including immediate success.
#[cfg(target_os = "windows")]
unsafe fn complete_io(
    handle: HANDLE,
    op: &OVERLAPPED,
    result: windows::core::Result<()>,
) -> std::io::Result<u32> {
    if let Err(e) = result {
        if e.code() != ERROR_IO_PENDING.to_hresult() {
            return Err(e.into());
        }
    }
    let mut moved = 0;
    GetOverlappedResult(handle, op, &mut moved, true)?;
    Ok(moved)
}

/// Run one blocking overlapped READ to completion; returns the bytes read.
/// An empty result means the peer disconnected (broken pipe / EOF).
/// Overlapped I/O is what lets the state ticker write while this read is
/// parked: sync-mode handles allow only ONE outstanding I/O per file object,
/// which deadlocked the duplex relay (2026-09-09).
#[cfg(target_os = "windows")]
unsafe fn overlapped_read(handle: HANDLE) -> std::io::Result<Vec<u8>> {
    let event = Owned::new(CreateEventW(None, true, false, None)?);
    let mut overlapped = OVERLAPPED {
        hEvent: *event,
        ..Default::default()
    };

    let mut chunk = vec![0u8; MAX_FRAME];
    let mut got: u32 = 0;
    let result = ReadFile(
        handle,
        Some(chunk.as_mut_slice()),
        Some(&mut got),
        Some(&mut overlapped),
    );
    let moved = complete_io(handle, &overlapped, result)?;
    chunk.truncate(moved as usize);
    Ok(chunk)
}

/// Run one blocking overlapped WRITE to completion.
#[cfg(target_os = "windows")]
unsafe fn overlapped_write(handle: HANDLE, buf: &[u8]) -> std::io::Result<()> {
    let event = Owned::new(CreateEventW(None, true, false, None)?);
    let mut overlapped = OVERLAPPED {
        hEvent: *event,
        ..Default::default()
    };

    let mut written: u32 = 0;
    let result = WriteFile(handle, Some(buf), Some(&mut written), Some(&mut overlapped));
    let moved = complete_io(handle, &overlapped, result)?;
    if moved as usize != buf.len() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::WriteZero,
            "Short overlapped write",
        ));
    }
    Ok(())
}

// ── Unix transport (Linux): Unix stream socket ──────────────────────────────
//
// The native messaging host speaks a length-prefixed JSON frame protocol over
// a byte stream; the Windows side needed overlapped named-pipe I/O to keep the
// duplex relay from deadlocking (see 2026-09-09 notes). Unix stream sockets
// are natively full-duplex with independent read/write state, so plain
// blocking std I/O is correct here: the parked read never blocks a write.

/// Same `SafeHandle` name for the shared code below; wraps a connected stream.
#[cfg(not(target_os = "windows"))]
struct SafeHandle(std::os::unix::net::UnixStream);

/// Unix twin of `overlapped_read`: one blocking read into a fresh buffer.
/// An empty result means the peer disconnected (EOF).
#[cfg(not(target_os = "windows"))]
fn stream_read(stream: &SafeHandle) -> std::io::Result<Vec<u8>> {
    use std::io::Read;

    let mut chunk = vec![0u8; MAX_FRAME];
    // `&UnixStream` implements `Read`, so a shared borrow can read.
    let mut reader = &stream.0;
    let got = reader.read(&mut chunk)?;
    chunk.truncate(got);
    Ok(chunk)
}

/// Unix twin of `overlapped_write`: one blocking write of the whole frame.
#[cfg(not(target_os = "windows"))]
fn stream_write(stream: &SafeHandle, buf: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    let mut writer = &stream.0;
    writer.write_all(buf)
}

struct Client {
    pipe: SafeHandle,
    automatic: AtomicBool,
    // A ticker and the request thread can both write to this byte stream.
    writer: Mutex<()>,
}

pub struct BrowserBridge {
    sessions: Mutex<HashMap<String, Arc<BrowserSession>>>,
    clients: Mutex<Vec<Arc<Client>>>,
    // Serialize browser commands and trigger replacement, never idle reads.
    commands: Mutex<()>,
    handshake_seen: AtomicBool,
}

impl BrowserBridge {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            clients: Mutex::new(Vec::new()),
            commands: Mutex::new(()),
            handshake_seen: AtomicBool::new(false),
        }
    }

    fn connect(&self, pipe: SafeHandle) -> Arc<Client> {
        let client = Arc::new(Client {
            pipe,
            automatic: AtomicBool::new(false),
            writer: Mutex::new(()),
        });
        self.clients.lock().unwrap().push(client.clone());
        client
    }

    fn disconnect(&self, client: &Arc<Client>) {
        client.automatic.store(false, Ordering::Relaxed);
        self.clients
            .lock()
            .unwrap()
            .retain(|c| !Arc::ptr_eq(c, client));
    }

    pub fn status(&self) -> BrowserCompanionStatus {
        let clients = self.clients.lock().unwrap();
        BrowserCompanionStatus {
            connected: !clients.is_empty(),
            seen: self.handshake_seen.load(Ordering::Relaxed),
            automatic: clients.iter().any(|c| c.automatic.load(Ordering::Relaxed)),
        }
    }

    fn follows_triggers(&self) -> bool {
        self.status().automatic
    }

    fn followers(&self) -> Vec<Weak<Client>> {
        self.clients
            .lock()
            .unwrap()
            .iter()
            .filter(|c| c.automatic.load(Ordering::Relaxed))
            .map(Arc::downgrade)
            .collect()
    }
}

/// Runtime dir for the Linux bridge socket. `$XDG_RUNTIME_DIR` is set by the
/// session (systemd/logind); a user-owned, user-only directory by definition.
#[cfg(not(target_os = "windows"))]
fn bridge_socket_path() -> std::path::PathBuf {
    let dir = std::env::var_os("XDG_RUNTIME_DIR").unwrap_or_else(|| {
        format!(
            "/tmp/{}.runtime-1800",
            std::env::var("USER").unwrap_or_default()
        )
        .into()
    });
    std::path::PathBuf::from(dir).join("copyspeech-browser.sock")
}

/// Start the browser bridge on the platform transport. Sets up the caption
/// event listeners (shared) and spawns the connection acceptor loop.
pub fn start_browser_bridge(app: AppHandle) -> Result<(), String> {
    // Synthesis events carry per-fragment captions; record them onto the
    // active browser session so word projection has exact timings.
    let app_for_events = app.clone();
    app.listen("audio-fragment-ready", move |event| {
        handle_fragment_event(&app_for_events, event.payload());
    });
    let app_for_stream = app.clone();
    app.listen("audio-stream-chunk", move |event| {
        handle_stream_chunk_event(&app_for_stream, event.payload());
    });
    let app_for_audible = app.clone();
    app.listen("playback-fragment-audible", move |event| {
        handle_audible_fragment(&app_for_audible, event.payload());
    });

    #[cfg(target_os = "windows")]
    start_windows_pipe(app)?;
    #[cfg(not(target_os = "windows"))]
    start_unix_socket(app)?;
    Ok(())
}

/// Windows transport: overlapped named-pipe server.
#[cfg(target_os = "windows")]
fn start_windows_pipe(app: AppHandle) -> Result<(), String> {
    let name: Vec<u16> = PIPE_NAME.encode_utf16().chain([0]).collect();
    let mut listener = create_pipe(&name, true)?;
    std::thread::spawn(move || loop {
        let connected = connect_pipe(&listener);
        // Keep the name reserved while the next instance starts listening.
        let next = match create_pipe(&name, false) {
            Ok(next) => next,
            Err(e) => {
                log::error!("[Browser] {e}");
                break;
            }
        };
        match connected {
            Ok(()) => serve_client(app.clone(), listener),
            // A browser can exit between opening the pipe and our accept.
            Err(e) => log::warn!("[Browser] Pipe connect failed: {e}"),
        }
        listener = next;
    });
    Ok(())
}

#[cfg(target_os = "windows")]
fn create_pipe(pipe_name_wide: &[u16], first: bool) -> Result<SafeHandle, String> {
    let mut flags = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
    if first {
        flags |= FILE_FLAG_FIRST_PIPE_INSTANCE;
    }
    // Create named pipe with per-user ACL (default security descriptor).
    let handle = unsafe {
        let h = CreateNamedPipeW(
            windows::core::PCWSTR(pipe_name_wide.as_ptr()),
            flags,
            windows::Win32::System::Pipes::NAMED_PIPE_MODE(0),
            PIPE_UNLIMITED_INSTANCES,
            MAX_FRAME as u32,
            MAX_FRAME as u32,
            0,
            None,
        );
        if h.is_invalid() {
            return Err(format!(
                "Failed to create browser pipe: {}",
                std::io::Error::last_os_error()
            ));
        }
        SafeHandle(Owned::new(h))
    };
    Ok(handle)
}

#[cfg(target_os = "windows")]
fn connect_pipe(pipe: &SafeHandle) -> std::io::Result<()> {
    unsafe {
        let event = Owned::new(CreateEventW(None, true, false, None)?);
        let mut op = OVERLAPPED {
            hEvent: *event,
            ..Default::default()
        };
        match ConnectNamedPipe(*pipe.0, Some(&mut op)) {
            // A client can open the instance before ConnectNamedPipe runs.
            Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => Ok(()),
            result => complete_io(*pipe.0, &op, result).map(|_| ()),
        }
    }
}

/// Unix transport: a separate stream for each browser.
#[cfg(not(target_os = "windows"))]
fn start_unix_socket(app: AppHandle) -> Result<(), String> {
    let path = bridge_socket_path();
    // Remove a stale socket from a previous crashed run; bind fails with
    // EADDRINUSE when a live server owns it, which surfaces as an error below
    // rather than silently stealing the endpoint.
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).map_err(|e| {
        format!(
            "Failed to bind browser bridge socket {}: {e}",
            path.display()
        )
    })?;

    log::info!(
        "[Browser] Unix socket server listening on {}",
        path.display()
    );

    std::thread::spawn(move || {
        for stream in listener.incoming() {
            match stream {
                Ok(stream) => serve_client(app.clone(), SafeHandle(stream)),
                Err(e) => {
                    log::warn!("[Browser] Accept failed: {e}");
                }
            }
        }
    });
    Ok(())
}

/// True when a browser session is live. The audio listeners run on every
/// synthesis event, so they check this before they parse the payload.
fn has_browser_session(sessions: &Mutex<HashMap<String, Arc<BrowserSession>>>) -> bool {
    !sessions.lock().unwrap().is_empty()
}

/// Record captions from an `audio-fragment-ready` payload onto the active
/// session, verifying the fragment text tiles the expected spoken text.
fn handle_fragment_event(app: &AppHandle, payload: &str) {
    if !has_browser_session(&app.state::<BrowserBridge>().sessions) {
        return;
    }
    let Ok(event) = serde_json::from_str::<Value>(payload) else {
        return;
    };
    let index = event
        .get("fragment_index")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let text = event.get("text").and_then(|v| v.as_str());
    let captions = event.get("captions").and_then(|v| {
        if v.is_null() {
            None
        } else {
            serde_json::from_value::<CaptionAlignment>(v.clone()).ok()
        }
    });
    if let Some(index) = index {
        record_fragment_captions(app, index, text, captions);
    }
}

/// Same for the streaming path: chunks repeat per-fragment captions.
fn handle_stream_chunk_event(app: &AppHandle, payload: &str) {
    if !has_browser_session(&app.state::<BrowserBridge>().sessions) {
        return;
    }
    let Ok(event) = serde_json::from_str::<Value>(payload) else {
        return;
    };
    let index = event
        .get("fragment_index")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let text = event.get("text").and_then(|v| v.as_str());
    let captions = event.get("captions").and_then(|v| {
        if v.is_null() {
            None
        } else {
            serde_json::from_value::<CaptionAlignment>(v.clone()).ok()
        }
    });
    if let Some(index) = index {
        record_fragment_captions(app, index, text, captions);
    }
}

/// The webview announces each clip as it becomes audible. A speak queued
/// behind another clip is not audible until its own clip plays, so until then
/// the other clip's clock must not drive it (see `announce_audible`).
fn handle_audible_fragment(app: &AppHandle, payload: &str) {
    let Ok(event) = serde_json::from_str::<Value>(payload) else {
        return;
    };
    let Some(index) = event
        .get("index")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
    else {
        return;
    };
    let text = event.get("text").and_then(|v| v.as_str());
    let bridge = app.state::<BrowserBridge>();
    let sessions = bridge.sessions.lock().unwrap();
    for session in sessions.values().filter(|s| s.kind == SessionKind::Trigger) {
        session.announce_audible(index, text);
    }
}

fn record_fragment_captions(
    app: &AppHandle,
    index: usize,
    text: Option<&str>,
    captions: Option<CaptionAlignment>,
) {
    let bridge = app.state::<BrowserBridge>();
    let sessions = bridge.sessions.lock().unwrap();
    // A single active browser session is the norm; project onto whichever
    // session is live. The tile check below rejects foreign readings' text.
    let Some(session) = sessions.values().next().cloned() else {
        return;
    };
    drop(sessions);
    // Tauri invokes Rust listeners synchronously on the emitting thread, so
    // this lands strictly before a later synthesis failure is classified.
    session.delivered.store(true, Ordering::Relaxed);
    record_on(&session, index, text, captions);
}

/// One synthesis event onto one session's fragment table.
fn record_on(
    session: &BrowserSession,
    index: usize,
    text: Option<&str>,
    captions: Option<CaptionAlignment>,
) {
    let mut fragments = session.fragments.lock().unwrap();
    if session.kind == SessionKind::Trigger {
        discover_tile(&mut fragments, &session.spoken_text, index, text);
    }
    apply_fragment_event(&mut fragments, index, text, captions);
}

/// Trigger speaks have no pre-built tile table: the speak path (saved-audio
/// replay, streamed pages, one batch clip) decides which fragments reach the
/// player. Learn each tile from the first event that names its index, by
/// finding its text in the spoken text after the previous tile. Text the
/// spoken text does not contain gets an unplaced tile, so that fragment
/// degrades to passage-only instead of guessing offsets.
fn discover_tile(
    fragments: &mut Vec<FragmentEntry>,
    spoken: &str,
    index: usize,
    text: Option<&str>,
) {
    let Some(text) = text else {
        return;
    };
    if index != fragments.len() {
        return;
    }
    let from = fragments.last().map_or(0, |entry| entry.text_end);
    let from_byte = byte_offset(spoken, from);
    let found = (!text.is_empty())
        .then(|| spoken[from_byte..].find(text))
        .flatten();
    let entry = match found {
        Some(offset) => {
            let text_start = from + spoken[from_byte..from_byte + offset].encode_utf16().count();
            FragmentEntry {
                text_start,
                text_end: text_start + text.encode_utf16().count(),
                expected_text: text.to_string(),
                captions: None,
                captions_ok: false,
                placed: true,
            }
        }
        None => FragmentEntry {
            text_start: from,
            text_end: from,
            expected_text: text.to_string(),
            captions: None,
            captions_ok: false,
            placed: false,
        },
    };
    fragments.push(entry);
}

/// Byte offset of a UTF-16 offset that falls on a char boundary of `text`
/// (tile ends always do); the text's length when it is at or past the end.
fn byte_offset(text: &str, utf16: usize) -> usize {
    let mut units = 0;
    for (byte, ch) in text.char_indices() {
        if units >= utf16 {
            return byte;
        }
        units += ch.len_utf16();
    }
    text.len()
}

/// Core caption/tile bookkeeping for one synthesis event, as it maps onto the
/// fragment table. Pure so tests can replay the exact wire sequence.
///
/// Event shapes on the `audio-stream-chunk` wire (2026-09-09):
/// - text chunk: `text=Some(fragment text)`, `captions=None`
/// - caption item: `text=None`, `captions=Some` (ElevenLabs emits captions as
///   a standalone stream item, never paired with chunk text)
fn apply_fragment_event(
    fragments: &mut [FragmentEntry],
    index: usize,
    text: Option<&str>,
    captions: Option<CaptionAlignment>,
) {
    let Some(entry) = fragments.get_mut(index).filter(|entry| entry.placed) else {
        return;
    };
    // Caption-only chunk events arrive with `text: None`, so only verify the
    // tile when an event actually carries text. An event whose text is not
    // this tile describes someone else's reading (or a post-processing
    // rewrite): ignore it, rather than degrading a session it never named.
    if text.is_some_and(|text| text != entry.expected_text) {
        return;
    }
    let Some(caps) = captions else {
        return;
    };
    match rebased_captions(caps, &entry.expected_text) {
        Some(rebased) if rebased.validate().is_ok() => {
            entry.captions = Some(rebased);
            entry.captions_ok = true;
        }
        _ => entry.captions_ok = false,
    }
}

/// Rebase caption word offsets from `caps.text` into `expected`'s coordinate
/// space when the two texts differ only in EDGE whitespace, or in same-length
/// typographic-punctuation substitutions. Two proven ElevenLabs rewrites
/// (2026-09-09, history sidecars):
/// 1. alignment text is edge-padded by one space, each pad char carrying its
///    own timing entry, so `caps.text == expected` never holds verbatim;
/// 2. curly quotes in the tile come back straight in the alignment
///    (“platform.” → "platform.").
/// Word timings are untouched — audio time is audio time; only UTF-16 text
/// offsets shift, and punctuation substitutions are 1 UTF-16 unit ↔ 1 unit,
/// so aligned positions keep indexing the same word.
///
/// Returns `None` for any other divergence: the identity-mapping policy
/// still degrades that fragment to passage-only.
fn rebased_captions(caps: CaptionAlignment, expected: &str) -> Option<CaptionAlignment> {
    // Fast path: engines whose alignment text is already the exact fragment.
    if caps.text == expected {
        return Some(caps);
    }
    let caps_u16: Vec<u16> = caps.text.encode_utf16().collect();
    // Leading pad width in UTF-16 units. Multibyte whitespace desyncs byte offsets.
    let prefix_u16 = caps
        .text
        .chars()
        .take_while(|ch| ch.is_whitespace())
        .map(|ch| ch.len_utf16())
        .sum();
    let trimmed = caps.text.trim();
    if trimmed != expected {
        // Interior rewrite: allowed only when same-length and confined to
        // punctuation-equivalent units, so offsets stay position-aligned.
        let expected_u16: Vec<u16> = expected.encode_utf16().collect();
        let content = caps_u16
            .get(prefix_u16..prefix_u16 + expected_u16.len())
            .or_else(|| caps_u16.get(prefix_u16..))?;
        if content.len() != expected_u16.len()
            || !content
                .iter()
                .zip(&expected_u16)
                .all(|(c, e)| c == e || punct_equivalent(*c, *e))
        {
            return None;
        }
    }
    let prefix = prefix_u16 as i64;
    let content_end = prefix + expected.encode_utf16().count() as i64;
    let mut words = Vec::with_capacity(caps.words.len());
    for w in caps.words {
        let (s, e) = (w.text_start as i64, w.text_end as i64);
        if e <= prefix || s >= content_end {
            continue; // pad-only "word" (the pad chars get their own timings)
        }
        if s < prefix || e > content_end {
            return None; // word crosses the pad boundary: unexpected shape
        }
        words.push(WordTiming {
            text_start: (s - prefix) as usize,
            text_end: (e - prefix) as usize,
            start_ms: w.start_ms,
            end_ms: w.end_ms,
        });
    }
    Some(CaptionAlignment {
        text: expected.to_string(),
        words,
    })
}

fn serve_client(app: AppHandle, pipe: SafeHandle) {
    std::thread::spawn(move || {
        let bridge = app.state::<BrowserBridge>();
        let client = bridge.connect(pipe);
        if let Err(e) = handle_session(app.clone(), &client) {
            log::warn!("[Browser] Session error: {e}");
        }
        bridge.disconnect(&client);
        let _ = app.emit(COMPANION_STATUS_EVENT, bridge.status());
    });
}

fn handle_session(app: AppHandle, client: &Arc<Client>) -> Result<(), String> {
    let pipe = &client.pipe;
    // Byte-stream framing: reads may coalesce multiple frames or split one.
    // Accumulate into `buffer`, then parse every complete frame available,
    // keeping the remainder for the next read.
    let mut buffer: Vec<u8> = Vec::with_capacity(MAX_FRAME);
    loop {
        // Windows: overlapped read so the state ticker can write while this
        // read is parked (sync handles allow one outstanding I/O per file
        // object and deadlocked the duplex relay). Unix: plain blocking read,
        // which already has independent read/write state.
        #[cfg(target_os = "windows")]
        let chunk = unsafe { overlapped_read(*pipe.0).map_err(|e| e.to_string())? };
        #[cfg(not(target_os = "windows"))]
        let chunk = stream_read(pipe).map_err(|e| e.to_string())?;
        if chunk.is_empty() {
            log::info!("[Browser] Native host disconnected");
            return Ok(());
        }
        buffer.extend_from_slice(&chunk);

        loop {
            if buffer.len() < 4 {
                break;
            }
            let length = u32::from_le_bytes(buffer[..4].try_into().unwrap()) as usize;
            if length > MAX_FRAME - 4 {
                return Err("Frame size out of bounds".into());
            }
            if buffer.len() < 4 + length {
                break;
            }
            let message: Value = serde_json::from_slice(&buffer[4..4 + length])
                .map_err(|e| format!("Invalid JSON: {}", e))?;
            buffer.drain(..4 + length);
            handle_message(app.clone(), client, message)?;
        }
    }
}

fn handle_message(app: AppHandle, pipe: &Arc<Client>, message: Value) -> Result<(), String> {
    let bridge = app.state::<BrowserBridge>();

    let _command = bridge.commands.lock().unwrap();
    // Validate protocol.
    let v = message.get("v").and_then(|v| v.as_u64());
    if v != Some(1) {
        send_error(pipe, "Unsupported protocol version")?;
        return Ok(());
    }

    let msg_type = message
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or("Missing message type")?;

    match msg_type {
        "hello" => {
            let automatic = message
                .get("automatic")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            pipe.automatic.store(automatic, Ordering::Relaxed);
            bridge.handshake_seen.store(true, Ordering::Relaxed);
            let _ = app.emit(COMPANION_STATUS_EVENT, bridge.status());
            log::info!("[Browser] Hello: automatic={}", automatic);
        }
        "start" => {
            let request_id = message
                .get("request_id")
                .and_then(|v| v.as_str())
                .ok_or("Missing request_id")?
                .to_string();
            let raw_text = message
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or("Missing text")?
                .to_string();
            log::info!(
                "[Browser] Start: request_id={} chars={}",
                request_id,
                raw_text.chars().count()
            );

            if raw_text.trim().is_empty() || raw_text.encode_utf16().count() > 65536 {
                send_rejected(pipe, &request_id, "Invalid text")?;
                return Ok(());
            }

            start_browser_reading(app.clone(), pipe, request_id, raw_text)?;
        }
        "control" => {
            // Readings and trigger speaks share one control path: every action
            // lands in the webview playback store, never the Rodio commands.
            let session_id = message
                .get("reading_id")
                .or_else(|| message.get("trigger_id"))
                .and_then(|v| v.as_str())
                .ok_or("Missing reading_id")?;
            let action = message
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or("Missing action")?;

            let Some(session) = bridge.sessions.lock().unwrap().get(session_id).cloned() else {
                return Ok(());
            };
            if !session.can_control(pipe) {
                return Ok(());
            }
            match action {
                // Explicit events: `playback-toggle-pause` would flip the state, so a
                // resume sent while playing would pause the reading.
                "pause" => {
                    let _ = app.emit("playback-pause", ());
                }
                "resume" => {
                    let _ = app.emit("playback-resume", ());
                }
                "skip-back" => {
                    let _ = app.emit("playback-skip-backward", ());
                }
                "skip-forward" => {
                    let _ = app.emit("playback-skip-forward", ());
                }
                "seek" => {
                    // Click-to-seek: a reader full read's page click, as a
                    // UTF-16 offset into the raw text. The store performs the
                    // jump; the state ticker keeps painting words from the
                    // position it reports back. Trigger speaks never seek:
                    // the extension only sends seek for page-started readings.
                    let Some(offset) = message.get("offset").and_then(|v| v.as_u64()) else {
                        log::warn!("[Browser] Seek control without offset");
                        return Ok(());
                    };
                    if session.kind != SessionKind::Reading {
                        return Ok(());
                    }
                    let Some((fragment_index, position_ms)) =
                        resolve_seek(&session, offset as usize)
                    else {
                        log::warn!("[Browser] Seek offset out of range: {}", offset);
                        return Ok(());
                    };
                    // The reading's JIT gate holds the next fragment until the
                    // playhead nears the end of the one before it. A seek past
                    // the playhead needs its fragments now, or it waits for all
                    // the audio in between to play out.
                    crate::commands::SEEK_FILL.request(&session.id, fragment_index);
                    log::info!(
                        "[Browser] Seek: fragment={} position_ms={} offset={}",
                        fragment_index,
                        position_ms,
                        offset
                    );
                    let _ = app.emit(
                        "playback-seek-to",
                        json!({
                            "fragment_index": fragment_index,
                            "position_ms": position_ms,
                            "session_id": session.id,
                        }),
                    );
                }
                "stop" => {
                    // Abort synthesis like the tray Stop action does: the queued
                    // loop otherwise keeps emitting fragments after the webview
                    // cleared its queue, and each late fragment restarts the
                    // audio the stop just silenced. do_abort_synthesis includes
                    // the playback-stop emit.
                    crate::abort::do_abort_synthesis(&app);
                    // The playback store also reports the cancelled status via
                    // browser_reading_finished; cancel eagerly here so the
                    // session ends even if the webview is unresponsive.
                    finish_session(&app, &session, SessionStatus::Cancelled);
                }
                _ => {
                    log::warn!("[Browser] Unknown control action: {}", action);
                }
            }
        }
        _ => {
            log::warn!("[Browser] Unknown message type: {}", msg_type);
        }
    }

    Ok(())
}

/// Create the reading session, then trigger synthesis via speak_queued.
fn start_browser_reading(
    app: AppHandle,
    pipe: &Arc<Client>,
    request_id: String,
    raw_text: String,
) -> Result<(), String> {
    // Sanitize exactly like a desktop reading; the browser extension keeps
    // highlighting the RAW selection through the exact whitespace map.
    let spoken_text = {
        let config: State<Mutex<crate::config::AppConfig>> = app.state();
        let sanitization_config = config.lock().unwrap().sanitization.clone();
        crate::sanitize::sanitize_text(&raw_text, &sanitization_config)
    };
    if spoken_text.trim().is_empty() {
        send_rejected(pipe, &request_id, "Text is empty after sanitization")?;
        return Ok(());
    }
    let source_map = align(&raw_text, &spoken_text);

    // Pre-paginate with the same config speak_queued will use, so synthesis
    // events can be verified tile-by-tile against this table.
    let pagination_config = {
        let config: State<Mutex<crate::config::AppConfig>> = app.state();
        let cfg = config.lock().unwrap();
        cfg.pagination.clone()
    };
    let paginated = crate::pagination::paginate_text(&spoken_text, &pagination_config);
    // Tiles come straight from pagination's exact UTF-16 source spans.
    let mut fragments = Vec::with_capacity(paginated.len());
    for fragment in &paginated {
        fragments.push(FragmentEntry {
            text_start: fragment.source_start,
            text_end: fragment.source_end,
            expected_text: fragment.text.clone(),
            captions: None,
            captions_ok: false,
            placed: true,
        });
    }
    let reading_id = format!("browser-{}", request_id);

    let session = Arc::new(BrowserSession {
        id: reading_id.clone(),
        kind: SessionKind::Reading,
        sequence: AtomicU64::new(0),
        spoken_text,
        raw_text: raw_text.encode_utf16().collect(),
        source_map,
        fragments: Mutex::new(fragments),
        active_fragment: AtomicUsize::new(NO_FRAGMENT),
        position_ms: AtomicU64::new(0),
        status: AtomicU8::new(SessionStatus::Buffering as u8),
        cancelled: AtomicBool::new(false),
        delivered: AtomicBool::new(false),
        recipients: Mutex::new(vec![Arc::downgrade(pipe)]),
    });

    install_session(&app, session.clone());

    if let Err(e) = send_accepted(pipe, &request_id, &reading_id) {
        finish_session(&app, &session, SessionStatus::Cancelled);
        return Err(e);
    }

    // Start the state ticker before synthesis: speak_queued only returns once
    // the whole reading is generated, and the ticker is the only writer of
    // `state` frames, so starting it later would pin the panel at "buffering"
    // for the entire generation even while audio already plays.
    spawn_state_ticker(session.clone());

    // Spawn synthesis via the existing speak_queued command.
    let app_clone = app.clone();
    let reading_id_clone = reading_id.clone();
    let text_clone = session.spoken_text.clone();
    tauri::async_runtime::spawn(async move {
        let config: State<Mutex<crate::config::AppConfig>> = app_clone.state();
        let history: State<Mutex<crate::history::HistoryLog>> = app_clone.state();
        let queue: State<Mutex<crate::fragment_queue::FragmentQueue>> = app_clone.state();
        let telemetry_state: State<Mutex<crate::telemetry::TelemetryLog>> = app_clone.state();

        let result = crate::commands::speak_queued(
            app_clone.clone(),
            config,
            history,
            queue,
            telemetry_state,
            Some(text_clone),
            None,
            Some(reading_id_clone.clone()),
        )
        .await;

        if let Err(e) = result {
            log::error!("[Browser] speak_queued failed: {}", e);
            let bridge = app_clone.state::<BrowserBridge>();
            let session_arc = {
                let sessions = bridge.sessions.lock().unwrap();
                sessions.get(&reading_id_clone).cloned()
            };
            if let Some(session) = session_arc {
                // Audio already reached the page: leave the session up so the
                // buffered fragments drain; the store reports the terminal
                // state (`error` after reading-failed) when playback ends.
                // Ending here would tear the companion bar off mid-audio.
                if !session.delivered.load(Ordering::Relaxed) {
                    finish_session(&app_clone, &session, SessionStatus::Error);
                }
            }
        }
    });

    Ok(())
}

/// One companion session at a time: a new reading or trigger cancels whatever
/// the page was following, so captions and progress never land on a stale one.
fn install_session(app: &AppHandle, session: Arc<BrowserSession>) {
    let bridge = app.state::<BrowserBridge>();
    let previous: Vec<_> = bridge.sessions.lock().unwrap().values().cloned().collect();
    for old in previous {
        finish_session(app, &old, SessionStatus::Cancelled);
    }
    bridge
        .sessions
        .lock()
        .unwrap()
        .insert(session.id.clone(), session);
}

/// Mirror a trigger speak to the companion: announce it with
/// `trigger-started`, then project the audible word into `raw_text` exactly
/// like a browser reading. Observer only — the speak runs unchanged whether
/// or not this does anything. Call once the final spoken text (after
/// sanitize and condense) is known and before synthesis emits audio.
///
/// The announce does not require a companion to be connected YET: the copy
/// preceding this trigger wakes the extension worker (content-script `copy`
/// ping), and its port + `hello` arrive a few hundred milliseconds later —
/// gating on a live connection here raced that wake and silently dropped
/// every browser follow that started from a sleeping worker.
pub fn begin_trigger(app: &AppHandle, trigger_id: &str, trigger: &SpeakTrigger, spoken_text: &str) {
    let raw_text = &trigger.raw_text;
    if raw_text.trim().is_empty()
        || raw_text.encode_utf16().count() > MAX_TEXT_UNITS
        || spoken_text.trim().is_empty()
    {
        return;
    }
    let bridge = app.state::<BrowserBridge>();
    let _command = bridge.commands.lock().unwrap();
    let session = Arc::new(BrowserSession {
        id: trigger_id.to_string(),
        kind: SessionKind::Trigger,
        sequence: AtomicU64::new(0),
        spoken_text: spoken_text.to_string(),
        raw_text: raw_text.encode_utf16().collect(),
        source_map: align(raw_text, spoken_text),
        fragments: Mutex::new(Vec::new()),
        active_fragment: AtomicUsize::new(NO_FRAGMENT),
        position_ms: AtomicU64::new(0),
        status: AtomicU8::new(SessionStatus::Buffering as u8),
        cancelled: AtomicBool::new(false),
        delivered: AtomicBool::new(false),
        recipients: Mutex::new(Vec::new()),
    });
    install_session(app, session.clone());
    spawn_trigger_announce(
        app.clone(),
        trigger_id.to_string(),
        session,
        trigger.clone(),
    );
}

/// Announce the trigger once the companion can receive it: immediately when
/// it is already connected, otherwise bounded-wait for the connection the
/// preceding copy woke. On timeout (or once the session was finished
/// elsewhere — its speak ended before any companion appeared) the session is
/// cancelled exactly like a failed send: no page ever follows the speak.
fn spawn_trigger_announce(
    app: AppHandle,
    trigger_id: String,
    session: Arc<BrowserSession>,
    trigger: SpeakTrigger,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let bridge = app.state::<BrowserBridge>();
        if !wait_for(
            || bridge.follows_triggers(),
            &session.cancelled,
            TRIGGER_ANNOUNCE_WAIT,
            TRIGGER_ANNOUNCE_POLL,
        ) {
            if !session.cancelled.swap(true, Ordering::Relaxed) {
                log::warn!(
                    "[Browser] Trigger not announced: no companion connected within {}ms",
                    TRIGGER_ANNOUNCE_WAIT.as_millis()
                );
                bridge.sessions.lock().unwrap().remove(&trigger_id);
            }
            return;
        }
        *session.recipients.lock().unwrap() = bridge.followers();
        if let Err(e) = session.deliver(&trigger_started_message(&trigger_id, &trigger)) {
            log::warn!("[Browser] trigger-started not delivered: {}", e);
            session.cancelled.store(true, Ordering::Relaxed);
            bridge.sessions.lock().unwrap().remove(&trigger_id);
            return;
        }
        log::info!(
            "[Browser] Trigger started: trigger_id={} source={:?} chars={}",
            trigger_id,
            trigger.source,
            trigger.raw_text.chars().count()
        );
        spawn_state_ticker(session);
    })
}

/// Wait bounded for `ready`, polling so live state decides. False on timeout
/// or once `cancelled` flips (the wait's work became moot); true means `ready`
/// held on the last check and the session is still live.
fn wait_for(
    ready: impl Fn() -> bool,
    cancelled: &AtomicBool,
    wait: Duration,
    poll: Duration,
) -> bool {
    let deadline = Instant::now() + wait;
    while !ready() {
        if cancelled.load(Ordering::Relaxed) || Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(poll);
    }
    !cancelled.load(Ordering::Relaxed)
}

/// Announces a trigger speak. Additive to protocol v1: no existing event
/// changes, and only extensions that asked for triggers receive it.
fn trigger_started_message(trigger_id: &str, trigger: &SpeakTrigger) -> Value {
    json!({
        "v": 1,
        "type": "trigger-started",
        "trigger_id": trigger_id,
        "source": trigger.source,
        "raw_text": trigger.raw_text
    })
}

/// The trigger's speak failed before playback could finish it: end the
/// mirror with `error`. No-op when no session was started for it.
pub fn fail_trigger(app: &AppHandle, trigger_id: &str) {
    let bridge = app.state::<BrowserBridge>();
    let session = bridge.sessions.lock().unwrap().get(trigger_id).cloned();
    if let Some(session) = session {
        finish_session(app, &session, SessionStatus::Error);
    }
}

/// Frontend audible-clock progress for the active browser reading.
#[tauri::command]
pub async fn browser_reading_progress(
    app: AppHandle,
    session_id: String,
    fragment_index: usize,
    position_ms: u64,
    paused: bool,
) -> Result<(), String> {
    let bridge = app.state::<BrowserBridge>();
    let sessions = bridge.sessions.lock().unwrap();
    let Some(session) = sessions.get(&session_id).cloned() else {
        return Ok(());
    };
    drop(sessions);

    // A trigger follows only its own audible clip; another clip's clock is ignored.
    if session.kind == SessionKind::Trigger
        && session.active_fragment.load(Ordering::Relaxed) != fragment_index
    {
        return Ok(());
    }
    session.position_ms.store(position_ms, Ordering::Relaxed);
    session
        .active_fragment
        .store(fragment_index, Ordering::Relaxed);
    let current = SessionStatus::from_u8(session.status.load(Ordering::Relaxed));
    if paused {
        if current == Some(SessionStatus::Playing) || current == Some(SessionStatus::Buffering) {
            session
                .status
                .store(SessionStatus::Paused as u8, Ordering::Relaxed);
        }
    } else if current == Some(SessionStatus::Buffering) || current == Some(SessionStatus::Paused) {
        session
            .status
            .store(SessionStatus::Playing as u8, Ordering::Relaxed);
    }
    Ok(())
}

/// Frontend reports the reading reached a terminal state.
#[tauri::command]
pub async fn browser_reading_finished(
    app: AppHandle,
    session_id: String,
    status: String,
) -> Result<(), String> {
    let session_status = match status.as_str() {
        "completed" => SessionStatus::Completed,
        "error" => SessionStatus::Error,
        _ => SessionStatus::Cancelled,
    };
    let bridge = app.state::<BrowserBridge>();
    let sessions = bridge.sessions.lock().unwrap();
    let Some(session) = sessions.get(&session_id).cloned() else {
        return Ok(());
    };
    drop(sessions);
    finish_session(&app, &session, session_status);
    Ok(())
}

/// Push a terminal state, notify the frontend, and drop the session.
/// Idempotent: only the first terminal transition wins (via `cancelled`).
fn finish_session(app: &AppHandle, session: &Arc<BrowserSession>, status: SessionStatus) {
    if session.cancelled.swap(true, Ordering::Relaxed) {
        return;
    }
    session.status.store(status as u8, Ordering::Relaxed);
    let _ = app.emit(
        "browser-reading",
        json!({ "active": false, "session_id": session.id }),
    );

    let bridge = app.state::<BrowserBridge>();
    let seq = session.sequence.fetch_add(1, Ordering::Relaxed) + 1;
    // Terminal frames report the reading's final highlight verdict.
    let reason = degrade_reason(session);
    let _ = send_state(session, seq, status.as_str(), None, reason);
    bridge.sessions.lock().unwrap().remove(&session.id);
}

/// Background loop that pushes `state` messages whenever the projected word
/// or the playback status changes.
fn spawn_state_ticker(session: Arc<BrowserSession>) {
    std::thread::spawn(move || {
        let mut last_word: Option<Option<(usize, usize)>> = None;
        let mut last_status: Option<u8> = None;
        // Outer None = nothing logged yet; inner = current degrade reason.
        let mut last_reason: Option<Option<&'static str>> = None;
        loop {
            if session.cancelled.load(Ordering::Relaxed) {
                return;
            }
            let status_u8 = session.status.load(Ordering::Relaxed);
            let (status, word, reason) = project_state(&session);
            if last_reason.as_ref() != Some(&reason) {
                match reason {
                    Some(why) => {
                        log::info!("[Browser] Word highlighting degraded: reason={}", why)
                    }
                    None => log::info!("[Browser] Word highlighting available"),
                }
                last_reason = Some(reason);
            }
            let changed = last_status != Some(status_u8) || last_word.as_ref() != Some(&word);
            if changed {
                let seq = session.sequence.fetch_add(1, Ordering::Relaxed) + 1;
                if send_state(&session, seq, status, word.clone(), reason).is_err() {
                    // Pipe is gone; stop ticking.
                    return;
                }
                last_status = Some(status_u8);
                last_word = Some(word);
            }
            if SessionStatus::from_u8(status_u8).is_some_and(|s| s.is_terminal()) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
        }
    });
}

/// Why word highlighting degrades to passage-only, judged for the fragment
/// that is currently audible: its engine sent no captions, or captions that
/// did not match the fragment's own text. `None` = word highlighting
/// available. Single source for the `word_available` verdict.
///
/// The verdict is per fragment, not per reading: one caption-less fragment
/// must not switch highlighting off for the fragments around it.
fn degrade_reason(session: &BrowserSession) -> Option<&'static str> {
    let index = session.active_fragment.load(Ordering::Relaxed);
    if index == NO_FRAGMENT {
        // Nothing audible yet — no verdict to report.
        return None;
    }
    let fragments = session.fragments.lock().unwrap();
    match fragments.get(index) {
        Some(entry) if entry.captions_ok => None,
        _ => Some("captions_unavailable"),
    }
}

/// Current (status, word-in-raw-space, degrade-reason) for a session.
/// `word_available` is derived downstream as `reason.is_none()`.
fn project_state(
    session: &BrowserSession,
) -> (&'static str, Option<(usize, usize)>, Option<&'static str>) {
    let status = SessionStatus::from_u8(session.status.load(Ordering::Relaxed))
        .unwrap_or(SessionStatus::Buffering);
    let reason = degrade_reason(session);
    // The extension drops its connection on a word in a buffering or terminal
    // frame, or one without word_available; a clip announced audible stays
    // buffering until its audio starts.
    let word = match status {
        SessionStatus::Playing | SessionStatus::Paused if reason.is_none() => current_word(session),
        _ => None,
    };
    (status.as_str(), word, reason)
}

/// Projection of the audible word into the raw selection's UTF-16 space.
fn current_word(session: &BrowserSession) -> Option<(usize, usize)> {
    let fragment_index = session.active_fragment.load(Ordering::Relaxed);
    if fragment_index == NO_FRAGMENT {
        return None;
    }
    let fragments = session.fragments.lock().unwrap();
    let entry = fragments.get(fragment_index)?;
    if !entry.captions_ok {
        return None;
    }
    let captions = entry.captions.as_ref()?;
    let position_ms = session.position_ms.load(Ordering::Relaxed) as f64;
    let (local_start, local_end) = find_word_at_position(&captions.words, position_ms)?;
    // Fragment-local UTF-16 → spoken-page UTF-16 → raw UTF-16.
    let page_start = entry.text_start + local_start;
    let page_end = entry.text_start + local_end;
    if page_end > entry.text_end {
        return None;
    }
    // The pill must cover the word together with the punctuation attached to
    // it, not the bare alphanumeric run: a comma or quote outside the span is
    // never painted by any word and visually disappears mid-glide.
    session
        .source_map
        .source_span_utf16(page_start, page_end)
        .map(|span| crate::text_map::widen_word_span(&session.raw_text, span))
}

/// Resolve a raw-text click offset to (fragment index, within-fragment ms).
/// The fragment is the first placed tile whose span reaches the spoken
/// offset; a click in the gap between two tiles (trimmed whitespace) lands
/// on the next tile's start. Within the tile, captions give the clicked
/// word's start time; without captions the seek falls back to the tile's
/// first audio, which matches that fragment's own degraded highlighting.
fn resolve_seek(session: &BrowserSession, offset: usize) -> Option<(usize, u64)> {
    if offset >= session.raw_text.len() {
        return None;
    }
    let spoken_len = session.spoken_text.encode_utf16().count();
    // No aligned word reaches the click (trailing text the sanitizer
    // deleted): clamp to the end of the spoken text, the last tile.
    let spoken_offset = session
        .source_map
        .spoken_offset_at_raw(&session.raw_text, offset)
        .unwrap_or(spoken_len);
    let fragments = session.fragments.lock().unwrap();
    let mut target: Option<usize> = None;
    for (index, entry) in fragments.iter().enumerate() {
        if !entry.placed || entry.text_end <= entry.text_start {
            continue;
        }
        target = Some(index);
        if entry.text_end > spoken_offset {
            break;
        }
    }
    let entry = fragments.get(target?)?;
    let local = spoken_offset.saturating_sub(entry.text_start);
    let position_ms = entry
        .captions
        .as_ref()
        .filter(|_| entry.captions_ok)
        .and_then(|caps| word_start_at(&caps.words, local))
        .unwrap_or(0.0);
    Some((target?, position_ms.round() as u64))
}

/// Start time of the word containing or directly preceding a fragment-local
/// offset: the last word whose span starts at or before it. `None` before
/// the first word (the seek then lands at the fragment's own start).
fn word_start_at(words: &[WordTiming], offset: usize) -> Option<f64> {
    let mut start = None;
    for word in words {
        if word.text_start > offset {
            break;
        }
        start = Some(word.start_ms);
    }
    start
}

fn send_accepted(pipe: &Arc<Client>, request_id: &str, reading_id: &str) -> Result<(), String> {
    let message = json!({
        "v": 1,
        "type": "accepted",
        "request_id": request_id,
        "reading_id": reading_id,
        // Capability: this app takes `skip-back`/`skip-forward` controls.
        // Older extensions ignore the field; older apps never send it, so
        // the pill hides skip buttons the host would reject.
        "skip": true,
        // Capability: this app takes `seek` controls with a UTF-16 offset.
        // Older apps never send it, so the extension never sends a seek
        // frame the older host would reject and drop the relay for.
        "seek": true
    });
    send_frame(pipe, &message)
}

fn send_rejected(pipe: &Arc<Client>, request_id: &str, reason: &str) -> Result<(), String> {
    log::info!(
        "[Browser] Rejected: request_id={} reason={}",
        request_id,
        reason
    );
    let message = json!({
        "v": 1,
        "type": "rejected",
        "request_id": request_id,
        "reason": reason
    });
    send_frame(pipe, &message)
}

fn send_state(
    session: &BrowserSession,
    seq: u64,
    status: &str,
    word: Option<(usize, usize)>,
    reason: Option<&str>,
) -> Result<(), String> {
    let message = state_message(session, seq, status, word, reason);
    session.deliver(&message)
}

impl BrowserSession {
    fn recipients(&self) -> Vec<Arc<Client>> {
        self.recipients
            .lock()
            .unwrap()
            .iter()
            .filter_map(Weak::upgrade)
            .filter(|c| self.kind == SessionKind::Reading || c.automatic.load(Ordering::Relaxed))
            .collect()
    }

    fn can_control(&self, client: &Arc<Client>) -> bool {
        !self.cancelled.load(Ordering::Relaxed)
            && self.recipients().iter().any(|c| Arc::ptr_eq(c, client))
    }

    fn deliver(&self, message: &Value) -> Result<(), String> {
        let mut delivered = false;
        for client in self.recipients() {
            delivered |= send_frame(&client, message).is_ok();
        }
        if delivered {
            Ok(())
        } else {
            Err("No reachable browser recipient".into())
        }
    }
}

/// One `state` frame, keyed `reading_id` or `trigger_id` by session kind.
fn state_message(
    session: &BrowserSession,
    seq: u64,
    status: &str,
    word: Option<(usize, usize)>,
    reason: Option<&str>,
) -> Value {
    let mut message = json!({
        "v": 1,
        "type": "state",
        "seq": seq,
        "status": status,
        "word": word.map(|(start, end)| json!({"start": start, "end": end})),
        // Derived from the reason so the two can never contradict.
        "word_available": reason.is_none(),
        "word_degrade_reason": reason
    });
    message[session.kind.id_field()] = json!(session.id);
    message
}

fn send_error(pipe: &Arc<Client>, message: &str) -> Result<(), String> {
    let payload = json!({"v": 1, "type": "error", "message": message});
    send_frame(pipe, &payload)
}

fn send_frame(pipe: &Arc<Client>, message: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(message).map_err(|e| format!("Serialize failed: {}", e))?;
    if bytes.is_empty() || bytes.len() > MAX_FRAME - 4 {
        return Err("Frame size out of bounds".into());
    }

    let mut frame = Vec::with_capacity(4 + bytes.len());
    frame.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    frame.extend_from_slice(&bytes);

    let _write = pipe.writer.lock().unwrap();
    let pipe = &pipe.pipe;
    // Windows: overlapped write — the session read is parked while this runs,
    // so the write MUST go through on the same overlapped handle.
    // Unix: plain blocking write on the session's own stream.
    #[cfg(target_os = "windows")]
    unsafe {
        overlapped_write(*pipe.0, &frame).map_err(|e| format!("WriteFile failed: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    stream_write(pipe, &frame).map_err(|e| format!("Socket write failed: {e}"))?;

    Ok(())
}

/// Find the word at a given playback position (ms) from caption timings.
fn find_word_at_position(
    words: &[crate::tts::captions::WordTiming],
    position_ms: f64,
) -> Option<(usize, usize)> {
    for word in words {
        if position_ms >= word.start_ms && position_ms < word.end_ms {
            return Some((word.text_start, word.text_end));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts::captions::WordTiming;

    fn word(text_start: usize, text_end: usize) -> WordTiming {
        WordTiming {
            text_start,
            text_end,
            start_ms: 0.0,
            end_ms: 100.0,
        }
    }

    fn entry(text: &str, text_start: usize, text_end: usize) -> FragmentEntry {
        FragmentEntry {
            text_start,
            text_end,
            expected_text: text.to_string(),
            captions: None,
            captions_ok: false,
            placed: true,
        }
    }

    fn session_with(
        raw: &str,
        spoken: &str,
        fragments: Vec<(&str, usize, usize)>,
        captions: Option<CaptionAlignment>,
    ) -> BrowserSession {
        let entries: Vec<FragmentEntry> = fragments
            .into_iter()
            .map(|(text, start, end)| FragmentEntry {
                captions: captions.clone(),
                captions_ok: captions.is_some(),
                ..entry(text, start, end)
            })
            .collect();
        BrowserSession {
            id: "r".into(),
            kind: SessionKind::Reading,
            sequence: AtomicU64::new(0),
            spoken_text: spoken.to_string(),
            raw_text: raw.encode_utf16().collect(),
            source_map: align(raw, spoken),
            fragments: Mutex::new(entries),
            active_fragment: AtomicUsize::new(0),
            position_ms: AtomicU64::new(0),
            status: AtomicU8::new(SessionStatus::Playing as u8),
            cancelled: AtomicBool::new(false),
            delivered: AtomicBool::new(false),
            recipients: Mutex::new(Vec::new()),
        }
    }

    /// The audio listeners skip their payload parse until a session exists.
    #[test]
    fn audio_listeners_see_a_session_only_after_one_is_registered() {
        let sessions = Mutex::new(HashMap::new());
        assert!(!has_browser_session(&sessions));

        let session = session_with("Hi.", "Hi.", vec![("Hi.", 0, 3)], None);
        sessions
            .lock()
            .unwrap()
            .insert("r".to_string(), Arc::new(session));
        assert!(has_browser_session(&sessions));
    }

    #[test]
    fn word_projects_through_fragments_and_repeated_words() {
        let raw = "Hello world.\n\nSecond sentence";
        let spoken = "Hello world. Second sentence";
        let single = session_with(
            raw,
            spoken,
            vec![(spoken, 0, spoken.encode_utf16().count())],
            Some(CaptionAlignment {
                text: spoken.to_string(),
                words: vec![word(13, 19)],
            }),
        );
        let (s, e) = current_word(&single).unwrap();
        assert_eq!(&raw[s..e], "Second");

        let rep_raw = "buffalo buffalo\nbuffalo";
        let rep_spoken = "buffalo buffalo buffalo";
        let rep = session_with(
            rep_raw,
            rep_spoken,
            vec![(rep_spoken, 0, rep_spoken.encode_utf16().count())],
            Some(CaptionAlignment {
                text: rep_spoken.to_string(),
                words: vec![word(16, 23)],
            }),
        );
        let (s, e) = current_word(&rep).unwrap();
        assert_eq!(s, 16);
        assert_eq!(&rep_raw[s..e], "buffalo");

        let p_raw = "Part one here. Part two word";
        let f2 = "Part two word";
        let f2_start = p_raw.find(f2).unwrap();
        let multi = session_with(
            p_raw,
            p_raw,
            vec![
                ("Part one here.", 0, 14),
                (f2, f2_start, f2_start + f2.len()),
            ],
            Some(CaptionAlignment {
                text: f2.to_string(),
                words: vec![word(5, 8)],
            }),
        );
        multi.active_fragment.store(1, Ordering::Relaxed);
        let (s, e) = current_word(&multi).unwrap();
        assert_eq!(&p_raw[s..e], "two");
    }

    /// The pill must cover a word together with the punctuation attached to
    /// it: characters outside every projected span would never be painted.
    #[test]
    fn word_projection_includes_attached_punctuation() {
        let raw = "Hello, world! Really.";
        let spoken = raw;
        let fragment = (spoken, 0, spoken.encode_utf16().count());
        let session = |words: Vec<crate::tts::captions::WordTiming>| {
            session_with(
                raw,
                spoken,
                vec![fragment],
                Some(CaptionAlignment {
                    text: spoken.to_string(),
                    words,
                }),
            )
        };
        // "Hello" rides with its comma: the gap between two words belongs to
        // the word before them, matching the app's caption text model.
        let (s, e) = current_word(&session(vec![word(0, 5)])).unwrap();
        assert_eq!(&raw[s..e], "Hello,");
        // "world!" keeps its exclamation mark but not the next word's gap.
        let (s, e) = current_word(&session(vec![word(7, 12)])).unwrap();
        assert_eq!(&raw[s..e], "world!");
    }

    /// Regression for the 2026-09-10 live failure: one `%` in the selection
    /// expanded to " percent" during sanitization, and the old exact-replay
    /// map rejected the whole reading. Highlighting must survive it.
    #[test]
    fn sanitizer_expansion_keeps_the_reading_highlighting() {
        let raw = "Around 10-20% of measles cases result in hospitalization.";
        let spoken =
            crate::sanitize::sanitize_text(raw, &crate::config::SanitizationConfig::default());
        let start = spoken.find("measles").unwrap();
        let captions = CaptionAlignment {
            text: spoken.clone(),
            words: vec![word(start, start + "measles".len())],
        };
        let session = session_with(
            raw,
            &spoken,
            vec![(spoken.as_str(), 0, spoken.encode_utf16().count())],
            Some(captions),
        );
        let (_, projected, reason) = project_state(&session);
        assert_eq!(reason, None, "expansion must not degrade the reading");
        let (s, e) = projected.unwrap();
        assert_eq!(&raw[s..e], "measles");
    }

    #[test]
    fn degrade_reason_reflects_playing_vs_buffering_and_clean_sessions() {
        let spoken = "plain text";
        let uncaptioned = session_with(spoken, spoken, vec![(spoken, 0, 10)], None);
        let (_, projected, reason) = project_state(&uncaptioned);
        assert!(projected.is_none());
        assert_eq!(reason, Some("captions_unavailable"));

        uncaptioned
            .active_fragment
            .store(NO_FRAGMENT, Ordering::Relaxed);
        let (_, projected, reason) = project_state(&uncaptioned);
        assert!(projected.is_none());
        assert_eq!(reason, None);

        let clean = session_with(
            spoken,
            spoken,
            vec![(spoken, 0, 10)],
            Some(CaptionAlignment {
                text: spoken.to_string(),
                words: vec![word(0, 5)],
            }),
        );
        assert_eq!(project_state(&clean).2, None);
    }

    /// The caption verdict is per fragment: a fragment whose engine sent no
    /// captions must not switch highlighting off for the one being read.
    #[test]
    fn caption_verdict_follows_the_audible_fragment() {
        let spoken = "first tile second tile";
        let second = "second tile";
        let start = spoken.find(second).unwrap();
        let captions = CaptionAlignment {
            text: second.to_string(),
            words: vec![word(0, 6)],
        };
        let session = session_with(
            spoken,
            spoken,
            vec![("first tile", 0, 10), (second, start, start + second.len())],
            None,
        );
        {
            let mut fragments = session.fragments.lock().unwrap();
            fragments[1].captions = Some(captions);
            fragments[1].captions_ok = true;
        }
        assert_eq!(degrade_reason(&session), Some("captions_unavailable"));
        session.active_fragment.store(1, Ordering::Relaxed);
        assert_eq!(degrade_reason(&session), None);
        let (s, e) = current_word(&session).unwrap();
        assert_eq!(&spoken[s..e], "second");
    }

    #[test]
    fn fragment_events_accept_late_or_caption_only_and_ignore_foreign_tiles() {
        let text = "hello world";
        let caps = CaptionAlignment {
            text: text.to_string(),
            words: vec![word(0, 5)],
        };

        let mut late = vec![entry(text, 0, text.len())];
        apply_fragment_event(&mut late, 0, Some(text), None);
        assert!(!late[0].captions_ok);
        apply_fragment_event(&mut late, 0, None, Some(caps.clone()));
        assert!(late[0].captions_ok);

        let mut caption_only = vec![entry(text, 0, text.len())];
        apply_fragment_event(&mut caption_only, 0, None, Some(caps));
        assert!(caption_only[0].captions_ok);
        apply_fragment_event(
            &mut caption_only,
            0,
            Some("a different reading"),
            Some(CaptionAlignment {
                text: "a different reading".to_string(),
                words: vec![word(0, 8)],
            }),
        );
        assert!(caption_only[0].captions_ok);
        assert_eq!(caption_only[0].captions.as_ref().unwrap().text, text);
    }

    #[test]
    fn mismatched_or_interior_divergent_captions_still_degrade() {
        let text = "hello world";
        let mut mismatch = vec![entry(text, 0, text.len())];
        apply_fragment_event(&mut mismatch, 0, Some(text), None);
        apply_fragment_event(
            &mut mismatch,
            0,
            Some(text),
            Some(CaptionAlignment {
                text: "different text".to_string(),
                words: vec![word(0, 5)],
            }),
        );
        assert!(!mismatch[0].captions_ok);

        let mut interior = vec![entry("hello world!", 0, 12)];
        apply_fragment_event(&mut interior, 0, Some("hello world!"), None);
        apply_fragment_event(
            &mut interior,
            0,
            None,
            Some(CaptionAlignment {
                text: " hello worlds! ".to_string(),
                words: vec![word(1, 6)],
            }),
        );
        assert!(!interior[0].captions_ok);
    }

    #[test]
    fn edge_padded_and_quote_normalized_captions_rebase_to_tile() {
        let expected = "The Great Fiction-Nonfiction Inversion";
        let content_u16 = expected.encode_utf16().count();
        let mut fragments = vec![entry(expected, 0, content_u16)];
        let caps = CaptionAlignment {
            text: format!(" {expected} "),
            words: vec![
                WordTiming {
                    text_start: 0,
                    text_end: 1,
                    start_ms: 0.0,
                    end_ms: 58.0,
                },
                WordTiming {
                    text_start: 1,
                    text_end: 5,
                    start_ms: 58.0,
                    end_ms: 200.0,
                },
                WordTiming {
                    text_start: content_u16 + 1,
                    text_end: content_u16 + 2,
                    start_ms: 300.0,
                    end_ms: 350.0,
                },
            ],
        };
        apply_fragment_event(&mut fragments, 0, Some(expected), None);
        apply_fragment_event(&mut fragments, 0, None, Some(caps));
        assert!(fragments[0].captions_ok);
        let rebased = fragments[0].captions.as_ref().unwrap();
        assert_eq!(rebased.text, expected);
        assert_eq!(rebased.words.len(), 1);
        assert_eq!(
            (rebased.words[0].text_start, rebased.words[0].text_end),
            (0, 4)
        );
        assert_eq!(rebased.words[0].start_ms, 58.0);

        let q_expected = "says \u{201C}platform.\u{201D} done";
        let q_padded = format!(
            " {}",
            q_expected
                .replace('\u{201C}', "\"")
                .replace('\u{201D}', "\"")
        );
        let q_u16 = q_expected.encode_utf16().count();
        let mut q_frags = vec![entry(q_expected, 0, q_u16)];
        let mut q_pad_u16 = q_padded.encode_utf16().collect::<Vec<_>>();
        q_pad_u16.push(0x20);
        apply_fragment_event(&mut q_frags, 0, Some(q_expected), None);
        apply_fragment_event(
            &mut q_frags,
            0,
            None,
            Some(CaptionAlignment {
                text: String::from_utf16(&q_pad_u16).unwrap(),
                words: vec![
                    WordTiming {
                        text_start: 0,
                        text_end: 1,
                        start_ms: 0.0,
                        end_ms: 20.0,
                    },
                    WordTiming {
                        text_start: 1,
                        text_end: 1 + q_u16,
                        start_ms: 20.0,
                        end_ms: 500.0,
                    },
                    WordTiming {
                        text_start: 1 + q_u16,
                        text_end: 2 + q_u16,
                        start_ms: 500.0,
                        end_ms: 520.0,
                    },
                ],
            }),
        );
        assert!(q_frags[0].captions_ok);
        let q_caps = q_frags[0].captions.as_ref().unwrap();
        assert_eq!(q_caps.text, q_expected);
        assert_eq!(
            (q_caps.words[0].text_start, q_caps.words[0].text_end),
            (0, q_u16)
        );
    }

    // ── Trigger speaks (double-copy / hotkey mirror) ──

    /// A trigger session as `begin_trigger` builds it: no tiles until
    /// synthesis events name them.
    fn trigger_session(raw: &str, spoken: &str) -> BrowserSession {
        BrowserSession {
            id: "trigger-1".into(),
            kind: SessionKind::Trigger,
            ..session_with(raw, spoken, vec![], None)
        }
    }

    /// A speak queued behind another clip: until its own clip is audible,
    /// the session has no audible fragment, whatever clip is playing.
    #[test]
    fn trigger_follows_only_its_own_audible_clip() {
        let session = trigger_session("Hello world.", "Hello world.");
        record_on(&session, 0, Some("Hello world."), None);
        let audible = || session.active_fragment.load(Ordering::Relaxed);

        session.announce_audible(0, Some("Earlier clip."));
        assert_eq!(audible(), NO_FRAGMENT, "another speak's clip is not ours");
        session.announce_audible(0, None);
        assert_eq!(audible(), NO_FRAGMENT, "an unnamed clip is not ours");
        session.announce_audible(0, Some("Hello world."));
        assert_eq!(audible(), 0, "our own clip is audible");
    }

    fn captions_for(text: &str, word: &str) -> CaptionAlignment {
        let byte = text.find(word).unwrap();
        let start = text[..byte].encode_utf16().count();
        CaptionAlignment {
            text: text.to_string(),
            words: vec![self::word(start, start + word.encode_utf16().count())],
        }
    }

    fn utf16_slice(text: &str, (start, end): (usize, usize)) -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        String::from_utf16_lossy(&units[start..end])
    }

    #[test]
    fn trigger_ids_and_protocol_frames_are_keyed_and_formatted() {
        let (a, b) = (new_trigger_id(), new_trigger_id());
        assert_ne!(a, b);
        for id in [a, b] {
            assert!(id.starts_with("trigger-") && id.is_ascii() && id.len() <= 128);
        }

        for (source, wire) in [
            (TriggerSource::DoubleCopy, "double_copy"),
            (TriggerSource::Hotkey, "hotkey"),
        ] {
            let trigger = SpeakTrigger {
                source,
                raw_text: "Copied\r\ntext".into(),
            };
            let frame = trigger_started_message("trigger-9", &trigger);
            assert_eq!(frame["v"], 1);
            assert_eq!(frame["type"], "trigger-started");
            assert_eq!(frame["trigger_id"], "trigger-9");
            assert_eq!(frame["source"], wire);
            assert_eq!(frame["raw_text"], "Copied\r\ntext");
        }

        let reading = session_with("a", "a", vec![("a", 0, 1)], None);
        let frame = state_message(&reading, 1, "playing", None, None);
        assert_eq!(frame["reading_id"], "r");
        assert!(frame.get("trigger_id").is_none());

        let trigger = trigger_session("a", "a");
        let frame = state_message(&trigger, 2, "playing", Some((0, 1)), None);
        assert_eq!(frame["trigger_id"], "trigger-1");
        assert!(frame.get("reading_id").is_none());
        assert_eq!(frame["word"], json!({ "start": 0, "end": 1 }));
    }

    #[cfg(target_os = "windows")]
    fn test_pair(first: bool) -> (SafeHandle, std::fs::File) {
        let name = format!(
            r"\\.\pipe\copyspeech-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        );
        let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
        let server = create_pipe(&wide, first).unwrap();
        let open = move || {
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(name)
                .unwrap()
        };
        let peer = if first {
            // Exercise the already-connected case.
            let peer = open();
            connect_pipe(&server).unwrap();
            peer
        } else {
            let peer = std::thread::spawn(open);
            connect_pipe(&server).unwrap();
            peer.join().unwrap()
        };
        (server, peer)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn test_pair(_first: bool) -> (SafeHandle, std::os::unix::net::UnixStream) {
        let (server, peer) = std::os::unix::net::UnixStream::pair().unwrap();
        (SafeHandle(server), peer)
    }

    fn read_message(peer: &mut impl std::io::Read) -> Value {
        let mut len = [0; 4];
        peer.read_exact(&mut len).unwrap();
        let mut bytes = vec![0; u32::from_le_bytes(len) as usize];
        peer.read_exact(&mut bytes).unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn triggers_need_a_connected_host_with_double_copy_highlighting_on() {
        let bridge = BrowserBridge::new();
        assert!(!bridge.follows_triggers());
        let (pipe, _peer) = test_pair(true);
        let client = bridge.connect(pipe);
        assert!(!bridge.follows_triggers(), "no hello yet");
        client.automatic.store(true, Ordering::Relaxed);
        assert!(bridge.follows_triggers());
        client.automatic.store(false, Ordering::Relaxed);
        assert!(!bridge.follows_triggers(), "setting off");
        client.automatic.store(true, Ordering::Relaxed);
        bridge.disconnect(&client);
        assert!(!bridge.follows_triggers());
        assert!(
            !client.automatic.load(Ordering::Relaxed),
            "forget setting on disconnect"
        );
    }

    #[test]
    fn two_browsers_isolate_readings_and_share_opted_in_triggers() {
        let bridge = BrowserBridge::new();
        let (first, mut chrome_peer) = test_pair(true);
        let chrome = bridge.connect(first);
        chrome.automatic.store(true, Ordering::Relaxed);
        let (second, mut firefox_peer) = test_pair(false);
        let firefox = bridge.connect(second);
        assert!(bridge.follows_triggers());
        assert_eq!(bridge.followers().len(), 1);

        let reading = session_with("a", "a", vec![], None);
        reading
            .recipients
            .lock()
            .unwrap()
            .push(Arc::downgrade(&firefox));
        assert!(reading.can_control(&firefox));
        assert!(!reading.can_control(&chrome));
        send_state(&reading, 1, "playing", None, None).unwrap();
        assert_eq!(read_message(&mut firefox_peer)["reading_id"], "r");

        firefox.automatic.store(true, Ordering::Relaxed);
        let trigger = trigger_session("a", "a");
        *trigger.recipients.lock().unwrap() = bridge.followers();
        send_state(&trigger, 1, "playing", None, None).unwrap();
        for peer in [&mut chrome_peer, &mut firefox_peer] {
            assert_eq!(read_message(peer)["trigger_id"], "trigger-1");
        }
        bridge.disconnect(&chrome);
        assert!(bridge.status().connected && bridge.follows_triggers());
        assert!(!trigger.can_control(&chrome));
        send_state(&trigger, 2, "completed", None, None).unwrap();
        assert_eq!(read_message(&mut firefox_peer)["status"], "completed");
        drop(chrome);
        drop(chrome_peer);
        let (replacement, mut peer) = test_pair(false);
        let new_chrome = bridge.connect(replacement);
        new_chrome.automatic.store(true, Ordering::Relaxed);
        assert!(!trigger.can_control(&new_chrome));
        assert!(!reading.can_control(&new_chrome));
        send_accepted(&new_chrome, "new", "browser-new").unwrap();
        assert_eq!(read_message(&mut peer)["reading_id"], "browser-new");
        bridge.disconnect(&new_chrome);
        bridge.disconnect(&firefox);
        assert!(!bridge.status().connected);
    }

    #[test]
    fn discovered_and_single_clip_tiles_project_words_into_raw_text() {
        let raw = "First line here.\r\n\r\nSecond line here.";
        let spoken = "First line here. Second line here.";
        let session = trigger_session(raw, spoken);
        let (one, two) = ("First line here.", "Second line here.");
        record_on(&session, 0, Some(one), Some(captions_for(one, "line")));
        record_on(&session, 1, Some(two), None);
        record_on(&session, 1, None, Some(captions_for(two, "line")));

        session.active_fragment.store(1, Ordering::Relaxed);
        let span = current_word(&session).unwrap();
        assert_eq!(utf16_slice(raw, span), "line");
        assert_eq!(span.0, raw.rfind("line").unwrap());
        assert_eq!(degrade_reason(&session), None);

        let single_text = "One clip with every word.";
        let single = trigger_session(single_text, single_text);
        record_on(
            &single,
            0,
            Some(single_text),
            Some(captions_for(single_text, "every")),
        );
        let fragments = single.fragments.lock().unwrap();
        assert_eq!(
            (fragments[0].text_start, fragments[0].text_end),
            (0, single_text.encode_utf16().count())
        );
        drop(fragments);
        assert_eq!(
            utf16_slice(single_text, current_word(&single).unwrap()),
            "every"
        );
    }

    /// A fragment whose text the spoken text does not contain cannot be
    /// placed: it degrades to passage-only, and the next fragment still maps.
    #[test]
    fn unplaceable_fragment_degrades_alone() {
        let spoken = "Alpha words. Beta words.";
        let session = trigger_session(spoken, spoken);
        record_on(&session, 0, Some("Rewritten alpha."), None);
        record_on(
            &session,
            0,
            None,
            Some(captions_for("Rewritten alpha.", "alpha")),
        );
        assert_eq!(degrade_reason(&session), Some("captions_unavailable"));
        assert!(current_word(&session).is_none());

        record_on(
            &session,
            1,
            Some("Beta words."),
            Some(captions_for("Beta words.", "Beta")),
        );
        session.active_fragment.store(1, Ordering::Relaxed);
        assert_eq!(utf16_slice(spoken, current_word(&session).unwrap()), "Beta");
    }

    /// Condense shortens the spoken text; its words still index the RAW
    /// copied text through the same alignment sanitize edits ride. Kept runs
    /// map word for word; a rewritten run highlights the source run it
    /// replaced, never text outside it.
    #[test]
    fn condensed_trigger_words_index_into_the_raw_text() {
        let raw = "So basically, what happened was the quick brown fox jumps over the lazy dog, \
                   which, as you can imagine, surprised everyone in the whole village.";
        let spoken = "The quick brown fox jumps over the lazy dog, surprising the village.";
        let session = trigger_session(raw, spoken);

        record_on(&session, 0, Some(spoken), Some(captions_for(spoken, "fox")));
        let span = current_word(&session).unwrap();
        assert_eq!(utf16_slice(raw, span), "fox");
        assert_eq!(span.0, raw.find("fox").unwrap());

        let rewritten = captions_for(spoken, "surprising");
        session.fragments.lock().unwrap()[0].captions = Some(rewritten);
        let replaced = utf16_slice(raw, current_word(&session).unwrap());
        assert!(
            replaced.starts_with("which") && replaced.ends_with("whole"),
            "{replaced:?}"
        );
    }

    #[test]
    fn word_projection_requires_timing_and_playing_or_paused_status() {
        let untimed_text = "No timing here.";
        let untimed = trigger_session(untimed_text, untimed_text);
        record_on(&untimed, 0, Some(untimed_text), None);
        let (status, word, reason) = project_state(&untimed);
        assert_eq!(status, "playing");
        assert!(word.is_none());
        let frame = state_message(&untimed, 1, status, word, reason);
        assert_eq!(frame["word"], Value::Null);
        assert_eq!(frame["word_available"], false);

        let spoken = "First word.";
        let session = trigger_session(spoken, spoken);
        record_on(
            &session,
            0,
            Some(spoken),
            Some(captions_for(spoken, "First")),
        );
        for (status, has_word) in [
            (SessionStatus::Buffering, false),
            (SessionStatus::Playing, true),
            (SessionStatus::Paused, true),
            (SessionStatus::Completed, false),
            (SessionStatus::Cancelled, false),
            (SessionStatus::Error, false),
        ] {
            session.status.store(status as u8, Ordering::Relaxed);
            let (_, word, _) = project_state(&session);
            assert_eq!(word.is_some(), has_word, "{status:?}");
        }
    }

    #[test]
    fn deferred_trigger_wait_releases_on_connect_timeout_or_finish() {
        let ready_flag = Arc::new(AtomicBool::new(false));
        let cancelled = AtomicBool::new(false);
        let late = {
            let flag = Arc::clone(&ready_flag);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(20));
                flag.store(true, Ordering::Relaxed);
            })
        };
        let started = Instant::now();
        assert!(wait_for(
            || ready_flag.load(Ordering::Relaxed),
            &cancelled,
            Duration::from_secs(5),
            Duration::from_millis(2),
        ));
        assert!(started.elapsed() < Duration::from_secs(5));
        late.join().unwrap();

        let timeout_started = Instant::now();
        assert!(!wait_for(
            || false,
            &cancelled,
            Duration::from_millis(20),
            Duration::from_millis(2),
        ));
        assert!(timeout_started.elapsed() >= Duration::from_millis(20));

        let finish_flag = Arc::new(AtomicBool::new(false));
        let finisher = {
            let flag = Arc::clone(&finish_flag);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(15));
                flag.store(true, Ordering::Relaxed);
            })
        };
        let finish_started = Instant::now();
        assert!(!wait_for(
            || false,
            &finish_flag,
            Duration::from_secs(5),
            Duration::from_millis(2),
        ));
        assert!(finish_started.elapsed() < Duration::from_secs(1));
        finisher.join().unwrap();
    }

    /// Click-to-seek: a raw click offset resolves to the fragment whose
    /// spoken span contains the clicked word, at that word's caption time.
    /// A click in the blank line between fragments lands on the next tile's
    /// first word; a tile without captions seeks to its own start.
    #[test]
    fn resolve_seek_finds_the_clicked_fragment_and_word_time() {
        let raw = "First paragraph text here.\n\nSecond paragraph text.";
        let spoken = "First paragraph text here. Second paragraph text.";
        let f0 = "First paragraph text here.";
        let f1 = "Second paragraph text.";
        let f1_start = spoken[..spoken.find(f1).unwrap()].encode_utf16().count();
        let session = session_with(
            raw,
            spoken,
            vec![
                (f0, 0, f0.encode_utf16().count()),
                (f1, f1_start, f1_start + f1.encode_utf16().count()),
            ],
            None,
        );
        {
            let mut fragments = session.fragments.lock().unwrap();
            fragments[1].captions = Some(CaptionAlignment {
                text: f1.to_string(),
                words: vec![WordTiming {
                    text_start: 0,
                    text_end: "Second".encode_utf16().count(),
                    start_ms: 250.0,
                    end_ms: 400.0,
                }],
            });
            fragments[1].captions_ok = true;
        }

        // Click inside fragment 0: no captions, so the tile's own start.
        assert_eq!(resolve_seek(&session, 2), Some((0, 0)));
        // Click in the blank line between the fragments: the caption gap
        // model hands it to the next word, "Second", at its caption time.
        let blank = raw.find("\n\n").unwrap();
        assert_eq!(resolve_seek(&session, blank), Some((1, 250)));
        // Click inside fragment 1's later text: the tile's last word at or
        // before the offset still governs.
        assert_eq!(resolve_seek(&session, blank + 20), Some((1, 250)));
        // Offsets at and past the raw text length are refused.
        let raw_len = raw.encode_utf16().count();
        assert_eq!(resolve_seek(&session, raw_len), None);
        assert_eq!(resolve_seek(&session, raw_len + 5), None);
    }

    #[test]
    fn word_start_at_picks_the_word_before_the_offset() {
        let words = vec![
            WordTiming {
                text_start: 5,
                text_end: 9,
                start_ms: 10.0,
                end_ms: 20.0,
            },
            WordTiming {
                text_start: 20,
                text_end: 25,
                start_ms: 30.0,
                end_ms: 40.0,
            },
        ];
        assert_eq!(word_start_at(&words, 3), None);
        assert_eq!(word_start_at(&words, 5), Some(10.0));
        assert_eq!(word_start_at(&words, 15), Some(10.0));
        assert_eq!(word_start_at(&words, 100), Some(30.0));
    }
}
