//! Tray artwork and window lifecycle. Native icons are decoded once, not per reading.

use crate::config::{AppConfig, CloseBehavior};
use crate::tray_labels;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, Theme};

/// The Windows AppUserModelID. Must match the `identifier` in tauri.conf.json
/// so the taskbar can tie a pinned button to this process.
#[cfg(target_os = "windows")]
const APP_USER_MODEL_ID: &str = "com.copyspeech.tts";

/// Give the process an explicit AppUserModelID on Windows.
///
/// Without this the taskbar has no stable identity to attach a pin to, so a
/// button pinned to the taskbar loses its icon (and stops grouping with running
/// instances) once the main window hides to the tray. Tauri does not set this
/// for you. Must match the identifier in tauri.conf.json.
#[cfg(target_os = "windows")]
pub fn set_windows_app_user_model_id() {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    // Bind the HSTRING to a local so the wide buffer outlives the call, then
    // pass it as a PCWSTR (the form windows-core 0.58 accepts).
    let app_id = HSTRING::from(APP_USER_MODEL_ID);
    // SAFETY: `app_id` is a live HSTRING for the whole call, so the PCWSTR
    // points at valid, null-terminated UTF-16. The function only reads it.
    let result = unsafe { SetCurrentProcessExplicitAppUserModelID(PCWSTR(app_id.as_ptr())) };
    match result {
        Ok(()) => log::info!("[App] AppUserModelID set to {APP_USER_MODEL_ID}"),
        Err(e) => log::warn!("[App] Failed to set AppUserModelID: {e}"),
    }
}

/// No-op on non-Windows platforms (kept call-site unconditional).
#[cfg(not(target_os = "windows"))]
pub fn set_windows_app_user_model_id() {}

/// Whether a synthesis is in flight. The tray icon reads it.
pub struct JobStatus {
    pub is_synthesizing: AtomicBool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IconState {
    Idle,
    Listening,
    Playing,
    PausedOrError,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IconTheme {
    Light,
    Dark,
}

fn icon_theme(theme: Option<Theme>) -> IconTheme {
    match theme {
        Some(Theme::Light) => IconTheme::Light,
        Some(Theme::Dark) => IconTheme::Dark,
        _ => IconTheme::Dark,
    }
}

#[cfg(any(target_os = "windows", test))]
fn windows_tray_theme_from_setting(system_uses_light_theme: Option<u32>) -> IconTheme {
    match system_uses_light_theme {
        Some(0) => IconTheme::Dark,
        Some(_) => IconTheme::Light,
        None => IconTheme::Dark,
    }
}

#[cfg(target_os = "windows")]
fn windows_tray_theme(system_theme: Option<Theme>) -> IconTheme {
    use winreg::enums::HKEY_CURRENT_USER;

    let key = match winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
    {
        Ok(key) => key,
        Err(error) => {
            log::debug!("[Tray] Could not read Windows theme: {error}");
            return icon_theme(system_theme);
        }
    };
    let value = match key.get_value::<u32, _>("SystemUsesLightTheme") {
        Ok(value) => value,
        Err(error) => {
            log::debug!("[Tray] Could not read Windows taskbar theme: {error}");
            return icon_theme(system_theme);
        }
    };
    windows_tray_theme_from_setting(Some(value))
}

#[cfg(not(target_os = "windows"))]
fn tray_theme(system_theme: Option<Theme>) -> IconTheme {
    icon_theme(system_theme)
}

#[cfg(target_os = "windows")]
fn tray_theme(system_theme: Option<Theme>) -> IconTheme {
    windows_tray_theme(system_theme)
}

/// Index into the `TrayState::new` list. Idle and Listening carry the theme's
/// ink (`--foreground`: near-black on light, near-white on dark); Playing (green)
/// and Paused/Error (red) keep their status colours.
fn icon_index(state: IconState, theme: IconTheme) -> usize {
    match (state, theme) {
        (IconState::Idle, IconTheme::Dark) => 0,
        (IconState::Idle, IconTheme::Light) => 1,
        (IconState::Listening, IconTheme::Dark) => 2,
        (IconState::Listening, IconTheme::Light) => 3,
        (IconState::Playing, _) => 4,
        (IconState::PausedOrError, _) => 5,
    }
}

/// macOS keeps the menu on left click. Windows and Linux put the menu on right click,
/// so a left click opens the main window there.
const MENU_ON_LEFT_CLICK: bool = cfg!(target_os = "macos");

/// Pure decision for a tray click, so the platform rule is unit-tested.
fn left_click_opens_window(
    menu_on_left_click: bool,
    button: MouseButton,
    state: MouseButtonState,
) -> bool {
    !menu_on_left_click && button == MouseButton::Left && state == MouseButtonState::Up
}

fn icon_state(playing: bool, paused: bool, error: bool, listening: bool) -> IconState {
    if error || paused {
        IconState::PausedOrError
    } else if playing {
        IconState::Playing
    } else if listening {
        IconState::Listening
    } else {
        IconState::Idle
    }
}

pub fn should_start_hidden(has_config: bool, start_minimized: bool, tray_available: bool) -> bool {
    has_config && start_minimized && tray_available
}

fn should_close_to_tray(close_to_tray: bool, tray_available: bool) -> bool {
    close_to_tray && tray_available
}

struct TrayInner {
    playing: bool,
    paused: bool,
    error: bool,
    applied: Option<(IconState, IconTheme)>,
}

/// Decoded assets are immutable; only the tiny status snapshot is locked.
pub struct TrayState {
    icons: Vec<Image<'static>>,
    inner: Mutex<TrayInner>,
    available: AtomicBool,
}

impl TrayState {
    pub fn new() -> tauri::Result<Self> {
        // Order must match `icon_index`. Idle and Listening are tinted to the
        // theme's ink (--foreground); `tray_icons_use_theme_ink_for_idle_and_listening` checks it.
        let bytes: [&[u8]; 6] = [
            include_bytes!("../icons/tray/idle-dark.png"),
            include_bytes!("../icons/tray/idle-light.png"),
            include_bytes!("../icons/tray/listening-dark.png"),
            include_bytes!("../icons/tray/listening-light.png"),
            include_bytes!("../icons/tray/speaking.png"),
            include_bytes!("../icons/tray/paused.png"),
        ];
        let icons = bytes
            .into_iter()
            .map(Image::from_bytes)
            .collect::<tauri::Result<Vec<_>>>()?;
        #[cfg(target_os = "windows")]
        let icons = {
            let icon_size = windows_tray_icon_size();
            icons
                .into_iter()
                .map(|icon| resize_tray_icon(icon, icon_size))
                .collect()
        };
        Ok(Self {
            icons,
            inner: Mutex::new(TrayInner {
                playing: false,
                paused: false,
                error: false,
                applied: None,
            }),
            available: AtomicBool::new(false),
        })
    }

    fn icon(&self, state: IconState, theme: IconTheme) -> Image<'static> {
        self.icons[icon_index(state, theme)].clone()
    }
}

#[cfg(target_os = "windows")]
fn windows_tray_icon_size() -> (u32, u32) {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON, SM_CYSMICON};

    // SAFETY: GetSystemMetrics reads process-global metrics and accepts these constants.
    let width = unsafe { GetSystemMetrics(SM_CXSMICON) };
    let height = unsafe { GetSystemMetrics(SM_CYSMICON) };
    (
        if width > 0 { width as u32 } else { 16 },
        if height > 0 { height as u32 } else { 16 },
    )
}

#[cfg(target_os = "windows")]
fn resize_tray_icon(icon: Image<'static>, (width, height): (u32, u32)) -> Image<'static> {
    use image::{imageops, ImageBuffer, Rgba};

    // Filter premultiplied colors so transparent pixels cannot create dark halos.
    let pixels = icon
        .rgba()
        .chunks_exact(4)
        .flat_map(|pixel| {
            let alpha = f32::from(pixel[3]) / 255.0;
            [
                f32::from(pixel[0]) / 255.0 * alpha,
                f32::from(pixel[1]) / 255.0 * alpha,
                f32::from(pixel[2]) / 255.0 * alpha,
                alpha,
            ]
        })
        .collect();
    let source: ImageBuffer<Rgba<f32>, Vec<f32>> =
        ImageBuffer::from_raw(icon.width(), icon.height(), pixels)
            .expect("decoded tray image must contain valid RGBA pixels");
    let resized = imageops::resize(&source, width, height, imageops::FilterType::Lanczos3);
    let mut rgba = Vec::with_capacity((width * height * 4) as usize);
    for pixel in resized.pixels() {
        let alpha = pixel[3].clamp(0.0, 1.0);
        for channel in &pixel.0[..3] {
            let unpremultiplied = if alpha > 0.0 { channel / alpha } else { 0.0 };
            rgba.push((unpremultiplied.clamp(0.0, 1.0) * 255.0).round() as u8);
        }
        rgba.push((alpha * 255.0).round() as u8);
    }
    Image::new_owned(rgba, width, height)
}

pub fn initial_icon(app: &AppHandle) -> Image<'static> {
    app.state::<TrayState>()
        .icon(IconState::Idle, tray_theme(None))
}

/// Read the latest snapshot ON the main thread so queued updates cannot apply stale state.
/// Never lock AudioPlayer here: its callbacks also refresh the tray.
pub fn refresh(app: &AppHandle) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(tray) = handle.tray_by_id("main") else {
            return;
        };
        let state = handle.state::<TrayState>();
        let mut inner = state.inner.lock().unwrap();
        let synthesizing = handle
            .state::<JobStatus>()
            .is_synthesizing
            .load(Ordering::Relaxed);
        let listening = handle.state::<Arc<AtomicBool>>().load(Ordering::Relaxed);
        let icon = icon_state(inner.playing, inner.paused, inner.error, listening);
        let system_theme = handle
            .get_webview_window("main")
            .and_then(|window| window.theme().ok());
        let theme = tray_theme(system_theme);
        if inner.applied != Some((icon, theme)) {
            let result = tray.set_icon_with_as_template(Some(state.icon(icon, theme)), false);
            if let Err(error) = result {
                log::warn!("[Tray] Icon update failed: {error}");
            } else {
                inner.applied = Some((icon, theme));
            }
        }
        let busy = synthesizing || inner.playing || inner.paused || inner.error;
        drop(inner);
        if let Some(items) = handle.try_state::<crate::tray_labels::TrayItems>() {
            let _ = items.stop.set_enabled(busy);
        }
    }) {
        log::warn!("[Tray] Could not schedule update: {error}");
    }
}

/// The webview owns audible audio, including PCM streams and pause state.
#[tauri::command]
pub fn set_tray_playback_state(
    app: AppHandle,
    state: State<'_, TrayState>,
    playing: bool,
    paused: bool,
    error: bool,
) {
    {
        let mut inner = state.inner.lock().unwrap();
        inner.playing = playing;
        inner.paused = paused;
        inner.error = error;
    }
    refresh(&app);
}

/// Store the listening flag, then sync the tray icon and the listening label.
pub fn set_listening(app: &AppHandle, enabled: bool) {
    app.state::<Arc<AtomicBool>>()
        .store(enabled, Ordering::Relaxed);
    refresh(app);
    if let Err(error) = crate::tray_labels::apply(app) {
        log::warn!("[Tray] Could not update listening label: {error}");
    }
    log::info!("set_listening: {}", enabled);
}

/// Build the tray icon and its menu. Returns whether the tray can host the app,
/// so a failed or hidden tray opens the main window at launch instead.
pub fn build(app: &AppHandle, show_tray_icon: bool) -> tauri::Result<bool> {
    app.manage(TrayState::new()?);
    // Labels follow the saved locale; `tray_labels::apply` re-applies them on change.
    let labels = {
        let cfg = app.state::<Mutex<AppConfig>>();
        let locale = cfg.lock().unwrap().general.locale.clone();
        tray_labels::labels_for(&locale)
    };
    let listening = app.state::<Arc<AtomicBool>>().load(Ordering::Relaxed);
    let open_item = MenuItem::with_id(app, "open", &labels.open, true, None::<&str>)?;
    let toggle_item = CheckMenuItem::with_id(
        app,
        "toggle",
        &labels.listening,
        true,
        listening,
        None::<&str>,
    )?;
    let stop_item = MenuItem::with_id(app, "stop", &labels.stop, false, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", &labels.quit, true, Some("Ctrl+Q"))?;
    app.manage(tray_labels::TrayItems {
        open: open_item.clone(),
        toggle: toggle_item.clone(),
        stop: stop_item.clone(),
        quit: quit_item.clone(),
    });

    let menu = Menu::with_items(
        app,
        &[&open_item, &toggle_item, &stop_item, &separator, &quit_item],
    )?;

    let tray_result = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("CopySpeech")
        .icon(initial_icon(app))
        .icon_as_template(false)
        .show_menu_on_left_click(MENU_ON_LEFT_CLICK)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "stop" => crate::abort::do_abort_synthesis(app),
            "toggle" => {
                let listening = app.state::<Arc<AtomicBool>>().load(Ordering::Relaxed);
                set_listening(app, !listening);
            }
            "quit" => {
                crate::tts::local_daemon::shutdown();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|icon, event| match event {
            // Opening the window must never interrupt a reading.
            TrayIconEvent::Click {
                button,
                button_state,
                ..
            } if left_click_opens_window(MENU_ON_LEFT_CLICK, button, button_state) => {
                show_main_window(icon.app_handle());
            }
            #[cfg(target_os = "windows")]
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => show_main_window(icon.app_handle()),
            _ => {}
        })
        .build(app);

    // A failed or disabled tray must not strand a hidden app.
    Ok(match tray_result {
        Ok(icon) => match icon.set_visible(show_tray_icon) {
            Ok(()) => show_tray_icon,
            Err(error) => {
                log::warn!("[Tray] Could not apply visibility: {error}");
                false
            }
        },
        Err(error) => {
            log::warn!("[Tray] Creation failed; opening main window: {error}");
            false
        }
    })
}

/// Hide to the tray on close, and redraw the icon when the theme changes.
pub fn attach_window_events(app: &AppHandle) {
    let Some(main_window) = app.get_webview_window("main") else {
        return;
    };
    let handle = app.clone();
    main_window.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close_main_window(&handle);
        }
        tauri::WindowEvent::ThemeChanged(_) => refresh(&handle),
        _ => {}
    });
}

pub fn show_main_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    // The webview returns to the Play page unless onboarding or unsaved edits hold it.
    let _ = app.emit_to("main", "open-play", ());
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

pub fn close_main_window(app: &AppHandle) {
    let close_to_tray = {
        let cfg = app.state::<Mutex<AppConfig>>();
        let cfg = cfg.lock().unwrap();
        should_close_to_tray(
            cfg.general.close_behavior == CloseBehavior::MinimizeToTray,
            cfg.general.show_tray_icon
                && app.state::<TrayState>().available.load(Ordering::Relaxed),
        )
    };
    if close_to_tray {
        hide_main_window(app);
    } else {
        app.exit(0);
    } // The permanent HUD must not keep a windowless app alive.
}

/// Apply visibility on save, without hiding a window the user is working in.
pub fn sync_visibility(app: &AppHandle, visible: bool) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_visible(visible)
            .map_err(|error| error.to_string())?;
        app.state::<TrayState>()
            .available
            .store(visible, Ordering::Relaxed);
    } else if visible {
        return Err("Tray is unavailable; restart CopySpeech to try again".into());
    }
    if !visible {
        show_main_window(app);
    }
    Ok(())
}

pub fn set_available(app: &AppHandle, available: bool) {
    app.state::<TrayState>()
        .available
        .store(available, Ordering::Relaxed);
}

#[cfg(target_os = "macos")]
pub fn recover(app: &AppHandle) {
    let visible = app
        .state::<Mutex<AppConfig>>()
        .lock()
        .unwrap()
        .general
        .show_tray_icon;
    if visible {
        if let Some(tray) = app.tray_by_id("main") {
            let _ = tray.set_visible(false).and_then(|_| tray.set_visible(true));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_availability_gates_hidden_start_and_close_to_tray() {
        assert!(should_start_hidden(true, true, true));
        assert!(!should_start_hidden(false, true, true));
        assert!(!should_start_hidden(true, false, true));
        assert!(!should_start_hidden(true, true, false));

        assert!(should_close_to_tray(true, true));
        assert!(!should_close_to_tray(true, false));
        assert!(!should_close_to_tray(false, true));
    }

    #[test]
    fn tray_icons_match_listening_and_playback_status() {
        let tray = TrayState::new().expect("tray images must decode");
        assert_eq!(windows_tray_theme_from_setting(Some(0)), IconTheme::Dark);
        assert_eq!(windows_tray_theme_from_setting(Some(1)), IconTheme::Light);
        assert_eq!(windows_tray_theme_from_setting(None), IconTheme::Dark);
        assert_eq!(icon_state(false, false, false, true), IconState::Listening);
        assert_eq!(icon_state(true, false, false, true), IconState::Playing);
        assert_eq!(
            icon_state(false, true, false, true),
            IconState::PausedOrError
        );
        assert_eq!(
            icon_state(false, false, true, true),
            IconState::PausedOrError
        );
        assert_eq!(icon_state(false, false, false, false), IconState::Idle);
        assert_eq!(
            icon_state(true, false, true, true),
            IconState::PausedOrError
        );
        assert_eq!(icon_index(IconState::Idle, IconTheme::Light), 1);
        assert_eq!(icon_index(IconState::Listening, IconTheme::Light), 3);
        assert_eq!(icon_index(IconState::Playing, IconTheme::Light), 4);
        assert_eq!(icon_index(IconState::PausedOrError, IconTheme::Dark), 5);
        let playing = tray.icon(IconState::Playing, IconTheme::Dark);
        assert!(playing
            .rgba()
            .chunks_exact(4)
            .any(|pixel| pixel[1] > pixel[0] && pixel[1] > pixel[2]));
        let paused = tray.icon(IconState::PausedOrError, IconTheme::Dark);
        assert!(paused
            .rgba()
            .chunks_exact(4)
            .any(|pixel| pixel[0] > pixel[1] && pixel[0] > pixel[2]));
    }

    const LAYOUT_CSS: &str = include_str!("../../src/routes/+layout.css");
    /// Main face colour of `icons/icon.png`: the artwork's shading reference, not a theme colour.
    const BADGE_FACE_RGB: [f64; 3] = [59.0, 165.0, 140.0];

    /// `--foreground` (the theme ink) from one CSS block, as (L, C, hue in degrees).
    fn css_foreground(block: &str) -> (f64, f64, f64) {
        const KEY: &str = "--foreground: oklch(";
        let start = block.find(KEY).expect("--foreground in layout CSS") + KEY.len();
        let end = start + block[start..].find(')').expect("closing paren");
        let parts: Vec<f64> = block[start..end]
            .split_whitespace()
            .map(|value| value.parse().expect("oklch number"))
            .collect();
        (parts[0], parts[1], parts[2])
    }

    fn srgb_to_linear(channel: f64) -> f64 {
        if channel <= 0.04045 {
            channel / 12.92
        } else {
            ((channel + 0.055) / 1.055).powf(2.4)
        }
    }

    fn linear_to_srgb(channel: f64) -> f64 {
        let c = channel.clamp(0.0, 1.0);
        let encoded = if c <= 0.0031308 {
            12.92 * c
        } else {
            1.055 * c.powf(1.0 / 2.4) - 0.055
        };
        encoded * 255.0
    }

    /// Björn Ottosson's OKLab, the space CSS `oklch()` is defined in.
    fn oklab_from_srgb(rgb: [f64; 3]) -> [f64; 3] {
        let [r, g, b] = rgb.map(|channel| srgb_to_linear(channel / 255.0));
        let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
        let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
        let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
        [
            0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
        ]
    }

    fn srgb_from_oklab([l, a, b]: [f64; 3]) -> [f64; 3] {
        let l_ = l + 0.3963377774 * a + 0.2158037573 * b;
        let m_ = l - 0.1055613458 * a - 0.0638541728 * b;
        let s_ = l - 0.0894841775 * a - 1.2914855480 * b;
        let (l3, m3, s3) = (l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_);
        [
            4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
            -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
            -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
        ]
        .map(linear_to_srgb)
    }

    fn oklch_to_srgb((l, c, hue): (f64, f64, f64)) -> [f64; 3] {
        let h = hue.to_radians();
        srgb_from_oklab([l, c * h.cos(), c * h.sin()])
    }

    /// Idle badge tint: lightness scales from the artwork's face to the ink's lightness;
    /// hue and chroma come from the ink. Alpha is kept.
    fn tint_badge(rgb: [f64; 3], ink: (f64, f64, f64)) -> [f64; 3] {
        let [l, _, _] = oklab_from_srgb(rgb);
        let face_l = oklab_from_srgb(BADGE_FACE_RGB)[0];
        let (ink_l, chroma, hue) = ink;
        let h = hue.to_radians();
        srgb_from_oklab([l * ink_l / face_l, chroma * h.cos(), chroma * h.sin()])
    }

    #[test]
    fn tray_icons_use_theme_ink_for_idle_and_listening() {
        let tray = TrayState::new().expect("tray images must decode");
        let source = Image::from_bytes(include_bytes!("../icons/icon.png"))
            .expect("idle source must decode");
        let (light_css, dark_css) = LAYOUT_CSS
            .split_once("\n.dark {")
            .expect("dark theme block in layout CSS");
        for (theme, block) in [(IconTheme::Light, light_css), (IconTheme::Dark, dark_css)] {
            let ink = css_foreground(block);
            let expected = oklch_to_srgb(ink);

            let listening = tray.icon(IconState::Listening, theme);
            let mut opaque = 0;
            for pixel in listening.rgba().chunks_exact(4).filter(|p| p[3] > 0) {
                opaque += 1;
                for channel in 0..3 {
                    assert!(
                        (f64::from(pixel[channel]) - expected[channel]).abs() <= 1.0,
                        "listening {theme:?}: {pixel:?} vs {expected:?}"
                    );
                }
            }
            assert!(opaque > 0);

            let idle = tray.icon(IconState::Idle, theme);
            let source_rgba = source.rgba();
            assert_eq!(idle.rgba().len(), source_rgba.len());
            for (out, src) in idle.rgba().chunks_exact(4).zip(source_rgba.chunks_exact(4)) {
                assert_eq!(out[3], src[3], "idle alpha must match the artwork");
                if src[3] == 0 {
                    continue;
                }
                let want = tint_badge(
                    [f64::from(src[0]), f64::from(src[1]), f64::from(src[2])],
                    ink,
                );
                for channel in 0..3 {
                    assert!(
                        (f64::from(out[channel]) - want[channel]).abs() <= 1.0,
                        "idle {theme:?}: {out:?} vs {want:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn left_click_opens_window_outside_macos() {
        // Windows and Linux: the menu sits on right click, so a left button-up opens the window.
        assert!(left_click_opens_window(
            false,
            MouseButton::Left,
            MouseButtonState::Up
        ));
        assert!(!left_click_opens_window(
            false,
            MouseButton::Left,
            MouseButtonState::Down
        ));
        assert!(!left_click_opens_window(
            false,
            MouseButton::Right,
            MouseButtonState::Up
        ));
        assert!(!left_click_opens_window(
            false,
            MouseButton::Middle,
            MouseButtonState::Up
        ));
        // macOS: a left click shows the menu, so it never opens the window from the tray.
        assert!(!left_click_opens_window(
            true,
            MouseButton::Left,
            MouseButtonState::Up
        ));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_tray_states_are_sized_for_the_system_small_icon() {
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON, SM_CYSMICON};

        let tray = TrayState::new().expect("tray images must decode");
        let size = unsafe { (GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON)) };
        assert!(size.0 > 0 && size.1 > 0);
        for theme in [IconTheme::Light, IconTheme::Dark] {
            for state in [
                IconState::Idle,
                IconState::Listening,
                IconState::Playing,
                IconState::PausedOrError,
            ] {
                let icon = tray.icon(state, theme);
                assert_eq!(
                    (icon.width(), icon.height()),
                    (size.0 as u32, size.1 as u32)
                );
                assert!(icon
                    .rgba()
                    .chunks_exact(4)
                    .any(|pixel| (1..255).contains(&pixel[3])));
            }
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn tray_resize_preserves_color_across_transparent_edges() {
        let mut rgba = Vec::new();
        for y in 0..32 {
            for x in 0..32 {
                if (8..24).contains(&x) && (8..24).contains(&y) {
                    rgba.extend_from_slice(&[30, 180, 100, 255]);
                } else {
                    rgba.extend_from_slice(&[255, 0, 255, 0]);
                }
            }
        }
        let resized = resize_tray_icon(Image::new_owned(rgba, 32, 32), (16, 16));
        let mut antialiased = 0;
        for pixel in resized.rgba().chunks_exact(4) {
            if (8..247).contains(&pixel[3]) {
                antialiased += 1;
                assert!(pixel[0].abs_diff(30) <= 2, "{pixel:?}");
                assert!(pixel[1].abs_diff(180) <= 2, "{pixel:?}");
                assert!(pixel[2].abs_diff(100) <= 2, "{pixel:?}");
            }
        }
        assert!(antialiased > 0);
    }
}
