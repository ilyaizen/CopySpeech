// CopySpeech - Clipboard-to-speech orchestrator
// Main entry: wires up tray, clipboard watcher, and IPC commands.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod abort;
mod audio;
mod audio_duck;
mod audio_route;
mod autostart;
#[cfg(target_os = "linux")]
mod bluetooth;
mod browser_bridge;
mod browser_registration;
#[cfg(target_os = "linux")]
mod child_guard;
mod clipboard;
mod commands;
mod config;
mod control_server;
mod emote;
mod fragment_queue;
mod history;
mod history_manager;
mod hotkey;
mod hud;
#[cfg(target_os = "linux")]
mod hud_layershell;
mod logging;
mod pagination;
mod paths;
mod playback_signal;
mod post_process;
#[cfg(target_os = "linux")]
mod pulse;
mod sanitize;
mod secrets;
mod speak_requests;
mod startup_data_guard;
mod telemetry;
mod text_map;
mod tray;
mod tray_labels;
mod tts;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::Manager;

fn main() {
    // Linux: GTK derives the Wayland app_id / X11 WM_CLASS from
    // g_get_prgname() (tao never propagates the gtk app id to the window
    // class), so without this the bare binary's lowercase file name
    // ("copyspeech") leaks into compositors, docks, and .desktop matching.
    #[cfg(target_os = "linux")]
    glib::set_prgname(Some("CopySpeech"));

    // Move legacy CopySpeak data roots before anything reads or writes them.
    paths::migrate_legacy_data_dirs();

    if let Err(e) = logging::init_logging() {
        eprintln!("Failed to initialize logging: {}", e);
    }

    startup_data_guard::exit_on_failure();

    // Identify the process to the Windows taskbar before any window is created.
    tray::set_windows_app_user_model_id();

    // Linux: stay on the native Wayland backend so the HUD can use
    // wlr-layer-shell for positioning (see hud_layershell.rs) and the window
    // renders at the output's real scale instead of through XWayland. Do NOT
    // set WEBKIT_DISABLE_COMPOSITING_MODE: it forces WebKitGTK software
    // compositing, which makes the whole UI repaint on the CPU and tanks
    // frame rate. If a hybrid NVIDIA setup shows a blank/black webview,
    // WEBKIT_DISABLE_DMABUF_RENDERER=1 is the targeted workaround.

    // Load the adjacent .env or the old Windows installation's fallback.
    secrets::load_dotenv();

    // uv and its tool shims (edge-tts, kokoro-tts, pocket-tts) install into uv's
    // folders (see uv_candidates). A running process keeps the PATH it launched
    // with, so this adds those folders at startup. An in-app uv install refreshes
    // PATH again (see spawn_streamed).
    commands::augment_path_for_local_engines();

    tauri::Builder::default()
        .setup(|app| {
            // --- Load config ---
            // Capture first-run state before config loading can migrate/save it.
            let has_config = config::config_path().exists();
            let cfg = config::load_or_default();
            let start_minimized = cfg.general.start_minimized;
            let show_tray_icon = cfg.general.show_tray_icon;
            let listen_enabled = cfg.trigger.listen_enabled;
            let launch_on_login = cfg.general.launch_on_login;
            tts::local_daemon::set_idle_timeout(cfg.tts.daemon_idle_timeout_secs);
            app.manage(std::sync::Mutex::new(cfg));

            // --- Move the 0.2.x launch-on-login entry to the CopySpeech name ---
            if let Err(e) = autostart::migrate_legacy_autostart(launch_on_login) {
                log::warn!("[autostart] legacy entry migration failed: {e}");
            }

            // Register the bundled browser companion host.
            match tauri::Manager::path(app).resource_dir() {
                Ok(resource_dir) => {
                    let registered =
                        browser_registration::ensure_browser_registrations(&resource_dir);
                    if let Err(e) = registered {
                        log::warn!("[browser] Browser companion registration failed: {e}");
                    }
                }
                Err(e) => log::warn!("[browser] resource dir unavailable: {e}"),
            }

            // --- Init audio player with saved config ---
            let app_handle = app.handle().clone();
            let mut player = audio::AudioPlayer::new(app_handle);
            // Apply saved mode from config
            {
                let cfg = app.state::<std::sync::Mutex<config::AppConfig>>();
                let cfg = cfg.lock().unwrap();
                player.set_mode(cfg.playback.on_retrigger.clone());
            }
            app.manage(std::sync::Mutex::new(player));

            // --- Init speech history log ---
            let history = history::load();
            app.manage(std::sync::Mutex::new(history));

            // --- Init history manager (centralized history operations) ---
            let history_manager = history_manager::HistoryManager::new();
            app.manage(std::sync::Mutex::new(history_manager));

            // --- Init fragment queue (for sequential TTS playback) ---
            app.manage(std::sync::Mutex::new(fragment_queue::FragmentQueue::new()));

            // --- Init telemetry (synthesis timing data for ETA) ---
            let telemetry = telemetry::load();
            app.manage(std::sync::Mutex::new(telemetry));

            // --- Init listening state (shared with clipboard thread) ---
            let is_listening = Arc::new(AtomicBool::new(listen_enabled));
            app.manage(is_listening.clone());

            // --- Init Job status ---
            app.manage(tray::JobStatus {
                is_synthesizing: AtomicBool::new(false),
            });

            // --- Init global synthesis lock ---
            app.manage(tokio::sync::Mutex::new(()));

            // --- Init browser bridge ---
            let bridge = browser_bridge::BrowserBridge::new();
            app.manage(bridge);

            app.manage(hotkey::HotkeyError::default());

            // --- Build the tray and its window hooks; the tray decides start visibility ---
            let tray_available = tray::build(app.handle(), show_tray_icon)?;
            let start_hidden =
                tray::should_start_hidden(has_config, start_minimized, tray_available);
            tray::set_available(app.handle(), tray_available);

            // --- Create the configured windows after all IPC state is managed ---
            // tauri.conf.json sets `create: false`. Tauri creates config windows
            // before this closure runs, and WebView2 creation pumps messages, so
            // the first window's startup IPC can reach a command before
            // `app.manage` ran ("state not managed"). Build them only now.
            for window_config in app.config().app.windows.clone() {
                tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?.build()?;
            }

            // --- Wayland: layer-surface HUD, configured before its first map ---
            #[cfg(target_os = "linux")]
            hud_layershell::configure_at_startup(app);

            tray::attach_window_events(app.handle());

            #[cfg(not(target_os = "macos"))]
            hud::park_at_startup(app.handle());

            if start_hidden {
                tray::hide_main_window(app.handle());
            } else {
                tray::show_main_window(app.handle());
            }
            tray::refresh(app.handle());
            log::info!("[Startup] hidden={start_hidden}, tray_available={tray_available}");

            // --- Warm the active local engine so the first utterance skips the model load ---
            // Off-thread: nothing below depends on it, and it holds the config mutex.
            {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    let cfg = app_handle.state::<std::sync::Mutex<config::AppConfig>>();
                    let tts = cfg.lock().unwrap().tts.clone();
                    commands::prewarm_active_profile(&tts);
                });
            }

            // --- Start local control server for trusted localhost integrations (Pi, etc.) ---
            control_server::start(app.handle().clone());

            // --- Start clipboard watcher (background thread) ---
            let app_handle = app.handle().clone();
            let is_listening_clone = is_listening.clone();
            std::thread::spawn(move || {
                clipboard::run_clipboard_listener(app_handle, is_listening_clone);
            });

            // --- Register global hotkey ---
            let hotkey_config = {
                let cfg = app.state::<std::sync::Mutex<config::AppConfig>>();
                let cfg = cfg.lock().unwrap();
                cfg.effective_hotkey()
            };

            if let Err(e) = hotkey::register(app.handle(), &hotkey_config) {
                log::warn!("Failed to register initial hotkey: {}", e);
            }

            #[cfg(target_os = "linux")]
            hud::listen_for_stop(app.handle());
            playback_signal::listen(app.handle());
            audio_duck::listen(app.handle());
            audio_route::start(app.handle());
            // A previous run may have crashed while ducked.
            crate::audio_duck::restore_leftover();
            // --- Start history cleanup service ---
            let app_handle_for_cleanup = app.handle().clone();
            history::start_cleanup_service(app_handle_for_cleanup);

            // --- Start browser bridge ---
            let app_handle_for_bridge = app.handle().clone();
            if let Err(e) = browser_bridge::start_browser_bridge(app_handle_for_bridge) {
                log::error!("Failed to start browser bridge: {}", e);
            }

            log::info!("CopySpeech started");
            Ok(())
        })
        .plugin(hotkey::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            #[cfg(target_os = "macos")]
            tray::recover(app);
            tray::show_main_window(app);
        }))
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "linux")]
            bluetooth::reserve_bluetooth,
            #[cfg(target_os = "linux")]
            bluetooth::play_bluetooth,
            #[cfg(target_os = "linux")]
            bluetooth::stop_bluetooth,
            tray::set_tray_playback_state,
            commands::get_config,
            commands::get_saved_locale,
            commands::set_config,
            commands::get_hotkey_error,
            commands::get_hotkey_binding_target,
            commands::reset_config,
            commands::config_exists,
            commands::get_onboarding_status,
            commands::complete_onboarding,
            commands::get_companion_setup_state,
            commands::start_companion_setup,
            commands::copy_companion_text,
            commands::reveal_companion_folder,
            commands::speak_now,
            commands::regenerate_now,
            commands::speak_queued,
            commands::abort_synthesis,
            commands::stop_speaking,
            commands::toggle_pause,
            commands::skip_forward,
            commands::skip_backward,
            commands::set_playback_speed,
            commands::get_playback_state,
            commands::set_listening,
            commands::get_listening,
            commands::get_clipboard_content,
            commands::set_volume,
            commands::set_debug_mode,
            commands::get_logs,
            commands::get_logs_path,
            commands::get_history,
            commands::rename_history_reading,
            commands::clear_history,
            commands::test_tts_engine,
            commands::check_elevenlabs_credentials,
            commands::check_cartesia_credentials,
            commands::check_fish_credentials,
            commands::check_xai_credentials,
            commands::check_mistral_credentials,
            commands::check_openai_credentials,
            commands::has_engine_credentials,
            commands::get_env_key_sources,
            commands::check_post_process_credentials,
            commands::get_queue_state,
            commands::get_queue_fragments,
            commands::skip_to_fragment,
            commands::stop_queue,
            commands::clear_queue,
            commands::play_history_entry,
            commands::show_hud_for_playback,
            commands::test_show_hud,
            commands::speak_history_entry,
            commands::copy_history_entry_text,
            commands::delete_history_entry,
            commands::list_history,
            commands::search_history,
            commands::get_history_with_metadata,
            commands::get_history_statistics,
            commands::get_file_tracking,
            commands::get_history_unique_engines,
            commands::get_history_unique_voices,
            commands::get_history_unique_tags,
            commands::get_history_date_range,
            commands::run_history_cleanup,
            commands::get_entry_by_file_path,
            commands::verify_file_exists,
            commands::verify_all_files,
            commands::get_orphaned_files,
            commands::get_missing_files,
            commands::unlink_file,
            commands::get_file_metadata,
            commands::is_file_tracked,
            commands::validate_config,
            commands::save_text_file,
            commands::get_history_batch,
            commands::delete_history_batch,
            commands::play_history_batch,
            commands::trigger_update_check,
            // Profiles
            commands::set_active_profile,
            commands::speak_now_with_profile,
            // Engine catalog & installers
            commands::list_tts_engines,
            commands::supports_emote_tags,
            commands::list_tts_voices,
            commands::preview_voice,
            commands::get_cached_voices,
            commands::install_engine,
            commands::uninstall_engine,
            commands::engine_status,
            commands::engine_runtime_status,
            commands::test_tts_engine_config,
            commands::test_local_engine,
            // Post-processing models
            commands::list_post_process_models,
            commands::get_builtin_post_process_templates,
            // Browser companion bridge (commands live in browser_bridge.rs)
            crate::browser_bridge::browser_reading_progress,
            crate::browser_bridge::browser_reading_finished,
            // Live caption snapshot for the control server's GET /status
            crate::playback_signal::report_playback_caption,
        ])
        .build(tauri::generate_context!())
        .expect("error while building CopySpeech")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => {
                tts::local_daemon::shutdown();
                crate::audio_duck::restore_blocking();
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                tray::recover(app);
                tray::show_main_window(app);
            }
            _ => {
                let _ = app;
            }
        });
}
