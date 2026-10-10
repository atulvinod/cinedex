//! PotPlayer via its window-message API: `SendMessage(hwnd, WM_USER, code, 0)`
//! on the `PotPlayer64` window returns times in milliseconds.
use super::{PlayRequest, Session};
use crate::error::{Error, Result};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::thread;
use std::time::Duration;

const WM_USER: u32 = 0x0400;
const POT_GET_TOTAL_TIME: usize = 0x5002;
const POT_GET_CURRENT_TIME: usize = 0x5004;
const POT_GET_PLAY_STATUS: usize = 0x5006;
/// Play status reported while a file is open; 2 = playing, 1 = paused.
const STATUS_PAUSED: isize = 1;

pub struct Handle {
    child: Child,
}

/// `/seek` takes `hh:mm:ss.ms`.
fn seek_arg(seconds: f64) -> String {
    let ms = (seconds * 1000.0).round() as u64;
    format!(
        "/seek={:02}:{:02}:{:02}.{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub fn spawn(exe: &PathBuf, req: &PlayRequest) -> Result<Handle> {
    let mut cmd = Command::new(exe);
    // `/new` ignores PotPlayer's single-instance setting, so we get our own process to track.
    cmd.arg(&req.path).arg("/new");
    if req.start_s > 0.0 {
        cmd.arg(seek_arg(req.start_s));
    }
    if let Some(sub) = &req.subtitle {
        // PotPlayer expects `/sub="path"` with the quotes inside the switch.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format!("/sub=\"{}\"", sub.display()));
        }
        #[cfg(not(windows))]
        cmd.arg(format!("/sub={}", sub.display()));
    }
    let child = cmd.spawn().map_err(|e| Error::msg(format!("Failed to start PotPlayer: {e}")))?;
    Ok(Handle { child })
}

impl Handle {
    /// Polls PotPlayer every 2s until it exits.
    pub fn track(mut self, session: &mut Session) {
        let pid = self.child.id();
        let mut hwnd = None;
        let mut first_total: Option<isize> = None;
        let mut reached_end = false;
        loop {
            if !matches!(self.child.try_wait(), Ok(None)) {
                break;
            }
            if hwnd.map_or(true, |h| !win::is_window(h)) {
                hwnd = win::find_window(pid, "PotPlayer");
            }
            if let Some(h) = hwnd {
                let status = win::send(h, POT_GET_PLAY_STATUS);
                let total = win::send(h, POT_GET_TOTAL_TIME);
                let current = win::send(h, POT_GET_CURRENT_TIME);
                if status >= STATUS_PAUSED && total > 0 {
                    // PotPlayer may move on to the next file in the folder when this one ends.
                    // Stop recording once the length changes or playback restarts after the end.
                    let other_file = first_total.is_some_and(|t| (t - total).abs() > 1000);
                    let restarted = reached_end && current < total / 20;
                    if other_file || restarted {
                        break;
                    }
                    first_total.get_or_insert(total);
                    reached_end |= current as f64 >= total as f64 * 0.95;
                    session.report(Some(current as f64 / 1000.0), Some(total as f64 / 1000.0));
                }
            }
            thread::sleep(Duration::from_secs(2));
        }
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindow, SendMessageW,
    };

    struct Search {
        pid: u32,
        prefix: &'static str,
        found: Option<isize>,
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == search.pid {
            let mut buf = [0u16; 128];
            let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            let class = String::from_utf16_lossy(&buf[..len.max(0) as usize]);
            // The main window's class is e.g. "PotPlayer64"; skip "PotShadowWnd" etc.
            if class.starts_with(search.prefix) && !class.contains("Shadow") {
                search.found = Some(hwnd as isize);
                return 0;
            }
        }
        1
    }

    pub fn find_window(pid: u32, prefix: &'static str) -> Option<isize> {
        let mut search = Search { pid, prefix, found: None };
        unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
        search.found
    }

    pub fn is_window(hwnd: isize) -> bool {
        unsafe { IsWindow(hwnd as HWND) != 0 }
    }

    pub fn send(hwnd: isize, code: usize) -> isize {
        unsafe { SendMessageW(hwnd as HWND, super::WM_USER, code, 0) }
    }
}

#[cfg(not(windows))]
mod win {
    pub fn find_window(_: u32, _: &'static str) -> Option<isize> {
        None
    }
    pub fn is_window(_: isize) -> bool {
        false
    }
    pub fn send(_: isize, _: usize) -> isize {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::seek_arg;

    #[test]
    fn formats_seek_time() {
        assert_eq!(seek_arg(0.5), "/seek=00:00:00.500");
        assert_eq!(seek_arg(3725.25), "/seek=01:02:05.250");
    }
}
