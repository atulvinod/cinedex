use crate::state::get_setting;
use rusqlite::Connection;
use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    PotPlayer,
    Mpv,
    Vlc,
    Ffmpeg,
    Ffprobe,
}

impl Tool {
    pub const ALL: [Tool; 5] = [Tool::PotPlayer, Tool::Vlc, Tool::Mpv, Tool::Ffmpeg, Tool::Ffprobe];

    pub fn name(self) -> &'static str {
        match self {
            Tool::PotPlayer => "potplayer",
            Tool::Mpv => "mpv",
            Tool::Vlc => "vlc",
            Tool::Ffmpeg => "ffmpeg",
            Tool::Ffprobe => "ffprobe",
        }
    }

    pub fn setting_key(self) -> String {
        format!("{}_path", self.name())
    }

    /// Executable names to look up on PATH.
    fn exe_names(self) -> &'static [&'static str] {
        match self {
            Tool::PotPlayer => &["PotPlayerMini64", "PotPlayer64", "PotPlayerMini", "PotPlayer"],
            Tool::Mpv => &["mpv"],
            Tool::Vlc => &["vlc"],
            Tool::Ffmpeg => &["ffmpeg"],
            Tool::Ffprobe => &["ffprobe"],
        }
    }

    fn well_known(self) -> Vec<PathBuf> {
        let mut out = Vec::new();
        let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
        match self {
            Tool::PotPlayer => {
                for k in ["ProgramFiles", "ProgramFiles(x86)"] {
                    if let Some(p) = env(k) {
                        for exe in ["PotPlayerMini64.exe", "PotPlayer64.exe", "PotPlayerMini.exe", "PotPlayer.exe"] {
                            out.push(p.join("DAUM\\PotPlayer").join(exe));
                            out.push(p.join("PotPlayer").join(exe));
                        }
                    }
                }
            }
            Tool::Vlc => {
                for k in ["ProgramFiles", "ProgramFiles(x86)"] {
                    if let Some(p) = env(k) {
                        out.push(p.join("VideoLAN\\VLC\\vlc.exe"));
                    }
                }
            }
            Tool::Mpv => {
                if let Some(p) = env("ProgramFiles") {
                    out.push(p.join("mpv\\mpv.exe"));
                }
                if let Some(p) = env("USERPROFILE") {
                    out.push(p.join("scoop\\apps\\mpv\\current\\mpv.exe"));
                }
            }
            _ => {}
        }
        out
    }
}

/// Resolve a tool: explicit setting, then PATH, then well-known install locations.
pub fn resolve(conn: &Connection, tool: Tool) -> Option<PathBuf> {
    if let Some(p) = get_setting(conn, &tool.setting_key()).map(PathBuf::from) {
        if p.is_file() {
            return Some(p);
        }
    }
    tool.exe_names()
        .iter()
        .find_map(|n| which::which(n).ok())
        .or_else(|| tool.well_known().into_iter().find(|p| p.is_file()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub name: String,
    pub path: Option<String>,
    pub configured: Option<String>,
}

pub fn status(conn: &Connection) -> Vec<ToolStatus> {
    Tool::ALL
        .iter()
        .map(|&t| ToolStatus {
            name: t.name().to_string(),
            path: resolve(conn, t).map(|p| p.to_string_lossy().to_string()),
            configured: get_setting(conn, &t.setting_key()),
        })
        .collect()
}

/// A command that won't flash a console window on Windows.
pub fn hidden_command(program: &PathBuf) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}
