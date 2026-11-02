//! Starting with Windows: a `Run` entry for this user that opens Cinedex in the tray
//! (`--background`) to carry on indexing, and quits when there's nothing left to do.

/// Command-line flag for the quiet start at sign-in.
pub const BACKGROUND_FLAG: &str = "--background";
/// At sign-in, wait this long before indexing: drives are spinning up and Windows is busy.
pub const SIGN_IN_DELAY: std::time::Duration = std::time::Duration::from_secs(60);

static INDEX_FROM: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// Hold back the indexers until `delay` from now (called once, at a background start).
pub fn delay_indexing(delay: std::time::Duration) {
    let _ = INDEX_FROM.set(std::time::Instant::now() + delay);
}

/// Time left before indexing may start.
pub fn indexing_wait() -> std::time::Duration {
    INDEX_FROM.get().map(|t| t.saturating_duration_since(std::time::Instant::now())).unwrap_or_default()
}

#[cfg(windows)]
mod imp {
    use crate::error::{Error, Result};
    use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};

    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const VALUE: &str = "Cinedex";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// What the entry should say: this program, started quietly.
    fn command() -> Result<String> {
        let exe = std::env::current_exe()?;
        Ok(format!("\"{}\" {}", exe.display(), super::BACKGROUND_FLAG))
    }

    fn current() -> Option<String> {
        let (key, value) = (wide(RUN_KEY), wide(VALUE));
        let mut buf = vec![0u16; 2048];
        let mut bytes = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut bytes)
        };
        if status != 0 {
            return None;
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    /// On when the entry exists and points at this copy of Cinedex.
    pub fn enabled() -> bool {
        current().is_some_and(|c| command().is_ok_and(|want| c.eq_ignore_ascii_case(&want)))
    }

    pub fn set(enabled: bool) -> Result<()> {
        let (key, value) = (wide(RUN_KEY), wide(VALUE));
        let status = if enabled {
            let data = wide(&command()?);
            unsafe {
                RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), REG_SZ, data.as_ptr().cast(), (data.len() * 2) as u32)
            }
        } else {
            match unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) } {
                2 => 0, // ERROR_FILE_NOT_FOUND: already off
                s => s,
            }
        };
        if status == 0 {
            Ok(())
        } else {
            Err(Error::msg(format!("Couldn't change the Windows startup setting (error {status})")))
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn enabled() -> bool {
        false
    }
    pub fn set(_: bool) -> crate::error::Result<()> {
        Err(crate::error::Error::msg("Starting with the system is only available on Windows"))
    }
}

pub use imp::{enabled, set};
