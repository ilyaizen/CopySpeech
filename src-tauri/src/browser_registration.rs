// Native-messaging registration, Chromium companion staging, and browser launch helpers.
//
// Installed builds ship `copyspeech-browser-host` (`.exe` on Windows) and the
// unpacked companion bundle. On launch, the app stages the companion bundle into
// user app-data and registers the native host for Chromium browsers and Firefox on Windows.
// Dev builds stage the companion bundle but skip native-host registration so a
// developer's repo host registration is never overwritten.

use std::path::{Path, PathBuf};
use std::process::Command;

pub const HOST_NAME: &str = "com.copyspeech.browser";
pub const HOST_EXE: &str = if cfg!(target_os = "windows") {
    "copyspeech-browser-host.exe"
} else {
    "copyspeech-browser-host"
};
/// Chrome extension ID. The extension manifest pins it with a `key` field, so
/// the ID stays the same no matter which folder the extension loads from.
pub const CHROME_EXTENSION_ID: &str = "hojbmioeiccpgkpnpblkdbeegjkcccad";
pub const CHROME_WEB_STORE_URL: Option<&str> = None;

#[cfg(target_os = "windows")]
const CHROME_HOSTS_KEY: &str = r"Software\Google\Chrome\NativeMessagingHosts";
#[cfg(target_os = "windows")]
const FIREFOX_HOSTS_KEY: &str = r"Software\Mozilla\NativeMessagingHosts";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DetectedBrowser {
    pub id: String,
    pub name: String,
    pub extensions_url: String,
}

#[derive(Debug, Clone)]
struct BrowserEntry {
    info: DetectedBrowser,
    launch_target: String,
}

fn make_browser(id: &str, name: &str, extensions_url: &str) -> DetectedBrowser {
    DetectedBrowser {
        id: id.to_string(),
        name: name.to_string(),
        extensions_url: extensions_url.to_string(),
    }
}

/// Windows paths from Tauri's `resource_dir()` (and `canonicalize` generally)
/// carry the `\\?\` extended-length prefix. Chrome fails the native-messaging
/// handshake for a host registered with such paths – the host process never
/// reaches the pipe and the extension reports a communication error – so the
/// manifest `path` and the registry value must both use plain paths.
fn plain_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    s.strip_prefix(r"\\?\")
        .map(str::to_string)
        .unwrap_or_else(|| s.to_string())
}

/// Chrome native-messaging manifest for the bundled host.
pub fn host_manifest_json(host_exe: &Path) -> String {
    serde_json::json!({
        "name": HOST_NAME,
        "description": "CopySpeech browser companion native host",
        "path": plain_path(host_exe),
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{CHROME_EXTENSION_ID}/")],
    })
    .to_string()
}

/// Detect installed Chromium-family browsers in priority order.
pub fn detect_chromium_browsers() -> Vec<DetectedBrowser> {
    detect_chromium_entries()
        .into_iter()
        .map(|entry| entry.info)
        .collect()
}

/// User-writable directory where the unpacked Chrome companion is staged.
pub fn staged_companion_dir() -> PathBuf {
    let raw = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(crate::paths::APP_DIR)
        .join("companion")
        .join("chrome");
    PathBuf::from(plain_path(&raw))
}

/// Copy the bundled unpacked companion into `staged_companion_dir()` idempotently.
/// Runs in both dev and release builds so unpacked loading is always ready.
pub fn ensure_companion_staged(resource_dir: &Path) -> Result<PathBuf, String> {
    let dest = staged_companion_dir();
    let Some(source) = find_bundled_companion_dir(resource_dir) else {
        return Ok(dest);
    };
    sync_companion_dir(&source, &dest)?;
    Ok(dest)
}

fn find_bundled_companion_dir(resource_dir: &Path) -> Option<PathBuf> {
    let bundled = resource_dir.join("companion").join("chrome");
    if bundled.join("manifest.json").is_file() {
        return Some(bundled);
    }
    let dev_dist = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("browser-extension")
        .join("dist");
    if dev_dist.join("manifest.json").is_file() {
        return Some(dev_dist);
    }
    None
}

fn sync_companion_dir(src: &Path, dst: &Path) -> Result<bool, String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("Failed to create {}: {e}", dst.display()))?;
    let entries =
        std::fs::read_dir(src).map_err(|e| format!("Failed to read {}: {e}", src.display()))?;
    let mut changed = false;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read dir entry: {e}"))?;
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to inspect {}: {e}", entry.path().display()))?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            if sync_companion_dir(&src_path, &dst_path)? {
                changed = true;
            }
        } else if file_type.is_file() {
            let bytes = std::fs::read(&src_path)
                .map_err(|e| format!("Failed to read {}: {e}", src_path.display()))?;
            let needs_write = match std::fs::read(&dst_path) {
                Ok(existing) => existing != bytes,
                Err(_) => true,
            };
            if needs_write {
                std::fs::write(&dst_path, &bytes)
                    .map_err(|e| format!("Failed to write {}: {e}", dst_path.display()))?;
                changed = true;
            }
        }
    }
    Ok(changed)
}

/// Stage the companion bundle and register the native host across detected browsers.
/// Returns `Ok(true)` when any manifest or registry entry changed.
pub fn ensure_browser_registrations(resource_dir: &Path) -> Result<bool, String> {
    let _ = ensure_companion_staged(resource_dir);
    if cfg!(debug_assertions) {
        return Ok(false);
    }
    let Some(bundled_host) = find_bundled_host(resource_dir) else {
        log::info!("[browser] bundled host not found; browser registration skipped");
        return Ok(false);
    };
    register_for_platform(resource_dir, &bundled_host)
}

fn find_bundled_host(resource_dir: &Path) -> Option<PathBuf> {
    let in_resources = resource_dir.join(HOST_EXE);
    if in_resources.is_file() {
        return Some(in_resources);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let beside_exe = dir.join(HOST_EXE);
            if beside_exe.is_file() {
                return Some(beside_exe);
            }
        }
    }
    None
}

fn write_manifest_if_changed(manifest_path: &Path, manifest: &str) -> Result<bool, String> {
    if let Some(parent) = manifest_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let changed = std::fs::read_to_string(manifest_path).ok().as_deref() != Some(manifest);
    if changed {
        std::fs::write(manifest_path, manifest)
            .map_err(|e| format!("Failed to write {}: {e}", manifest_path.display()))?;
    }
    Ok(changed)
}

/// Write `com.copyspeech.browser.json` into a browser's `NativeMessagingHosts` directory.
#[allow(dead_code)]
fn write_manifest_in_dir(hosts_dir: &Path, host_exe: &Path) -> Result<bool, String> {
    let manifest_path = hosts_dir.join(format!("{HOST_NAME}.json"));
    let manifest = host_manifest_json(host_exe);
    write_manifest_if_changed(&manifest_path, &manifest)
}

/// Returns true when the host binary lives inside a transient Linux AppImage mount.
#[allow(dead_code)]
fn is_transient_appimage_path(path: &Path, has_appimage_env: bool) -> bool {
    has_appimage_env || path.to_string_lossy().starts_with("/tmp/.mount_")
}

/// Launch or activate the requested browser without passing a blocked `chrome://` URL.
pub fn launch_browser_for_companion(browser_id: &str) -> Result<(), String> {
    let entries = detect_chromium_entries();
    let target = entries
        .iter()
        .find(|entry| entry.info.id == browser_id)
        .or_else(|| entries.first())
        .ok_or_else(|| "No supported Chromium browser detected".to_string())?;
    spawn_browser(&target.launch_target)
}

/// Reveal the staged companion folder in the OS file manager so it is ready to drag.
pub fn reveal_staged_companion(staged_dir: &Path) -> Result<(), String> {
    reveal_folder_platform(staged_dir)
}

/// Pure-ish core: `hosts_key` is the HKCU subkey that holds Chrome's host entries.
/// Tests pass a scratch key so the real Chrome registration is never touched.
#[cfg_attr(not(test), allow(dead_code))]
fn register_in(resource_dir: &Path, hosts_key: &str) -> Result<bool, String> {
    let host = resource_dir.join(HOST_EXE);
    if !host.is_file() {
        log::info!(
            "[browser] bundled host not found at {}; Chrome registration skipped",
            host.display()
        );
        return Ok(false);
    }

    let manifest_path = resource_dir.join(format!("{HOST_NAME}.json"));
    let manifest = host_manifest_json(&host);
    let manifest_changed = write_manifest_if_changed(&manifest_path, &manifest)?;
    let registry_changed = point_registry_at(hosts_key, &manifest_path)?;
    Ok(manifest_changed || registry_changed)
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn detect_chromium_entries() -> Vec<BrowserEntry> {
    let candidates: &[(&str, &str, &str, &[&str], &[&str])] = &[
        (
            "chrome",
            "Google Chrome",
            "chrome://extensions",
            &["chrome.exe"],
            &[r"Google\Chrome\Application\chrome.exe"],
        ),
        (
            "edge",
            "Microsoft Edge",
            "edge://extensions",
            &["msedge.exe"],
            &[r"Microsoft\Edge\Application\msedge.exe"],
        ),
        (
            "brave",
            "Brave",
            "brave://extensions",
            &["brave.exe"],
            &[r"BraveSoftware\Brave-Browser\Application\brave.exe"],
        ),
        (
            "arc",
            "Arc",
            "chrome://extensions",
            &[],
            &[r"Microsoft\WindowsApps\Arc.exe"],
        ),
        (
            "vivaldi",
            "Vivaldi",
            "vivaldi://extensions",
            &["vivaldi.exe"],
            &[r"Vivaldi\Application\vivaldi.exe"],
        ),
        (
            "opera",
            "Opera",
            "opera://extensions",
            &["opera.exe"],
            &[
                r"Programs\Opera\opera.exe",
                r"Programs\Opera\launcher.exe",
                r"Opera\opera.exe",
                r"Opera\launcher.exe",
            ],
        ),
        (
            "chromium",
            "Chromium",
            "chrome://extensions",
            &["chromium.exe"],
            &[r"Chromium\Application\chrome.exe"],
        ),
    ];

    let mut found = Vec::new();
    for (id, name, extensions_url, app_paths, rel_paths) in candidates {
        if let Some(exe) = find_windows_browser_exe(app_paths, rel_paths) {
            found.push(BrowserEntry {
                info: make_browser(id, name, extensions_url),
                launch_target: plain_path(&exe),
            });
        }
    }
    found
}

#[cfg(target_os = "windows")]
fn find_windows_browser_exe(app_paths: &[&str], rel_paths: &[&str]) -> Option<PathBuf> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    for exe_name in app_paths {
        let subkey = format!(r"Software\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}");
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Ok(key) = RegKey::predef(root).open_subkey(&subkey) {
                if let Ok(val) = key.get_value::<String, _>("") {
                    let trimmed = val.trim().trim_matches('"');
                    let path = PathBuf::from(trimmed);
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
        }
    }

    let roots = [
        std::env::var_os("ProgramFiles").map(PathBuf::from),
        std::env::var_os("ProgramFiles(x86)").map(PathBuf::from),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
    ];
    for root in roots.into_iter().flatten() {
        for rel in rel_paths {
            let candidate = root.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn windows_manifest_path(resource_dir: &Path) -> PathBuf {
    if let Some(local) = dirs::data_local_dir() {
        let dir = local.join(crate::paths::APP_DIR);
        if std::fs::create_dir_all(&dir).is_ok() {
            return dir.join(format!("{HOST_NAME}.json"));
        }
    }
    resource_dir.join(format!("{HOST_NAME}.json"))
}

#[cfg(target_os = "windows")]
fn register_for_platform(resource_dir: &Path, bundled_host: &Path) -> Result<bool, String> {
    let manifest_path = windows_manifest_path(resource_dir);
    let manifest = host_manifest_json(bundled_host);
    let mut changed = write_manifest_if_changed(&manifest_path, &manifest)?;

    let detected = detect_chromium_browsers();
    let mut keys: Vec<&str> = Vec::new();
    if !detected.is_empty() {
        keys.push(CHROME_HOSTS_KEY);
    }
    for browser in &detected {
        let key = match browser.id.as_str() {
            "chrome" => Some(CHROME_HOSTS_KEY),
            "edge" => Some(r"Software\Microsoft\Edge\NativeMessagingHosts"),
            "brave" => Some(r"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts"),
            "vivaldi" => Some(r"Software\Vivaldi\NativeMessagingHosts"),
            "chromium" => Some(r"Software\Chromium\NativeMessagingHosts"),
            _ => None,
        };
        if let Some(k) = key {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
    }
    if keys.is_empty() {
        keys.push(CHROME_HOSTS_KEY);
    }

    for key in keys {
        if point_registry_at(key, &manifest_path)? {
            changed = true;
        }
    }
    let firefox_path = manifest_path.with_extension("firefox.json");
    changed |= register_firefox(bundled_host, &firefox_path, FIREFOX_HOSTS_KEY)?;
    Ok(changed)
}

#[cfg(target_os = "windows")]
fn register_firefox(host: &Path, path: &Path, hosts_key: &str) -> Result<bool, String> {
    // The extension build reads its Gecko ID from the same allowlist.
    let mut manifest: serde_json::Value = serde_json::from_str(include_str!(
        "../../browser-native-host/com.copyspeech.browser.firefox.json"
    ))
    .map_err(|e| format!("Invalid Firefox host manifest: {e}"))?;
    manifest["path"] = plain_path(host).into();
    let changed = write_manifest_if_changed(path, &manifest.to_string())?;
    let registered = point_registry_at(hosts_key, path)?;
    Ok(changed || registered)
}

#[cfg(target_os = "windows")]
fn point_registry_at(hosts_key: &str, manifest_path: &Path) -> Result<bool, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(format!(r"{hosts_key}\{HOST_NAME}"))
        .map_err(|e| format!("Failed to open browser host registry key: {e}"))?;
    let target = plain_path(manifest_path);
    let current: Option<String> = key.get_value("").ok();
    if current.as_deref() == Some(target.as_str()) {
        return Ok(false);
    }
    key.set_value("", &target)
        .map_err(|e| format!("Failed to set browser host registry value: {e}"))?;
    log::info!("[browser] native host registered ({hosts_key}): {target}");
    Ok(true)
}

#[cfg(target_os = "windows")]
fn spawn_browser(exe_path: &str) -> Result<(), String> {
    Command::new(exe_path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch browser {exe_path}: {e}"))
}

#[cfg(target_os = "windows")]
fn reveal_folder_platform(staged_dir: &Path) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(format!("/select,{}", plain_path(staged_dir)))
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open Explorer: {e}"))
}

// ---------------------------------------------------------------------------
// macOS
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
fn detect_chromium_entries() -> Vec<BrowserEntry> {
    let candidates: &[(&str, &str, &str, &str)] = &[
        (
            "chrome",
            "Google Chrome",
            "chrome://extensions",
            "Google Chrome.app",
        ),
        (
            "edge",
            "Microsoft Edge",
            "edge://extensions",
            "Microsoft Edge.app",
        ),
        ("brave", "Brave", "brave://extensions", "Brave Browser.app"),
        ("arc", "Arc", "chrome://extensions", "Arc.app"),
        ("vivaldi", "Vivaldi", "vivaldi://extensions", "Vivaldi.app"),
        ("opera", "Opera", "opera://extensions", "Opera.app"),
        (
            "chromium",
            "Chromium",
            "chrome://extensions",
            "Chromium.app",
        ),
    ];
    let user_apps = dirs::home_dir().map(|h| h.join("Applications"));
    let mut found = Vec::new();
    for (id, name, extensions_url, app_bundle) in candidates {
        let system_app = Path::new("/Applications").join(app_bundle);
        let in_user = user_apps
            .as_ref()
            .map(|dir| dir.join(app_bundle).exists())
            .unwrap_or(false);
        if system_app.exists() || in_user {
            let app_name = app_bundle.trim_end_matches(".app");
            found.push(BrowserEntry {
                info: make_browser(id, name, extensions_url),
                launch_target: app_name.to_string(),
            });
        }
    }
    found
}

#[cfg(target_os = "macos")]
fn register_for_platform(_resource_dir: &Path, bundled_host: &Path) -> Result<bool, String> {
    let Some(home) = dirs::home_dir() else {
        return Ok(false);
    };
    let app_support = home.join("Library").join("Application Support");
    let detected = detect_chromium_browsers();
    let mut changed = false;
    for browser in &detected {
        let sub = match browser.id.as_str() {
            "chrome" => "Google/Chrome",
            "edge" => "Microsoft Edge",
            "brave" => "BraveSoftware/Brave-Browser",
            "arc" => "Arc/User Data",
            "vivaldi" => "Vivaldi",
            "opera" => "com.operasoftware.Opera",
            "chromium" => "Chromium",
            _ => continue,
        };
        let hosts_dir = app_support.join(sub).join("NativeMessagingHosts");
        if write_manifest_in_dir(&hosts_dir, bundled_host)? {
            changed = true;
        }
    }
    Ok(changed)
}

#[cfg(target_os = "macos")]
fn point_registry_at(_hosts_key: &str, _manifest_path: &Path) -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "macos")]
fn spawn_browser(app_name: &str) -> Result<(), String> {
    Command::new("open")
        .arg("-a")
        .arg(app_name)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch browser {app_name}: {e}"))
}

#[cfg(target_os = "macos")]
fn reveal_folder_platform(staged_dir: &Path) -> Result<(), String> {
    Command::new("open")
        .arg("-R")
        .arg(staged_dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to reveal folder in Finder: {e}"))
}

// ---------------------------------------------------------------------------
// Linux
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
fn find_on_path(bin_names: &[&str]) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for bin in bin_names {
            let candidate = dir.join(bin);
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn detect_chromium_entries() -> Vec<BrowserEntry> {
    let candidates: &[(&str, &str, &str, &[&str], &str)] = &[
        (
            "chrome",
            "Google Chrome",
            "chrome://extensions",
            &["google-chrome-stable", "google-chrome"],
            "google-chrome",
        ),
        (
            "edge",
            "Microsoft Edge",
            "edge://extensions",
            &["microsoft-edge-stable", "microsoft-edge"],
            "microsoft-edge",
        ),
        (
            "brave",
            "Brave",
            "brave://extensions",
            &["brave-browser", "brave"],
            "BraveSoftware/Brave-Browser",
        ),
        (
            "vivaldi",
            "Vivaldi",
            "vivaldi://extensions",
            &["vivaldi-stable", "vivaldi"],
            "vivaldi",
        ),
        ("opera", "Opera", "opera://extensions", &["opera"], "opera"),
        (
            "chromium",
            "Chromium",
            "chrome://extensions",
            &["chromium", "chromium-browser"],
            "chromium",
        ),
    ];
    let config_root = dirs::config_dir();
    let mut found = Vec::new();
    for (id, name, extensions_url, bins, config_sub) in candidates {
        let on_path = find_on_path(bins);
        let has_config = config_root
            .as_ref()
            .map(|root| root.join(config_sub).is_dir())
            .unwrap_or(false);
        if on_path.is_some() || has_config {
            let launch_target = on_path.unwrap_or_else(|| bins[0].to_string());
            found.push(BrowserEntry {
                info: make_browser(id, name, extensions_url),
                launch_target,
            });
        }
    }
    found
}

#[cfg(target_os = "linux")]
fn stage_linux_appimage_host(bundled_host: &Path) -> Result<PathBuf, String> {
    use std::os::unix::fs::PermissionsExt;

    let has_env = std::env::var_os("APPIMAGE").is_some() || std::env::var_os("APPDIR").is_some();
    if !is_transient_appimage_path(bundled_host, has_env) {
        return Ok(bundled_host.to_path_buf());
    }
    let bin_dir = dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(crate::paths::APP_DIR)
        .join("bin");
    std::fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("Failed to create {}: {e}", bin_dir.display()))?;
    let dest = bin_dir.join(HOST_EXE);
    let bytes = std::fs::read(bundled_host)
        .map_err(|e| format!("Failed to read {}: {e}", bundled_host.display()))?;
    let needs_write = match std::fs::read(&dest) {
        Ok(existing) => existing != bytes,
        Err(_) => true,
    };
    if needs_write {
        std::fs::write(&dest, &bytes)
            .map_err(|e| format!("Failed to write {}: {e}", dest.display()))?;
    }
    let mut perms = std::fs::metadata(&dest)
        .map_err(|e| format!("Failed to stat {}: {e}", dest.display()))?
        .permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&dest, perms)
        .map_err(|e| format!("Failed to chmod {}: {e}", dest.display()))?;
    Ok(dest)
}

#[cfg(target_os = "linux")]
fn register_for_platform(_resource_dir: &Path, bundled_host: &Path) -> Result<bool, String> {
    let Some(config_root) = dirs::config_dir() else {
        return Ok(false);
    };
    let host_path = stage_linux_appimage_host(bundled_host)?;
    let detected = detect_chromium_browsers();
    let mut changed = false;
    for browser in &detected {
        let sub = match browser.id.as_str() {
            "chrome" => "google-chrome",
            "edge" => "microsoft-edge",
            "brave" => "BraveSoftware/Brave-Browser",
            "vivaldi" => "vivaldi",
            "opera" => "opera",
            "chromium" => "chromium",
            _ => continue,
        };
        let hosts_dir = config_root.join(sub).join("NativeMessagingHosts");
        if write_manifest_in_dir(&hosts_dir, &host_path)? {
            changed = true;
        }
    }
    Ok(changed)
}

#[cfg(target_os = "linux")]
fn point_registry_at(_hosts_key: &str, _manifest_path: &Path) -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "linux")]
fn spawn_browser(bin: &str) -> Result<(), String> {
    Command::new(bin)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch browser {bin}: {e}"))
}

#[cfg(target_os = "linux")]
fn reveal_folder_platform(staged_dir: &Path) -> Result<(), String> {
    let target = staged_dir.parent().unwrap_or(staged_dir);
    Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open file manager: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Scratch directory plus scratch registry subkey, removed on drop.
    struct Scratch {
        dir: PathBuf,
        #[cfg(target_os = "windows")]
        key: String,
    }

    impl Scratch {
        fn new(name: &str) -> Self {
            let unique = format!("{name}-{}", std::process::id());
            let dir = std::env::temp_dir().join(format!("copyspeech-reg-{unique}"));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("scratch dir");
            Scratch {
                dir,
                #[cfg(target_os = "windows")]
                key: format!(r"Software\CopySpeechRegistrationTest\{unique}"),
            }
        }

        fn hosts_key(&self) -> String {
            #[cfg(target_os = "windows")]
            {
                self.key.clone()
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                String::from("unused")
            }
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
            // Delete only this test's subkey. Tests run in parallel, so the
            // shared parent must stay.
            #[cfg(target_os = "windows")]
            {
                use winreg::enums::HKEY_CURRENT_USER;
                let _ = winreg::RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&self.key);
            }
        }
    }

    fn fake_host(dir: &Path) {
        std::fs::write(dir.join(HOST_EXE), b"stub").expect("fake host");
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn firefox_registration_tracks_host_moves_and_preserves_chrome() {
        let scratch = Scratch::new("firefox");
        let chrome = scratch.dir.join(format!("{HOST_NAME}.json"));
        let firefox = chrome.with_extension("firefox.json");
        let host = scratch.dir.join(HOST_EXE);
        let key = scratch.hosts_key();
        let chrome_json = host_manifest_json(&host);
        std::fs::write(&chrome, &chrome_json).unwrap();
        assert!(register_firefox(&host, &firefox, &key).unwrap());
        assert!(!register_firefox(&host, &firefox, &key).unwrap());
        let moved = scratch.dir.join("new install").join(HOST_EXE);
        assert!(register_firefox(&moved, &firefox, &key).unwrap());
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&firefox).unwrap()).unwrap();
        assert_eq!(manifest["name"], HOST_NAME);
        assert_eq!(manifest["path"], plain_path(&moved));
        assert_eq!(
            manifest["allowed_extensions"],
            serde_json::json!(["copyspeech-companion@ilyaizen.github.io"])
        );
        assert!(manifest.get("allowed_origins").is_none());
        assert_eq!(std::fs::read_to_string(chrome).unwrap(), chrome_json);
        let registered: String = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey(format!(r"{key}\{HOST_NAME}"))
            .unwrap()
            .get_value("")
            .unwrap();
        assert_eq!(registered, plain_path(&firefox));
    }

    #[test]
    fn plain_path_strips_extended_length_prefixes() {
        assert_eq!(
            plain_path(Path::new(
                r"\\?\C:\Users\User\AppData\Local\CopySpeech\copyspeech-browser-host.exe"
            )),
            r"C:\Users\User\AppData\Local\CopySpeech\copyspeech-browser-host.exe"
        );
        assert_eq!(
            plain_path(Path::new(r"\\?\UNC\server\share\host.exe")),
            r"\\server\share\host.exe"
        );
        assert_eq!(
            plain_path(Path::new(
                r"C:\Program Files\CopySpeech\copyspeech-browser-host.exe"
            )),
            r"C:\Program Files\CopySpeech\copyspeech-browser-host.exe"
        );
    }

    #[test]
    fn manifest_pins_extension_origin_and_strips_extended_length_prefix() {
        let exe = Path::new(r"C:\Users\User\AppData\Local\CopySpeech\copyspeech-browser-host.exe");
        let parsed: serde_json::Value =
            serde_json::from_str(&host_manifest_json(exe)).expect("valid json");
        assert_eq!(parsed["name"], HOST_NAME);
        assert_eq!(parsed["type"], "stdio");
        assert_eq!(parsed["path"], exe.to_string_lossy().as_ref());
        assert_eq!(
            parsed["allowed_origins"][0],
            format!("chrome-extension://{CHROME_EXTENSION_ID}/")
        );

        let canonical =
            Path::new(r"\\?\C:\Users\User\AppData\Local\CopySpeech\copyspeech-browser-host.exe");
        let canon_json: serde_json::Value =
            serde_json::from_str(&host_manifest_json(canonical)).expect("valid json");
        assert_eq!(canon_json["path"], parsed["path"]);
        assert!(!canon_json["path"]
            .as_str()
            .expect("string path")
            .contains(r"\\?\"));
    }

    #[test]
    fn missing_host_writes_nothing_and_registers_nothing() {
        let scratch = Scratch::new("missing-host");
        let changed = register_in(&scratch.dir, &scratch.hosts_key()).expect("no error");
        assert!(!changed);
        assert!(!scratch.dir.join(format!("{HOST_NAME}.json")).exists());
    }

    #[test]
    fn registration_writes_manifest_and_is_idempotent() {
        let scratch = Scratch::new("idempotent");
        fake_host(&scratch.dir);
        let hosts = scratch.hosts_key();

        assert!(register_in(&scratch.dir, &hosts).expect("first run"));
        let manifest_path = scratch.dir.join(format!("{HOST_NAME}.json"));
        let written = std::fs::read_to_string(&manifest_path).expect("manifest written");
        assert_eq!(written, host_manifest_json(&scratch.dir.join(HOST_EXE)));

        assert!(
            !register_in(&scratch.dir, &hosts).expect("second run"),
            "nothing changed"
        );
    }

    #[test]
    fn moved_install_updates_manifest_and_registry() {
        let first = Scratch::new("moved-first");
        let second = Scratch::new("moved-second");
        fake_host(&first.dir);
        fake_host(&second.dir);
        let hosts = first.hosts_key();

        register_in(&first.dir, &hosts).expect("first install");
        assert!(register_in(&second.dir, &hosts).expect("reinstall elsewhere"));
    }

    #[test]
    fn sync_companion_dir_copies_recursively_and_is_idempotent() {
        let src = Scratch::new("companion-src");
        let dst = Scratch::new("companion-dst");
        std::fs::create_dir_all(src.dir.join("icons")).expect("icons dir");
        std::fs::write(src.dir.join("manifest.json"), b"{\"version\":\"1\"}").expect("manifest");
        std::fs::write(src.dir.join("icons").join("icon16.png"), b"png-v1").expect("icon");

        assert!(sync_companion_dir(&src.dir, &dst.dir).expect("initial sync"));
        assert_eq!(
            std::fs::read(dst.dir.join("icons").join("icon16.png")).expect("copied icon"),
            b"png-v1"
        );
        assert!(
            !sync_companion_dir(&src.dir, &dst.dir).expect("unchanged sync"),
            "second sync should be a no-op"
        );

        std::fs::write(src.dir.join("manifest.json"), b"{\"version\":\"2\"}")
            .expect("updated manifest");
        assert!(sync_companion_dir(&src.dir, &dst.dir).expect("updated sync"));
        assert_eq!(
            std::fs::read_to_string(dst.dir.join("manifest.json")).expect("updated copy"),
            "{\"version\":\"2\"}"
        );
    }

    #[test]
    fn write_manifest_in_dir_is_idempotent() {
        let scratch = Scratch::new("manifest-dir");
        let hosts_dir = scratch.dir.join("NativeMessagingHosts");
        let host_exe = scratch.dir.join(HOST_EXE);

        assert!(write_manifest_in_dir(&hosts_dir, &host_exe).expect("first write"));
        let written = std::fs::read_to_string(hosts_dir.join(format!("{HOST_NAME}.json")))
            .expect("manifest exists");
        assert_eq!(written, host_manifest_json(&host_exe));

        assert!(
            !write_manifest_in_dir(&hosts_dir, &host_exe).expect("second write"),
            "second write should be a no-op"
        );
    }

    #[test]
    fn detects_transient_appimage_paths() {
        assert!(is_transient_appimage_path(
            Path::new("/tmp/.mount_CopySp12345/usr/bin/copyspeech-browser-host"),
            false
        ));
        assert!(is_transient_appimage_path(
            Path::new("/usr/bin/copyspeech-browser-host"),
            true
        ));
        assert!(!is_transient_appimage_path(
            Path::new("/usr/bin/copyspeech-browser-host"),
            false
        ));
    }
}
