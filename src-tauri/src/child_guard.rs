//! Tie long-lived helper processes to CopySpeech's lifetime (Linux only).
//!
//! Linux does not stop children when their parent exits, so `wl-paste --watch`
//! and `pactl subscribe` outlived the app. From an AppImage they also inherit
//! the runtime's keep-alive pipe, which left one FUSE mount behind per launch.

use std::os::unix::process::CommandExt;
use std::process::Command;

/// Ask the kernel to send `SIGTERM` to the child when its parent goes away,
/// including on a crash or `kill`, where no exit handler runs.
///
/// The signal follows the spawning *thread*, so spawn only from a thread that
/// lasts as long as the child is wanted.
pub fn die_with_parent(command: &mut Command) -> &mut Command {
    // SAFETY: the closure runs between fork and exec and only makes the
    // async-signal-safe `prctl` call.
    unsafe {
        command.pre_exec(|| {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;

    #[test]
    fn child_is_terminated_when_its_spawning_thread_exits() {
        let mut child = std::thread::spawn(|| {
            die_with_parent(Command::new("sleep").arg("30"))
                .spawn()
                .expect("spawn sleep")
        })
        .join()
        .expect("spawner thread");

        let status = child.wait().expect("wait");
        assert_eq!(status.signal(), Some(libc::SIGTERM));
    }
}
