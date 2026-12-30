//! One cancellable batch output. Reserve before rendering so a late IPC
//! payload cannot resurrect a stopped fragment.
use std::{process::Stdio, sync::Mutex};
use tokio::{io::AsyncWriteExt, process::Command, task::AbortHandle};

struct Session {
    id: String,
    task: Option<AbortHandle>,
}
static ACTIVE: Mutex<Option<Session>> = Mutex::new(None);

#[tauri::command]
pub fn reserve_bluetooth(id: String) -> bool {
    if !crate::pulse::default_sink().is_some_and(|s| s.starts_with("bluez_")) {
        return false;
    }
    let old = ACTIVE.lock().unwrap().replace(Session { id, task: None });
    if let Some(task) = old.and_then(|s| s.task) {
        task.abort();
    }
    true
}

#[tauri::command]
pub fn stop_bluetooth(id: String) {
    let mut active = ACTIVE.lock().unwrap();
    if active.as_ref().is_some_and(|s| s.id == id) {
        if let Some(task) = active.take().and_then(|s| s.task) {
            task.abort();
        }
    }
}

#[tauri::command]
pub async fn play_bluetooth(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let headers = request.headers();
    let id = headers
        .get("x-play-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing id")?;
    let volume = headers
        .get("x-volume")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v <= 65536)
        .ok_or("invalid volume")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected WAV".into());
    };
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Err("invalid WAV".into());
    }
    let task = {
        let mut active = ACTIVE.lock().unwrap();
        let session = active
            .as_mut()
            .filter(|s| s.id == id && s.task.is_none())
            .ok_or("cancelled")?;
        let wav = bytes.clone();
        let task = tokio::spawn(async move {
            let mut command = Command::new("paplay");
            command
                .arg("--client-name=CopySpeech")
                .arg(format!("--volume={volume}"))
                .kill_on_drop(true)
                .stdin(Stdio::piped());
            // Quitting does not drop this task, so kill_on_drop alone would
            // leave paplay speaking after the app is gone.
            #[cfg(target_os = "linux")]
            crate::child_guard::die_with_parent(command.as_std_mut());
            let mut child = command.spawn().map_err(|e| e.to_string())?;
            child
                .stdin
                .take()
                .unwrap()
                .write_all(&wav)
                .await
                .map_err(|e| e.to_string())?;
            let status = child.wait().await.map_err(|e| e.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(status.to_string())
            }
        });
        session.task = Some(task.abort_handle());
        task
    };
    let result = task.await;
    stop_bluetooth(id.to_owned());
    result.map_err(|e| e.to_string())?
}
