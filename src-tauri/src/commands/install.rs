// Engine installer launcher.
//
// On Windows, `install_engine` opens the PowerShell installer in an external
// console window (`CREATE_NEW_CONSOLE`) with `-PauseOnExit`. The console is the
// user-facing output. The app tails the installer's temp `-LogFile` for progress
// and settles the run on its `[EXIT]` line, since the console stays open until a
// key press. Uninstallers (and Unix installers) use piped stdio via `spawn_streamed`.

use std::io::BufRead;
#[cfg(any(target_os = "windows", test))]
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use tauri::{Emitter, Manager};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
use windows::core::{PCWSTR, PWSTR};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
#[cfg(target_os = "windows")]
use windows::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT,
    PROCESS_CREATION_FLAGS, PROCESS_INFORMATION, STARTUPINFOW,
};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(target_os = "windows")]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

/// One line of installer output (or the terminal completion marker) pushed to
/// the frontend via the `install-progress` event. `done` + `exit_code` are only
/// set on the final event for a run.
#[derive(Clone, Serialize)]
struct InstallProgress {
    engine: String,
    line: Option<String>,
    done: bool,
    exit_code: Option<i32>,
}

/// Where an installer's raw output is shown. `Console` means a visible console
/// window shows it, so the app shows status only. `Streamed` means the app shows it.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallOutput {
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Console,
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    Streamed,
}

/// Strip ANSI CSI escape sequences (colors, cursor movement, etc.) from
/// PowerShell output so the frontend renders clean text. Only SGR (color)
/// codes appear in practice, but the regex covers all CSI sequences.
fn strip_ansi(line: &str) -> String {
    static ANSI_RE: OnceLock<Regex> = OnceLock::new();
    let re = ANSI_RE.get_or_init(|| Regex::new("\x1b\\[[0-9;]*[a-zA-Z]").unwrap());
    re.replace_all(line, "").to_string()
}

/// Map a CopySpeech engine id to `(script_filename, canonical_engine)` under
/// `scripts/`. Primary engines (`uv`, `kale`, `tiny-voca`) live in
/// `install-engine.*`; secondary engines live in `install-extra-engines.*`.
fn installer_target_for(engine: &str) -> Result<(&'static str, &'static str), String> {
    let canonical = match engine {
        "uv" => "uv",
        "kale" => "kale",
        "tiny-voca" => "tiny-voca",
        "kitten" | "kittentts" | "kitten-tts" => "kitten",
        "qwen" | "qwen3" | "qwen3-tts" => "qwen",
        "piper" => "piper",
        "kokoro" | "kokoro-tts" => "kokoro",
        "pocket" | "pocket-tts" => "pocket",
        "tontaube-flash" => "tontaube-flash",
        "neutts" => "neutts",
        other => return Err(format!("unknown engine installer: {other}")),
    };
    let primary = matches!(canonical, "uv" | "kale" | "tiny-voca");
    #[cfg(target_os = "windows")]
    let script = if primary {
        "install-engine.ps1"
    } else {
        "install-extra-engines.ps1"
    };
    #[cfg(not(target_os = "windows"))]
    let script = if primary {
        "install-engine.sh"
    } else {
        "install-extra-engines.sh"
    };
    Ok((script, canonical))
}

/// Resolve `scripts/<name>` from the bundled resource dir (packaged), the repo
/// (dev), or exe-relative fallbacks. Returns the first existing path.
fn resolve_script(app: &tauri::AppHandle, filename: &str) -> Result<PathBuf, String> {
    use tauri::Manager;

    let mut candidates: Vec<PathBuf> = Vec::new();

    // Packaged: tauri.conf.json maps ../scripts/** into <resources>/scripts/.
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("scripts").join(filename));
    }

    // Dev: <repo>/scripts — CARGO_MANIFEST_DIR points at src-tauri.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.join("..").join("scripts").join(filename));

    // Older/alternate bundle layouts: alongside the exe, or one dir up.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("scripts").join(filename));
            candidates.push(exe_dir.join("..").join("scripts").join(filename));
        }
    }

    candidates
        .into_iter()
        .find(|p| p.exists())
        .ok_or_else(|| format!("installer script not found: {filename}"))
        // tauri's resource_dir() is built from a canonicalized exe path, and
        // on Windows std::fs::canonicalize returns \\?\ verbatim paths.
        // PowerShell cannot dot-source or Join-Path those, and $PSScriptRoot
        // inherits the prefix, so strip it once here - every installer, dev
        // and packaged, gets a clean script path.
        .map(|p| {
            let display = p.display().to_string();
            PathBuf::from(display.strip_prefix(r"\\?\").unwrap_or(&display))
        })
}

/// Quiet stretch after which a running installer counts as stalled. Downloads
/// print nothing while they run, so this must outlast the slowest silent step:
/// the installers bound each download at 15 minutes (`$downloadTimeoutSec`).
const INSTALL_IDLE_TIMEOUT: Duration = Duration::from_secs(20 * 60);

/// Hard cap on one installer run, whatever it prints.
const INSTALL_MAX_RUNTIME: Duration = Duration::from_secs(2 * 60 * 60);

/// How long output is still read after the installer exits. A process the
/// installer started can keep the pipes open, so the run must not wait for EOF.
const EXIT_DRAIN_GRACE: Duration = Duration::from_secs(2);

/// How often the supervisor checks the child and the clock.
const SUPERVISOR_POLL: Duration = Duration::from_millis(200);

/// Time limits for one streamed run. Production uses the install constants;
/// tests pass short values.
#[derive(Clone, Copy)]
struct RunLimits {
    idle: Duration,
    max: Duration,
}

impl RunLimits {
    const INSTALL: RunLimits = RunLimits {
        idle: INSTALL_IDLE_TIMEOUT,
        max: INSTALL_MAX_RUNTIME,
    };
}

/// Spawn one installer child with piped stdio and start a reader thread per
/// stream. Lines from both streams arrive on the returned channel; the channel
/// disconnects once both streams reach EOF.
fn spawn_child(
    mut cmd: Command,
) -> Result<(std::process::Child, std::sync::mpsc::Receiver<String>), String> {
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch script: {e}"))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");

    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let tx_err = tx.clone();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stderr)
            .lines()
            .map_while(Result::ok)
        {
            if tx_err.send(line).is_err() {
                break;
            }
        }
    });
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout)
            .lines()
            .map_while(Result::ok)
        {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    Ok((child, rx))
}

/// Forward lines until the grace window closes or every reader hangs up.
fn drain_output(
    lines: &std::sync::mpsc::Receiver<String>,
    grace: Duration,
    on_line: &mut dyn FnMut(String),
) {
    let deadline = Instant::now() + grace;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match lines.recv_timeout(left) {
            Ok(line) => on_line(line),
            Err(_) => return,
        }
    }
}

/// Kill an installer and everything it started. On Windows `Child::kill` only
/// stops the PowerShell host, and the uv and Python processes under it keep
/// the output pipes open.
fn kill_tree(child: &mut std::process::Child) {
    #[cfg(target_os = "windows")]
    taskkill_tree(child.id());
    let _ = child.kill();
}

/// End `pid` and every process it started (`taskkill /T /F`).
#[cfg(target_os = "windows")]
fn taskkill_tree(pid: u32) {
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Human text for a time limit: "45 s" under a minute, "20 minutes" otherwise.
fn describe_span(span: Duration) -> String {
    let secs = span.as_secs();
    if secs < 60 {
        format!("{secs} s")
    } else {
        format!("{} minutes", secs / 60)
    }
}

/// Drive one child to a terminal verdict and return its exit code.
///
/// Completion comes from the child's exit, never from pipe EOF alone: EOF only
/// arrives once every process holding the pipes exits, which a stuck download
/// or a leftover uv/Python child prevents. A child that stays silent past
/// `limits.idle`, or runs past `limits.max`, is killed with its tree. That
/// returns `None` and a `[ERROR]` line, so the caller always gets a result.
fn supervise(
    child: &mut std::process::Child,
    lines: &std::sync::mpsc::Receiver<String>,
    limits: RunLimits,
    on_line: &mut dyn FnMut(String),
) -> Option<i32> {
    let start = Instant::now();
    let mut last_output = start;
    loop {
        match lines.recv_timeout(SUPERVISOR_POLL) {
            Ok(line) => {
                last_output = Instant::now();
                on_line(line);
            }
            Err(RecvTimeoutError::Timeout) => {}
            // Both readers finished; keep polling for the exit code.
            Err(RecvTimeoutError::Disconnected) => std::thread::sleep(SUPERVISOR_POLL),
        }

        match child.try_wait() {
            Ok(Some(status)) => {
                drain_output(lines, EXIT_DRAIN_GRACE, on_line);
                return status.code();
            }
            Ok(None) => {}
            Err(e) => {
                on_line(format!(
                    "[ERROR] install: could not poll the installer: {e}"
                ));
                kill_tree(child);
                return None;
            }
        }

        let now = Instant::now();
        let reason = if now.duration_since(last_output) >= limits.idle {
            Some(format!("no output for {}", describe_span(limits.idle)))
        } else if now.duration_since(start) >= limits.max {
            Some(format!("still running after {}", describe_span(limits.max)))
        } else {
            None
        };
        if let Some(reason) = reason {
            on_line(format!(
                "[ERROR] install stopped: {reason}. The installer was killed; retry the install."
            ));
            kill_tree(child);
            let _ = child.wait();
            drain_output(lines, EXIT_DRAIN_GRACE, on_line);
            return None;
        }
    }
}

/// Spawn an installer or uninstaller and stream its output as
/// `install-progress` events tagged with `engine`. Shared by install and
/// uninstall so both drive the same frontend log/progress pipeline.
///
/// Returns as soon as the child is spawned. A supervisor thread then emits
/// the terminal event (`done: true`) with the exit code, or with `None` when
/// the run stalled and was killed. For `uv`, that thread also refreshes this process's PATH before it emits the event.
/// `on_exit` gets the same exit code first, so it runs before the terminal event.
fn spawn_streamed(
    app: tauri::AppHandle,
    engine: String,
    script_path: &PathBuf,
    extra_args: &[String],
    on_exit: impl FnOnce(Option<i32>) + Send + 'static,
) -> Result<(), String> {
    let mut cmd = shell_command(script_path);
    cmd.args(extra_args);
    // stdin is closed, so any Read-Host would hang. The shared installer lib
    // checks this and takes the default for every prompt.
    cmd.env("COPYSPEECH_NONINTERACTIVE", "1");

    let (mut child, lines) = spawn_child(cmd)?;
    std::thread::spawn(move || {
        let exit_code = supervise(&mut child, &lines, RunLimits::INSTALL, &mut |line| {
            let _ = app.emit(
                "install-progress",
                InstallProgress {
                    engine: engine.clone(),
                    line: Some(strip_ansi(&line)),
                    done: false,
                    exit_code: None,
                },
            );
        });
        if engine == "uv" {
            augment_path_for_local_engines();
        }
        on_exit(exit_code);
        let _ = app.emit(
            "install-progress",
            InstallProgress {
                engine,
                line: None,
                done: true,
                exit_code,
            },
        );
    });

    Ok(())
}

/// Read newly appended complete lines from `log_path` into `on_line`.
/// When `flush_partial` is true, any trailing non-empty text without `\n` is
/// also emitted.
#[cfg(any(target_os = "windows", test))]
fn tail_log_file(
    log_path: &Path,
    offset: &mut u64,
    partial: &mut String,
    flush_partial: bool,
    on_line: &mut dyn FnMut(String),
) {
    if let Ok(mut file) = std::fs::File::open(log_path) {
        if file.seek(SeekFrom::Start(*offset)).is_ok() {
            let mut buf = Vec::new();
            if let Ok(n) = file.read_to_end(&mut buf) {
                if n > 0 {
                    *offset += n as u64;
                    partial.push_str(&String::from_utf8_lossy(&buf));
                    while let Some(pos) = partial.find('\n') {
                        let line = partial[..pos].trim_end_matches('\r').to_string();
                        partial.drain(..=pos);
                        if !line.is_empty() {
                            on_line(line);
                        }
                    }
                }
            }
        }
    }
    if flush_partial {
        let rest = partial.trim_end_matches(['\r', '\n']).to_string();
        partial.clear();
        if !rest.is_empty() {
            on_line(rest);
        }
    }
}

/// Prefix of the line the installer writes to its `-LogFile` once its work
/// ends, before any pause: `[EXIT] <code>`. See `Write-InstallExitMarker`.
#[cfg(target_os = "windows")]
const EXIT_MARKER_PREFIX: &str = "[EXIT] ";

/// The exit code on an `[EXIT] <code>` line, or None for any other line.
#[cfg(target_os = "windows")]
fn exit_code_from_marker(line: &str) -> Option<i32> {
    line.trim()
        .strip_prefix(EXIT_MARKER_PREFIX)?
        .trim()
        .parse()
        .ok()
}

/// `tail_log_file` for a console run. Forwards every line except the exit
/// marker, and returns the exit code of the first marker it read.
#[cfg(target_os = "windows")]
fn tail_console_log(
    log_path: &Path,
    offset: &mut u64,
    partial: &mut String,
    flush_partial: bool,
    on_line: &mut dyn FnMut(String),
) -> Option<i32> {
    let mut marker = None;
    tail_log_file(
        log_path,
        offset,
        partial,
        flush_partial,
        &mut |line| match exit_code_from_marker(&line) {
            Some(code) => {
                if marker.is_none() {
                    marker = Some(code);
                }
            }
            None => on_line(line),
        },
    );
    marker
}

/// Quote one argument for a Windows command line, so paths with spaces survive.
#[cfg(target_os = "windows")]
fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '"')) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(backslashes * 2));
    out.push('"');
    out
}

/// A process started with `CreateProcessW`. It owns the process handle and
/// closes it on drop.
#[cfg(target_os = "windows")]
struct ConsoleProcess {
    pid: u32,
    handle: HANDLE,
}

#[cfg(target_os = "windows")]
impl ConsoleProcess {
    /// Start `command_line` with `creation_flags`, this process's environment,
    /// and `extra_env`. An extra variable replaces an inherited one of the same name.
    ///
    /// Handles are not inherited. `std::process::Command` passes this process's
    /// std handles to the child. An app without a console has none to give, so
    /// the child's stdin and stdout are redirected to nothing and its window
    /// stays blank. With inheritance off and CREATE_NEW_CONSOLE, the child gets
    /// its own console handles.
    fn start(
        command_line: &str,
        extra_env: &[(&str, &str)],
        creation_flags: u32,
    ) -> Result<Self, String> {
        use std::os::windows::ffi::OsStrExt;

        let mut command: Vec<u16> = command_line
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        let mut block: Vec<u16> = Vec::new();
        for (key, value) in std::env::vars_os().filter(|(key, _)| {
            !extra_env
                .iter()
                .any(|(name, _)| key.to_string_lossy().eq_ignore_ascii_case(name))
        }) {
            block.extend(key.encode_wide());
            block.push(u16::from(b'='));
            block.extend(value.encode_wide());
            block.push(0);
        }
        for (key, value) in extra_env {
            block.extend(std::ffi::OsStr::new(key).encode_wide());
            block.push(u16::from(b'='));
            block.extend(std::ffi::OsStr::new(value).encode_wide());
            block.push(0);
        }
        block.push(0);

        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut info = PROCESS_INFORMATION::default();
        // SAFETY: `command` and `block` are NUL-terminated UTF-16 buffers that
        // live across the call. `startup` and `info` are valid for the call.
        unsafe {
            CreateProcessW(
                PCWSTR::null(),
                PWSTR(command.as_mut_ptr()),
                None,
                None,
                false,
                PROCESS_CREATION_FLAGS(creation_flags) | CREATE_UNICODE_ENVIRONMENT,
                Some(block.as_ptr().cast()),
                PCWSTR::null(),
                &startup,
                &mut info,
            )
        }
        .map_err(|e| e.to_string())?;
        // SAFETY: the thread handle is not used, so close it now.
        unsafe {
            let _ = CloseHandle(info.hThread);
        }
        Ok(Self {
            pid: info.dwProcessId,
            handle: info.hProcess,
        })
    }

    /// The exit code once the process has exited, or None while it runs.
    fn exit_code(&self) -> Option<i32> {
        // SAFETY: `handle` stays valid until `drop`.
        if unsafe { WaitForSingleObject(self.handle, 0) } != WAIT_OBJECT_0 {
            return None;
        }
        let mut code = 0u32;
        // SAFETY: `handle` is valid, and `code` is a valid out-pointer.
        unsafe { GetExitCodeProcess(self.handle, &mut code) }.ok()?;
        Some(code as i32)
    }

    /// Kill the process and everything it started, then wait briefly for exit.
    fn kill_tree(&self) {
        taskkill_tree(self.pid);
        // SAFETY: `handle` stays valid until `drop`.
        unsafe {
            WaitForSingleObject(self.handle, 5_000);
        }
    }
}

// SAFETY: a process handle may be used from any thread. The wrapper has one
// owner at a time, moved into the supervisor thread, so it is never shared.
#[cfg(target_os = "windows")]
unsafe impl Send for ConsoleProcess {}

#[cfg(target_os = "windows")]
impl Drop for ConsoleProcess {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreateProcessW and is closed once here.
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

/// Follow an installer that runs in its own console window.
///
/// The installer writes `[EXIT] <code>` to its log once its work ends, then
/// waits for a key press. The window stays open after that line, so the run
/// settles on the line, not on process exit. Before the line, a run that
/// reaches `max` is killed. A process that exits without the line (a crash, or
/// the window closed early) reports its own exit code.
///
/// Returns the installer's exit code, or None when the run was killed or
/// polling failed. Output lines go to `on_line`; the exit line does not.
#[cfg(target_os = "windows")]
fn supervise_console(
    process: &ConsoleProcess,
    log_path: &Path,
    max: Duration,
    on_line: &mut dyn FnMut(String),
) -> Option<i32> {
    let start = Instant::now();
    let mut offset = 0u64;
    let mut partial = String::new();
    loop {
        if let Some(code) = tail_console_log(log_path, &mut offset, &mut partial, false, on_line) {
            return Some(code);
        }
        if let Some(code) = process.exit_code() {
            let marker = tail_console_log(log_path, &mut offset, &mut partial, true, on_line);
            return marker.or(Some(code));
        }
        // No idle limit here: uv and Hugging Face progress bars write only to
        // the console, so the log cannot show that a quiet download is alive.
        if start.elapsed() >= max {
            on_line(format!(
                "[ERROR] install stopped: still running after {}. The installer was killed; retry the install.",
                describe_span(max)
            ));
            process.kill_tree();
            return None;
        }
        std::thread::sleep(SUPERVISOR_POLL);
    }
}

/// Environment for an installer in a console window. `COPYSPEECH_PAUSE_ON_EXIT`
/// keeps the window open for a key press after the work ends.
#[cfg(target_os = "windows")]
const CONSOLE_INSTALLER_ENV: [(&str, &str); 2] = [
    ("COPYSPEECH_NONINTERACTIVE", "1"),
    ("COPYSPEECH_PAUSE_ON_EXIT", "1"),
];

/// The command line that runs `script_path` with `extra_args` in a console
/// window, paused at exit and logging to `log_path`.
#[cfg(target_os = "windows")]
fn console_command_line(
    shell: &str,
    script_path: &Path,
    extra_args: &[String],
    log_path: &Path,
) -> String {
    let mut line = format!(
        "{shell} -ExecutionPolicy Bypass -NoProfile -File {}",
        quote_windows_arg(&script_path.display().to_string())
    );
    for arg in extra_args {
        line.push(' ');
        line.push_str(&quote_windows_arg(arg));
    }
    line.push_str(&format!(
        " -PauseOnExit -LogFile {}",
        quote_windows_arg(&log_path.display().to_string())
    ));
    line
}

/// Launch a Windows installer in a visible external console window with a pause
/// at exit. `supervise_console` tails its `-LogFile` into `install-progress`
/// events and settles the run on the installer's `[EXIT]` line.
#[cfg(target_os = "windows")]
fn spawn_external_console(
    app: tauri::AppHandle,
    engine: String,
    script_path: &PathBuf,
    extra_args: &[String],
    on_exit: impl FnOnce(Option<i32>) + Send + 'static,
) -> Result<(), String> {
    static NEXT_LOG_ID: AtomicU64 = AtomicU64::new(0);
    let log_id = NEXT_LOG_ID.fetch_add(1, Ordering::Relaxed);
    let log_path = std::env::temp_dir().join(format!(
        "copyspeech-install-{}-{log_id}.log",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&log_path);

    let command_line = console_command_line(which_shell(), script_path, extra_args, &log_path);
    let process = ConsoleProcess::start(&command_line, &CONSOLE_INSTALLER_ENV, CREATE_NEW_CONSOLE)
        .map_err(|e| format!("Failed to launch external installer console: {e}"))?;

    std::thread::spawn(move || {
        let mut emit_line = |line: String| {
            let _ = app.emit(
                "install-progress",
                InstallProgress {
                    engine: engine.clone(),
                    line: Some(strip_ansi(&line)),
                    done: false,
                    exit_code: None,
                },
            );
        };

        let exit_code = supervise_console(&process, &log_path, INSTALL_MAX_RUNTIME, &mut emit_line);
        let _ = std::fs::remove_file(&log_path);
        // Any install can bootstrap uv on fresh Windows 11, so refresh PATH unconditionally.
        augment_path_for_local_engines();
        on_exit(exit_code);
        let _ = app.emit(
            "install-progress",
            InstallProgress {
                engine,
                line: None,
                done: true,
                exit_code,
            },
        );
    });

    Ok(())
}

/// The platform's command to run an installer script: PowerShell on Windows,
/// bash elsewhere.
#[cfg(target_os = "windows")]
fn shell_command(script_path: &PathBuf) -> Command {
    let mut cmd = Command::new(which_shell());
    cmd.args([
        "-ExecutionPolicy",
        "Bypass",
        "-NoProfile",
        "-NonInteractive",
        "-File",
        &script_path.display().to_string(),
    ]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// The platform's command to run an installer script: PowerShell on Windows,
/// bash elsewhere.
#[cfg(not(target_os = "windows"))]
fn shell_command(script_path: &PathBuf) -> Command {
    let mut cmd = Command::new("bash");
    cmd.arg(script_path.display().to_string());
    cmd
}

/// Launch an engine installer by id. On Windows this opens a visible external
/// console window with a pause at the end while tailing progress events; on
/// Linux/macOS it streams stdout/stderr directly. Returns where the output shows.
#[tauri::command]
pub fn install_engine(
    app: tauri::AppHandle,
    engine: String,
    voice: Option<Vec<String>>,
    cuda: bool,
) -> Result<InstallOutput, String> {
    let (filename, canonical) = installer_target_for(&engine)?;
    let script_path = resolve_script(&app, filename)?;
    log::info!(
        "Launching installer for '{engine}' ({canonical}): {}",
        script_path.display()
    );

    let args = installer_args(canonical, voice.as_deref(), cuda);
    let hook_app = app.clone();
    let on_exit = move |exit_code| note_install_finished(&hook_app, canonical, exit_code);

    #[cfg(target_os = "windows")]
    {
        spawn_external_console(app, engine, &script_path, &args, on_exit)?;
        Ok(InstallOutput::Console)
    }
    #[cfg(not(target_os = "windows"))]
    {
        spawn_streamed(app, engine, &script_path, &args, on_exit)?;
        Ok(InstallOutput::Streamed)
    }
}

/// Runs when an installer run ends. A successful install clears the engine's
/// unsupported verdict and prewarms the active engine. Without this, a prewarm
/// that ran before the install would disable the daemon for the whole session.
fn note_install_finished(app: &tauri::AppHandle, engine: &str, exit_code: Option<i32>) {
    if exit_code != Some(0) {
        return;
    }
    crate::tts::local_daemon::clear_unsupported(engine);
    if let Some(config) = app.try_state::<std::sync::Mutex<crate::config::AppConfig>>() {
        // Clone under the lock. The prewarm must not run while the config is held.
        let tts = config.lock().unwrap_or_else(|p| p.into_inner()).tts.clone();
        crate::commands::spawn_background_prewarm(tts);
    }
}

/// PowerShell wants `-Engine <id> [-Voices a,b] [-Cuda]`. Bash wants
/// `--engine <id> [--voices a b] [--cuda]`.
fn installer_args(canonical_engine: &str, voices: Option<&[String]>, cuda: bool) -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        let mut args = vec!["-Engine".into(), canonical_engine.into()];
        if let Some(voices) = voices {
            if !voices.is_empty() {
                args.push("-Voices".into());
                args.push(voices.join(","));
            }
        }
        if cuda {
            args.push("-Cuda".into());
        }
        args
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut args = vec!["--engine".into(), canonical_engine.into()];
        if let Some(voices) = voices {
            if !voices.is_empty() {
                args.push("--voices".to_string());
                args.extend(voices.iter().cloned());
            }
        }
        if cuda {
            args.push("--cuda".into());
        }
        args
    }
}

/// Uninstall a local engine, streaming progress as `install-progress` events on
/// the same channel as `install_engine` (so the dialog renders both verbatim).
///
/// uv is refused: it is a shared prerequisite for every other local engine, and
/// removing it silently would break them all.
#[tauri::command]
pub fn uninstall_engine(app: tauri::AppHandle, engine: String) -> Result<(), String> {
    let name = canonical_engine(&engine)
        .ok_or_else(|| format!("unknown engine to uninstall: {engine}"))?;
    if name == "uv" {
        return Err(
            "uv is shared by every local engine and cannot be removed from CopySpeech.".into(),
        );
    }
    let uninstaller_script = uninstaller_script_for();
    let script_path = resolve_script(&app, uninstaller_script)?;
    log::info!(
        "Launching streamed uninstaller for '{name}': {}",
        script_path.display()
    );
    let args = vec!["--engine".to_string(), name.to_string()];
    // Tag events with the id the caller used so its dialog state matches.
    spawn_streamed(app, engine, &script_path, &args, |_| {})
}

/// The uninstaller twin for this platform: `uninstall-engine.ps1` on Windows,
/// `uninstall-engine.sh` on Linux.
fn uninstaller_script_for() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "uninstall-engine.ps1"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "uninstall-engine.sh"
    }
}

/// Normalize the aliases the frontend may send into the canonical engine id
/// used by the uninstaller and the status probe.
fn canonical_engine(engine: &str) -> Option<&'static str> {
    match engine {
        "uv" => Some("uv"),
        "kitten" | "kittentts" | "kitten-tts" => Some("kitten"),
        "qwen" | "qwen3" | "qwen3-tts" => Some("qwen"),
        "piper" => Some("piper"),
        "kokoro" | "kokoro-tts" => Some("kokoro"),
        "tiny-voca" => Some("tiny-voca"),
        "kale" => Some("kale"),
        "tontaube-flash" => Some("tontaube-flash"),
        "neutts" => Some("neutts"),
        "edge" | "edge-tts" => Some("edge"),
        "pocket" | "pocket-tts" => Some("pocket"),
        _ => None,
    }
}

/// Resolve the shell: pwsh if available, else Windows PowerShell.
#[cfg(target_os = "windows")]
fn which_shell() -> &'static str {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    if Command::new("pwsh.exe")
        .arg("--version")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .is_ok()
    {
        "pwsh.exe"
    } else {
        "powershell.exe"
    }
}

/// `~/.local/share` on Linux, `%LOCALAPPDATA%` on Windows — `dirs` resolves
/// both to the platform's user-local data root, so one code path serves
/// `~/.local/share/CopySpeech/engines/<engine>` and
/// `%LOCALAPPDATA%\CopySpeech\engines\<engine>` alike.
fn engine_dir(name: &str) -> Option<PathBuf> {
    Some(
        dirs::data_local_dir()?
            .join(crate::paths::APP_DIR)
            .join("engines")
            .join(name),
    )
}

/// Voice ids the installer recorded in `<engine_dir>/manifest.json`. Empty when
/// the engine is not installed or has no voice concept.
fn manifest_voices(name: &str) -> Vec<String> {
    let Some(path) = engine_dir(name).map(|d| d.join("manifest.json")) else {
        return Vec::new();
    };
    let Ok(content) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    #[derive(serde::Deserialize)]
    struct Manifest {
        voices_installed: Vec<String>,
    }
    serde_json::from_str::<Manifest>(&content)
        .map(|m| m.voices_installed)
        .unwrap_or_default()
}

/// Where uv can be installed, in the order the app checks. Keep in step with
/// the install scripts: `scripts/lib/copyspeech-engine-install.sh` and
/// `scripts/lib/copyspeech-engine-install.ps1`.
/// The tests in `install_tests.rs` fail when a script lacks one of these folders.
#[cfg(target_os = "windows")]
fn uv_candidates_in(home: Option<&Path>, local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = home {
        out.push(home.join(".local").join("bin").join("uv.exe"));
        out.push(home.join("scoop").join("shims").join("uv.exe"));
    }
    if let Some(local) = local_app_data {
        out.push(
            local
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("uv.exe"),
        );
        out.push(local.join("Programs").join("uv").join("uv.exe"));
    }
    out
}

#[cfg(target_os = "macos")]
fn uv_candidates_in(home: Option<&Path>, _local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = home {
        out.push(home.join(".local").join("bin").join("uv"));
        out.push(home.join(".cargo").join("bin").join("uv"));
    }
    out.push(PathBuf::from("/usr/local/bin/uv"));
    out.push(PathBuf::from("/opt/homebrew/bin/uv"));
    out
}

#[cfg(target_os = "linux")]
fn uv_candidates_in(home: Option<&Path>, _local_app_data: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = home {
        out.push(home.join(".local").join("bin").join("uv"));
        out.push(home.join(".cargo").join("bin").join("uv"));
    }
    out.push(PathBuf::from("/usr/local/bin/uv"));
    out.push(PathBuf::from("/usr/bin/uv"));
    out
}

/// The real home and LOCALAPPDATA (plus optional SCOOP root), read at call time.
fn uv_candidates() -> Vec<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut out = uv_candidates_in(home.as_deref(), local.as_deref());
    #[cfg(target_os = "windows")]
    if let Some(scoop) = std::env::var_os("SCOOP") {
        let custom = PathBuf::from(scoop).join("shims").join("uv.exe");
        if !out.contains(&custom) {
            out.push(custom);
        }
    }
    out
}

/// First candidate that is a file. Never runs uv and never reads PATH.
fn find_uv_in(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|p| p.is_file()).cloned()
}

/// Where uv is installed right now, or None. Checks the known folders first,
/// then each PATH folder, so Scoop shims and other installs are found too.
/// File checks only: never runs uv, `where`, or `which`.
fn find_uv() -> Option<PathBuf> {
    find_uv_in(&uv_candidates()).or_else(|| find_uv_on_path(&std::env::var_os("PATH")?))
}

/// The first `uv` file in a PATH-style list of folders.
fn find_uv_on_path(path: &std::ffi::OsStr) -> Option<PathBuf> {
    let name = if cfg!(windows) { "uv.exe" } else { "uv" };
    std::env::split_paths(path)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// Prepend the folders that hold uv to this process's PATH, when they exist and
/// are not already on it. Runs at startup and after an in-app uv install (see
/// `spawn_streamed`), so later probes and synthesis subprocesses see uv.
pub fn augment_path_for_local_engines() {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut paths: Vec<PathBuf> = std::env::split_paths(&current).collect();
    let mut added = false;
    for dir in uv_candidates().iter().filter_map(|c| c.parent()) {
        let dir = dir.to_path_buf();
        if dir.is_dir() && !paths.contains(&dir) {
            log::debug!("Adding to PATH for local engines: {}", dir.display());
            paths.insert(0, dir);
            added = true;
        }
    }
    if added {
        if let Ok(joined) = std::env::join_paths(paths) {
            std::env::set_var("PATH", joined);
        }
    }
}

/// Is `bin` resolvable on PATH?
fn on_path(bin: &str) -> bool {
    #[cfg(target_os = "windows")]
    let out = {
        let mut c = Command::new("where");
        c.arg(bin).creation_flags(CREATE_NO_WINDOW).output()
    };
    #[cfg(not(target_os = "windows"))]
    let out = Command::new("which").arg(bin).output();
    out.map(|o| o.status.success()).unwrap_or(false)
}

/// What the frontend needs to decide between Install, Reinstall, and Uninstall.
#[derive(Clone, Serialize)]
pub struct EngineStatus {
    /// The engine is usable right now (binary present and/or models on disk).
    installed: bool,
    /// Voice ids recorded by the installer; empty for engines without one.
    voices: Vec<String>,
}

/// Runtime verdict for the engines page: is the engine installed, and when it
/// last ran, did it execute on CPU or CUDA?
#[derive(Clone, Serialize)]
pub struct EngineRuntimeStatus {
    installed: bool,
    /// "cpu" | "cuda" — resolved from the newest `providers:` line in the app
    /// log. `None` when the engine never ran (no line yet).
    provider: Option<String>,
}

/// Which wrapper family wrote a `providers:` line.
///
/// The daemon forwards wrapper stderr as `[local-daemon] <line>` with no engine
/// name, so a line can only be attributed by the provider names it carries.
/// Tontaube writes its own names (`TontaubeCPU` / `TontaubeCUDA`), so its lines
/// are attributable. The ONNX wrappers (kokoro, kitten, piper, tiny-voca, kale)
/// all print the same `*ExecutionProvider` names, so they cannot be told apart
/// from each other; they share one family.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ProviderFamily {
    Onnx,
    Tontaube,
}

/// Provider family whose log lines `engine` can honestly read, or `None` when
/// the engine writes no attributable `providers:` line.
fn provider_family(engine: &str) -> Option<ProviderFamily> {
    match engine {
        "kokoro" | "kitten" => Some(ProviderFamily::Onnx),
        "tontaube-flash" => Some(ProviderFamily::Tontaube),
        _ => None,
    }
}

/// Parse the provider verdict of `family` from a daemon log line.
///
/// Only the wrapper's own `providers: [...]` line counts. ONNX also prints
/// `Available providers: [...]` warnings through the same prefix; those list
/// every installed provider and would fake a CUDA verdict.
/// E.g. `providers: ['CPUExecutionProvider']` -> "cpu";
/// `providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']` -> "cuda";
/// `providers: ['TontaubeCUDA']` -> "cuda" (Tontaube family only).
fn provider_verdict(line: &str, family: ProviderFamily) -> Option<String> {
    let (_, text) = line.split_once("[local-daemon] ")?;
    let list = text.trim().strip_prefix("providers: [")?.to_lowercase();
    let (cuda, cpu) = match family {
        ProviderFamily::Onnx => ("cudaexecutionprovider", "cpuexecutionprovider"),
        ProviderFamily::Tontaube => ("tontaubecuda", "tontaubecpu"),
    };
    if list.contains(cuda) {
        Some("cuda".into())
    } else if list.contains(cpu) {
        Some("cpu".into())
    } else {
        None
    }
}

/// Newest `family` verdict in `content` (the app log text). Lines from other
/// families are skipped, so a Tontaube run never changes an ONNX verdict and
/// the reverse.
fn latest_provider_in(content: &str, family: ProviderFamily) -> Option<String> {
    content
        .lines()
        .filter_map(|l| provider_verdict(l, family))
        .next_back()
}

/// Read the current app log (rotated `.log.gz` siblings would need gunzip —
/// the current file suffices, a provider verdict older than it is stale
/// anyway) and return the newest CPU/CUDA verdict for `family`.
fn latest_provider_from_logs(dir: &std::path::Path, family: ProviderFamily) -> Option<String> {
    let current = dir.join("app_rCURRENT.log");
    let content = std::fs::read_to_string(&current).ok()?;
    latest_provider_in(&content, family)
}

/// Engines-page runtime status for one local engine. Cheap: one
/// `engine_status`-style disk probe + one log-file read.
#[tauri::command]
pub fn engine_runtime_status(engine: String) -> Result<EngineRuntimeStatus, String> {
    let name = canonical_engine(&engine).ok_or_else(|| format!("unknown engine: {engine}"))?;

    let installed = engine_status(engine.clone())?.installed;
    // ONNX engines and Tontaube report their provider via the daemon stderr
    // `providers:` line. Torch-based engines (qwen, pocket) have no such
    // line — the verdict stays None there (CUDA proof for them is the
    // allocator log).
    let provider = provider_family(name)
        .filter(|_| installed)
        .and_then(|family| latest_provider_from_logs(&crate::logging::logs_dir(), family));

    Ok(EngineRuntimeStatus {
        installed,
        provider,
    })
}

/// Probe whether a local engine is actually installed.
///
/// Each engine is checked the way it is *used*, not the way it was installed —
/// a manifest alone is not proof, so kokoro also requires its model files and
/// the uv-tool engines require their binary on PATH.
#[tauri::command]
pub fn engine_status(engine: String) -> Result<EngineStatus, String> {
    let name = canonical_engine(&engine).ok_or_else(|| format!("unknown engine: {engine}"))?;

    let installed = match name {
        "uv" => find_uv().is_some(),
        // uv projects: the installer writes the manifest last, so its presence
        // means the package install and wrapper copy both succeeded.
        "kitten" | "qwen" | "piper" | "pocket" | "tiny-voca" | "kale" | "tontaube-flash"
        | "neutts" => engine_dir(name)
            .map(|d| d.join("manifest.json").exists() && d.join("pyproject.toml").exists())
            .unwrap_or(false),
        // Kokoro refuses to synthesize without these two model files, which the
        // installer prepares separately from the package. The old audio-only
        // ONNX does not satisfy the native-caption wrapper's requirements.
        "kokoro" => engine_dir("kokoro")
            .map(|d| {
                d.join("manifest.json").exists()
                    && d.join("models").join("kokoro-v1.0-duration.onnx").exists()
                    && d.join("models").join("voices-v1.0.bin").exists()
            })
            .unwrap_or(false),
        "edge" => on_path("edge-tts"),
        _ => false,
    };

    Ok(EngineStatus {
        installed,
        voices: if installed {
            manifest_voices(name)
        } else {
            Vec::new()
        },
    })
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "windows")]
    use super::{
        console_command_line, exit_code_from_marker, quote_windows_arg, supervise_console,
        which_shell, ConsoleProcess, CONSOLE_INSTALLER_ENV, CREATE_NEW_CONSOLE, CREATE_NO_WINDOW,
    };
    use super::{
        installer_args, installer_target_for, latest_provider_in, provider_family,
        provider_verdict, spawn_child, supervise, tail_log_file, ProviderFamily, RunLimits,
    };
    use std::path::Path;
    use std::process::Command;
    use std::time::{Duration, Instant};

    /// A child that prints nothing and outlives every test wait.
    fn silent_sleeper() -> Command {
        #[cfg(target_os = "windows")]
        {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/C", "ping -n 600 127.0.0.1 >nul"]);
            cmd
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 600"]);
            cmd
        }
    }

    fn exit_with(code: i32) -> Command {
        #[cfg(target_os = "windows")]
        {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/C", &format!("exit {code}")]);
            cmd
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", &format!("exit {code}")]);
            cmd
        }
    }

    /// The installer exits at once, but a process it started keeps the output
    /// pipes open. The run must still finish.
    fn exits_and_leaves_a_pipe_holder() -> Command {
        #[cfg(target_os = "windows")]
        {
            let mut cmd = Command::new("powershell.exe");
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Process -NoNewWindow powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep -Seconds 3'",
            ]);
            cmd
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 3 & exit 0"]);
            cmd
        }
    }

    /// Run `cmd` under `supervise` and return the exit code, the lines it
    /// emitted, and how long the run took.
    fn run_supervised(cmd: Command, limits: RunLimits) -> (Option<i32>, Vec<String>, Duration) {
        let (mut child, lines) = spawn_child(cmd).expect("spawn test child");
        let mut out = Vec::new();
        let started = Instant::now();
        let code = supervise(&mut child, &lines, limits, &mut |line| out.push(line));
        (code, out, started.elapsed())
    }

    /// An install that never completes must end with a clear error, not hang
    /// the Settings dialog. The child is killed and the run reports no exit code.
    #[test]
    fn a_silent_install_is_killed_with_a_clear_error() {
        let limits = RunLimits {
            idle: Duration::from_millis(250),
            max: Duration::from_secs(600),
        };
        let (code, out, elapsed) = run_supervised(silent_sleeper(), limits);

        assert_eq!(code, None, "a stalled run has no exit code");
        assert!(elapsed < Duration::from_secs(60), "took {elapsed:?}");
        let error = out
            .iter()
            .find(|l| l.starts_with("[ERROR] install stopped:"))
            .unwrap_or_else(|| panic!("no stop line in {out:?}"));
        assert!(error.contains("no output for"), "{error}");
    }

    /// Output that never stops still hits the hard cap on total run time.
    #[test]
    fn an_install_past_the_hard_cap_is_killed() {
        let limits = RunLimits {
            idle: Duration::from_secs(600),
            max: Duration::from_millis(250),
        };
        let (code, out, _) = run_supervised(silent_sleeper(), limits);

        assert_eq!(code, None);
        assert!(
            out.iter().any(|l| l.contains("still running after")),
            "{out:?}"
        );
    }

    #[test]
    fn a_finished_install_reports_its_exit_code_without_an_error() {
        let limits = RunLimits {
            idle: Duration::from_secs(60),
            max: Duration::from_secs(60),
        };
        let (code, out, _) = run_supervised(exit_with(3), limits);

        assert_eq!(code, Some(3));
        assert!(!out.iter().any(|l| l.starts_with("[ERROR] install stopped")));
    }

    /// Completion follows the installer's exit, not EOF on its pipes: a
    /// process the installer left behind must not hold the run open.
    #[test]
    fn a_pipe_holding_child_does_not_block_completion() {
        let limits = RunLimits {
            idle: Duration::from_secs(60),
            max: Duration::from_secs(60),
        };
        let (code, _, elapsed) = run_supervised(exits_and_leaves_a_pipe_holder(), limits);

        assert_eq!(code, Some(0));
        assert!(elapsed < Duration::from_secs(15), "took {elapsed:?}");
    }

    /// A console run's log in a fresh temp file. The caller removes it.
    #[cfg(target_os = "windows")]
    fn console_log(name: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "copyspeech-console-{}-{name}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn exit_marker_parses_only_the_exit_line() {
        assert_eq!(exit_code_from_marker("[EXIT] 0"), Some(0));
        assert_eq!(exit_code_from_marker("[EXIT] 1  "), Some(1));
        assert_eq!(
            exit_code_from_marker("[EXIT] -1073741510"),
            Some(-1073741510)
        );
        assert_eq!(exit_code_from_marker("[ERROR] [EXIT] 1"), None);
        assert_eq!(exit_code_from_marker("[EXIT] soon"), None);
        assert_eq!(exit_code_from_marker("  work finished"), None);
    }

    /// The installer pauses after writing `[EXIT]`, so its process stays alive.
    /// The run must settle on that line anyway, and the pause line must not show.
    #[cfg(target_os = "windows")]
    #[test]
    fn console_run_settles_on_the_exit_line_while_the_window_stays_open() {
        use std::io::Write;

        let log = console_log("settles");
        let process = start_hidden("cmd.exe /C \"ping -n 600 127.0.0.1 >nul\"");
        let writer_log = log.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&writer_log)
                .expect("open log");
            file.write_all(b"[STEP] engine\r\n[EXIT] 0\r\n")
                .expect("write log");
        });

        let mut out = Vec::new();
        let started = Instant::now();
        let code = supervise_console(&process, &log, Duration::from_secs(60), &mut |l| {
            out.push(l)
        });
        writer.join().expect("writer thread");

        assert_eq!(code, Some(0));
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "took {:?}",
            started.elapsed()
        );
        assert_eq!(out, vec!["[STEP] engine".to_string()]);
        assert!(
            process.exit_code().is_none(),
            "the installer should still be paused"
        );

        process.kill_tree();
        let _ = std::fs::remove_file(&log);
    }

    /// Without an exit line (a crash, or a window closed early) the process exit
    /// code is the only verdict.
    #[cfg(target_os = "windows")]
    #[test]
    fn console_run_without_an_exit_line_reports_the_process_exit_code() {
        let log = console_log("no-line");
        let process = start_hidden("cmd.exe /C \"exit 3\"");
        let mut out = Vec::new();
        let code = supervise_console(&process, &log, Duration::from_secs(60), &mut |l| {
            out.push(l)
        });
        let _ = std::fs::remove_file(&log);

        assert_eq!(code, Some(3));
        assert!(out.is_empty(), "{out:?}");
    }

    /// The hard cap kills a paused or hung run that never writes its exit line.
    #[cfg(target_os = "windows")]
    #[test]
    fn console_run_past_the_cap_is_killed() {
        let log = console_log("cap");
        let process = start_hidden("cmd.exe /C \"ping -n 600 127.0.0.1 >nul\"");
        let mut out = Vec::new();
        let started = Instant::now();
        let code = supervise_console(&process, &log, Duration::from_millis(400), &mut |l| {
            out.push(l)
        });
        let _ = std::fs::remove_file(&log);

        assert_eq!(code, None);
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "took {:?}",
            started.elapsed()
        );
        assert!(
            out.iter()
                .any(|l| l.starts_with("[ERROR] install stopped: still running after")),
            "{out:?}"
        );
        assert!(process.exit_code().is_some(), "the run was killed");
    }

    /// A supervised test process. It runs with no console window.
    #[cfg(target_os = "windows")]
    fn start_hidden(command_line: &str) -> ConsoleProcess {
        ConsoleProcess::start(command_line, &[], CREATE_NO_WINDOW).expect("start test process")
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_arguments_are_quoted_only_when_needed() {
        assert_eq!(quote_windows_arg("-PauseOnExit"), "-PauseOnExit");
        assert_eq!(
            quote_windows_arg(r"C:\Program Files\x.ps1"),
            r#""C:\Program Files\x.ps1""#
        );
        assert_eq!(quote_windows_arg(r#"a"b"#), r#""a\"b""#);
        assert_eq!(
            quote_windows_arg(r"C:\dir with space\"),
            r#""C:\dir with space\\""#
        );
        assert_eq!(quote_windows_arg(""), "\"\"");
    }

    /// The extra variables reach the child, so the installer sees the app's flags.
    #[cfg(target_os = "windows")]
    #[test]
    fn started_process_gets_the_extra_environment() {
        let process = ConsoleProcess::start(
            "cmd.exe /C \"exit %COPYSPEECH_PROBE%\"",
            &[("COPYSPEECH_PROBE", "42")],
            CREATE_NO_WINDOW,
        )
        .expect("start test process");
        let deadline = Instant::now() + Duration::from_secs(20);
        let code = loop {
            if let Some(code) = process.exit_code() {
                break Some(code);
            }
            if Instant::now() > deadline {
                break None;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(code, Some(42));
    }

    /// Text on the first rows of a console window, read from its screen buffer.
    #[cfg(target_os = "windows")]
    fn console_screen_lines(pid: u32) -> Vec<String> {
        use windows::core::w;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        use windows::Win32::System::Console::{
            AttachConsole, FreeConsole, GetConsoleScreenBufferInfo, ReadConsoleOutputCharacterW,
            CONSOLE_SCREEN_BUFFER_INFO, COORD,
        };

        // SAFETY: console calls on handles we open and close here. The buffer
        // passed to ReadConsoleOutputCharacterW holds `width` characters.
        unsafe {
            let _ = FreeConsole();
            if AttachConsole(pid).is_err() {
                return Vec::new();
            }
            let mut lines = Vec::new();
            if let Ok(out) = CreateFileW(
                w!("CONOUT$"),
                0x8000_0000 | 0x4000_0000,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                Default::default(),
                None,
            ) {
                let mut info = CONSOLE_SCREEN_BUFFER_INFO::default();
                if GetConsoleScreenBufferInfo(out, &mut info).is_ok() {
                    let width = info.dwSize.X as usize;
                    for row in 0..=info.dwCursorPosition.Y {
                        let mut buf = vec![0u16; width];
                        let mut read = 0u32;
                        let coord = COORD { X: 0, Y: row };
                        if ReadConsoleOutputCharacterW(out, &mut buf, coord, &mut read).is_ok() {
                            lines.push(String::from_utf16_lossy(&buf[..read as usize]));
                        }
                    }
                }
                let _ = CloseHandle(out);
            }
            let _ = FreeConsole();
            lines
        }
    }

    /// Live check: the real uv installer writes its output to the console window
    /// it opens, pauses for a key press, and logs `[EXIT]`. It needs uv installed
    /// and opens a real window for about 12 seconds, so it is ignored by default.
    /// Run it with: cargo test console_window_runs_the_uv_installer -- --ignored
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn console_window_runs_the_uv_installer() {
        let script = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("scripts")
            .join("install-engine.ps1");
        let log = console_log("uv-live");
        let args = vec!["-Engine".to_string(), "uv".to_string()];
        let command_line = console_command_line(which_shell(), &script, &args, &log);
        let process =
            ConsoleProcess::start(&command_line, &CONSOLE_INSTALLER_ENV, CREATE_NEW_CONSOLE)
                .expect("start uv installer");
        std::thread::sleep(Duration::from_secs(12));
        let screen = console_screen_lines(process.pid).join("\n");
        let paused = process.exit_code().is_none();
        let logged = std::fs::read_to_string(&log).unwrap_or_default();
        process.kill_tree();
        let _ = std::fs::remove_file(&log);

        assert!(
            screen.contains("Installer completed successfully"),
            "{screen}"
        );
        assert!(screen.contains("Press any key"), "{screen}");
        assert!(paused, "the installer should wait for a key press");
        assert!(logged.contains("[EXIT] 0"), "{logged}");
    }

    /// Live check: the installer's output reaches the console window it opens.
    /// It opens a real window for a few seconds, so it is ignored by default.
    /// Run it with: cargo test console_window_shows_installer_output -- --ignored
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn console_window_shows_installer_output() {
        let harness = std::env::temp_dir().join(format!(
            "copyspeech-console-probe-{}.ps1",
            std::process::id()
        ));
        std::fs::write(
            &harness,
            "Write-Host 'VISIBLE-LINE-PROBE' -ForegroundColor Green\r\nStart-Sleep -Seconds 30\r\n",
        )
        .expect("write probe script");
        let command_line = format!(
            "powershell.exe -NoProfile -File {}",
            quote_windows_arg(&harness.display().to_string())
        );
        let process = ConsoleProcess::start(&command_line, &[], CREATE_NEW_CONSOLE)
            .expect("start console probe");
        std::thread::sleep(Duration::from_secs(4));
        let lines = console_screen_lines(process.pid);
        process.kill_tree();
        let _ = std::fs::remove_file(&harness);

        assert!(
            lines.iter().any(|l| l.contains("VISIBLE-LINE-PROBE")),
            "the console window shows no installer output: {lines:?}"
        );
    }

    fn log(line: &str) -> String {
        format!("2026-11-28 12:00:00 INFO  [local-daemon] {line}")
    }

    #[test]
    fn onnx_verdict_reads_cuda_before_cpu() {
        let onnx = ProviderFamily::Onnx;
        let cpu = log("providers: ['CPUExecutionProvider']");
        let cuda = log("providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']");
        assert_eq!(provider_verdict(&cpu, onnx).as_deref(), Some("cpu"));
        assert_eq!(provider_verdict(&cuda, onnx).as_deref(), Some("cuda"));
    }

    #[test]
    fn tontaube_verdict_reads_its_own_provider_names() {
        let t = ProviderFamily::Tontaube;
        let cpu = log("providers: ['TontaubeCPU']");
        let cuda = log("providers: ['TontaubeCUDA']");
        assert_eq!(provider_verdict(&cpu, t).as_deref(), Some("cpu"));
        assert_eq!(provider_verdict(&cuda, t).as_deref(), Some("cuda"));
    }

    /// Each family ignores the other's names, so one engine's run cannot set
    /// another engine's verdict.
    #[test]
    fn a_family_ignores_the_other_familys_lines() {
        let onnx_cuda = log("providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']");
        let tontaube_cuda = log("providers: ['TontaubeCUDA']");
        assert_eq!(provider_verdict(&tontaube_cuda, ProviderFamily::Onnx), None);
        assert_eq!(provider_verdict(&onnx_cuda, ProviderFamily::Tontaube), None);
    }

    /// ONNX warnings list every installed provider; they are not a verdict.
    #[test]
    fn non_wrapper_provider_text_is_not_a_verdict() {
        let warning = log("UserWarning: Specified provider 'CUDAExecutionProvider' is not in available provider names. Available providers: ['CPUExecutionProvider']");
        let available =
            log("Available providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']");
        let other_source = "2026-11-28 INFO [LocalDaemon] providers: ['CUDAExecutionProvider']";
        for line in [warning.as_str(), available.as_str(), other_source] {
            assert_eq!(provider_verdict(line, ProviderFamily::Onnx), None, "{line}");
        }
    }

    /// Mixed-engine log: the newest line of the asked family wins, even when
    /// the other family logged later.
    #[test]
    fn the_newest_line_is_scoped_to_its_family() {
        let content = [
            log("providers: ['CPUExecutionProvider']"),
            log("providers: ['TontaubeCUDA']"),
            log("providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']"),
            log("providers: ['TontaubeCPU']"),
        ]
        .join("\n");

        let onnx = latest_provider_in(&content, ProviderFamily::Onnx);
        let tontaube = latest_provider_in(&content, ProviderFamily::Tontaube);
        assert_eq!(onnx.as_deref(), Some("cuda"));
        assert_eq!(tontaube.as_deref(), Some("cpu"));

        let only_tontaube = log("providers: ['TontaubeCUDA']");
        assert_eq!(
            latest_provider_in(&only_tontaube, ProviderFamily::Onnx),
            None
        );
        assert_eq!(latest_provider_in("", ProviderFamily::Tontaube), None);
    }

    #[test]
    fn only_attributable_engines_have_a_provider_family() {
        assert_eq!(provider_family("kokoro"), Some(ProviderFamily::Onnx));
        assert_eq!(provider_family("kitten"), Some(ProviderFamily::Onnx));
        assert_eq!(
            provider_family("tontaube-flash"),
            Some(ProviderFamily::Tontaube)
        );
        assert_eq!(provider_family("qwen"), None);
        assert_eq!(provider_family("piper"), None);
    }

    /// The bash installers take long flags with space-separated voice ids;
    /// the PowerShell installers take one comma-joined `-Voices` string.
    #[test]
    fn installer_voices_match_platform_cli() {
        let voices = vec!["af_heart".to_string(), "bf_emma".to_string()];

        #[cfg(target_os = "windows")]
        assert_eq!(
            installer_args("kokoro", Some(&voices), true),
            ["-Engine", "kokoro", "-Voices", "af_heart,bf_emma", "-Cuda"]
        );
        #[cfg(not(target_os = "windows"))]
        assert_eq!(
            installer_args("kokoro", Some(&voices), true),
            ["--engine", "kokoro", "--voices", "af_heart", "bf_emma", "--cuda"]
        );
    }

    #[test]
    fn installer_target_routes_primary_and_extra_engines() {
        #[cfg(target_os = "windows")]
        let (primary, extra) = ("install-engine.ps1", "install-extra-engines.ps1");
        #[cfg(not(target_os = "windows"))]
        let (primary, extra) = ("install-engine.sh", "install-extra-engines.sh");

        assert_eq!(installer_target_for("uv"), Ok((primary, "uv")));
        assert_eq!(installer_target_for("kale"), Ok((primary, "kale")));
        assert_eq!(
            installer_target_for("tiny-voca"),
            Ok((primary, "tiny-voca"))
        );
        assert_eq!(installer_target_for("kittentts"), Ok((extra, "kitten")));
        assert_eq!(installer_target_for("kokoro-tts"), Ok((extra, "kokoro")));
        assert_eq!(installer_target_for("piper"), Ok((extra, "piper")));
        assert_eq!(installer_target_for("pocket-tts"), Ok((extra, "pocket")));
        assert_eq!(installer_target_for("qwen3-tts"), Ok((extra, "qwen")));
        assert_eq!(
            installer_target_for("tontaube-flash"),
            Ok((extra, "tontaube-flash"))
        );
        assert!(installer_target_for("unknown-engine").is_err());
    }

    #[test]
    fn tail_log_file_reads_incremental_and_partial_lines() {
        let path = std::env::temp_dir().join(format!("copyspeech-tail-{}.log", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let mut offset = 0u64;
        let mut partial = String::new();
        let mut seen = Vec::new();

        std::fs::write(&path, "[STEP] engine\r\n[DONE] ").unwrap();
        tail_log_file(&path, &mut offset, &mut partial, false, &mut |l| {
            seen.push(l)
        });
        assert_eq!(seen, vec!["[STEP] engine"]);

        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        writeln!(f, "engine\nlast line").unwrap();
        tail_log_file(&path, &mut offset, &mut partial, true, &mut |l| {
            seen.push(l)
        });
        assert_eq!(seen, vec!["[STEP] engine", "[DONE] engine", "last line"]);
        let _ = std::fs::remove_file(&path);
    }

    /// Both installer families must find their wrapper and shared helper in a
    /// packaged build, not just when running from the repository.
    #[test]
    fn every_installer_wrapper_dir_is_bundled() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(manifest.join("tauri.conf.json")).unwrap(),
        )
        .unwrap();
        let resources = conf["bundle"]["resources"].as_object().unwrap();
        assert_eq!(resources["../scripts/lib/*.py"], "scripts/lib/");
        assert!(manifest
            .join("../scripts/lib/copyspeech_wrapper_common.py")
            .is_file());

        assert_eq!(resources["../scripts/engines/*.py"], "scripts/engines/");
        for (stem, files) in [
            (
                "install-engine",
                &[
                    "copyspeech-kale.py",
                    "fetch-kale-weights.py",
                    "copyspeech-tiny-voca.py",
                    "fetch-tiny-voca-weights.py",
                ][..],
            ),
            (
                "install-extra-engines",
                &[
                    "copyspeech-kitten.py",
                    "copyspeech-kokoro.py",
                    "copyspeech-piper.py",
                    "copyspeech-pocket.py",
                    "copyspeech-qwen.py",
                    "copyspeech-tontaube-flash.py",
                    "tontaube_assets.py",
                ][..],
            ),
        ] {
            for ext in ["ps1", "sh"] {
                let script = format!("{stem}.{ext}");
                let src =
                    std::fs::read_to_string(manifest.join("../scripts").join(&script)).unwrap();
                assert!(
                    src.contains("lib/copyspeech_wrapper_common.py"),
                    "{script} does not copy the shared helper"
                );
                for file in files {
                    assert!(src.contains(file), "{script} does not reference {file}");
                    assert!(
                        manifest.join("../scripts/engines").join(file).is_file(),
                        "scripts/engines/{file} is missing"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "install_tests.rs"]
mod uv_tests;
