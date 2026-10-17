use crate::drives::{self, DriveUsage, RepointCheck};
use crate::error::{Error, Result};
use crate::state::AppState;
use std::path::Path;
use tauri::State;

fn connected(letter: &str) -> bool {
    Path::new(&format!("{letter}\\")).exists()
}

/// Repairs only apply to drives that aren't connected; a connected drive's entries are live.
fn require_offline(letter: &str) -> Result<()> {
    if connected(letter) {
        return Err(Error::msg(format!("{letter} is connected; this only applies to drives that aren't")));
    }
    Ok(())
}

#[tauri::command]
pub async fn drive_overview(state: State<'_, AppState>) -> Result<Vec<DriveUsage>> {
    drives::overview(&state.shared.db(), connected)
}

#[tauri::command]
pub async fn check_repoint(state: State<'_, AppState>, from: String, to: String) -> Result<RepointCheck> {
    let (from, to) = (drives::parse_letter(&from)?, drives::parse_letter(&to)?);
    require_offline(&from)?;
    if !connected(&to) {
        return Err(Error::msg(format!("{to} isn't connected")));
    }
    drives::repoint_check(&state.shared.db(), &from, &to, |p| p.exists())
}

#[tauri::command]
pub async fn repoint_drive(state: State<'_, AppState>, from: String, to: String) -> Result<usize> {
    let (from, to) = (drives::parse_letter(&from)?, drives::parse_letter(&to)?);
    require_offline(&from)?;
    if from == to || !connected(&to) {
        return Err(Error::msg(format!("Pick a different, connected drive than {from}")));
    }
    drives::repoint(&mut state.shared.db(), &from, &to)
}

#[tauri::command]
pub async fn forget_drive(state: State<'_, AppState>, letter: String) -> Result<usize> {
    let letter = drives::parse_letter(&letter)?;
    require_offline(&letter)?;
    drives::forget_drive(&state.shared.db(), &state.shared.thumbs_dir, &letter)
}
