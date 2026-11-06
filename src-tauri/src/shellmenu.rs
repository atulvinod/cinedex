//! "Add to Cinedex watchlist" in Explorer's right-click menu, for folders and video files, and
//! "Add this folder to Cinedex watchlist" when right-clicking the empty space of an open folder.
//!
//! These are classic menu entries for this user only (no admin rights): on Windows 11 they appear
//! under "Show more options". Each selected item starts `cinedex.exe --watchlist-add <path>`; the
//! running Cinedex (or one started quietly in the tray) collects them.

/// Command-line flag the menu entry uses; the paths follow it.
pub const WATCHLIST_FLAG: &str = "--watchlist-add";

/// Paths given after [`WATCHLIST_FLAG`], if it's there.
pub fn watchlist_args(args: &[String]) -> Option<Vec<std::path::PathBuf>> {
    let at = args.iter().position(|a| a == WATCHLIST_FLAG)?;
    Some(args[at + 1..].iter().filter(|a| !a.is_empty()).map(Into::into).collect())
}

#[cfg(windows)]
mod imp {
    use crate::error::{Error, Result};
    use crate::srt::VIDEO_EXTS;
    use windows_sys::Win32::System::Registry::{RegDeleteTreeW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};

    const VERB: &str = "CinedexWatchlist";
    const LABEL: &str = "Add to Cinedex watchlist";
    const BACKGROUND_LABEL: &str = "Add this folder to Cinedex watchlist";
    /// The open folder's background menu; `%V` is that folder.
    const BACKGROUND_KEY: &str = r"Software\Classes\Directory\Background\shell\CinedexWatchlist";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Where the entry lives: folders, then each video type.
    fn keys() -> Vec<String> {
        std::iter::once(format!(r"Software\Classes\Directory\shell\{VERB}"))
            .chain(VIDEO_EXTS.iter().map(|e| format!(r"Software\Classes\SystemFileAssociations\.{e}\shell\{VERB}")))
            .collect()
    }

    /// Every key the entries add, for removing them.
    fn all_keys() -> Vec<String> {
        keys().into_iter().chain(std::iter::once(BACKGROUND_KEY.to_string())).collect()
    }

    fn exe() -> Result<String> {
        Ok(std::env::current_exe()?.display().to_string())
    }

    /// `target` is `%1` (the clicked item) or `%V` (the open folder).
    fn command_for(target: &str) -> Result<String> {
        Ok(format!("\"{}\" {} \"{target}\"", exe()?, super::WATCHLIST_FLAG))
    }

    fn command() -> Result<String> {
        command_for("%1")
    }

    fn set_value(key: &str, name: Option<&str>, value: &str) -> Result<()> {
        let (key, data) = (wide(key), wide(value));
        let name = name.map(wide);
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
                REG_SZ,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if status == 0 {
            Ok(())
        } else {
            Err(Error::msg(format!("Couldn't add the Explorer menu entry (error {status})")))
        }
    }

    fn get_default(key: &str) -> Option<String> {
        let key = wide(key);
        let mut buf = vec![0u16; 2048];
        let mut bytes = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), std::ptr::null(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut bytes)
        };
        if status != 0 {
            return None;
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..len]))
    }

    /// On when the folder entry exists and starts this copy of Cinedex.
    pub fn enabled() -> bool {
        let key = format!(r"Software\Classes\Directory\shell\{VERB}\command");
        get_default(&key).is_some_and(|c| command().is_ok_and(|want| c.eq_ignore_ascii_case(&want)))
    }

    pub fn set(enabled: bool) -> Result<()> {
        if enabled {
            let (exe, command) = (exe()?, command()?);
            for key in keys() {
                set_value(&key, Some("MUIVerb"), LABEL)?;
                set_value(&key, Some("Icon"), &format!("\"{exe}\",0"))?;
                set_value(&format!(r"{key}\command"), None, &command)?;
            }
            set_value(BACKGROUND_KEY, Some("MUIVerb"), BACKGROUND_LABEL)?;
            set_value(BACKGROUND_KEY, Some("Icon"), &format!("\"{exe}\",0"))?;
            set_value(&format!(r"{BACKGROUND_KEY}\command"), None, &command_for("%V")?)?;
        } else {
            for key in all_keys() {
                let key = wide(&key);
                // Missing already (2) is fine.
                let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr()) };
                if status != 0 && status != 2 {
                    return Err(Error::msg(format!("Couldn't remove the Explorer menu entry (error {status})")));
                }
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn enabled() -> bool {
        false
    }
    pub fn set(_: bool) -> crate::error::Result<()> {
        Err(crate::error::Error::msg("The Explorer menu entry is only available on Windows"))
    }
}

pub use imp::{enabled, set};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_paths_after_the_flag() {
        let args: Vec<String> = ["cinedex.exe", "--watchlist-add", "F:\\Movies\\a.mkv", "G:\\Shows"].map(String::from).to_vec();
        assert_eq!(watchlist_args(&args).unwrap(), vec![std::path::PathBuf::from("F:\\Movies\\a.mkv"), "G:\\Shows".into()]);
        assert!(watchlist_args(&["cinedex.exe".to_string(), "--background".to_string()]).is_none());
    }
}
