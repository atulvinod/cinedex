mod commands;
mod db;
mod error;
mod fingerprint;
mod indexer;
mod library;
mod media;
mod player;
mod query;
mod srt;
mod state;
mod tools;

use state::{AppState, Shared};
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let thumbs_dir = data_dir.join("thumbs");
            std::fs::create_dir_all(&thumbs_dir)?;
            let conn = db::open(&data_dir.join("library.db"))?;
            let shared = Arc::new(Shared::new(conn, thumbs_dir));
            let indexer = indexer::spawn(shared.clone(), app.handle().clone());
            app.manage(AppState { shared, indexer });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::list_drives,
            commands::fs::list_dir,
            commands::fs::list_subfolders,
            commands::fs::reveal_in_explorer,
            commands::library::get_video,
            commands::library::index_paths,
            commands::library::set_watched,
            commands::library::list_tags,
            commands::library::create_tag,
            commands::library::update_tag,
            commands::library::delete_tag,
            commands::library::merge_tags,
            commands::library::add_tags,
            commands::library::remove_tags,
            commands::library::tag_folder,
            commands::library::videos_by_tag,
            commands::library::search,
            commands::library::get_home,
            commands::library::remove_from_history,
            commands::library::clear_history,
            commands::player::play,
            commands::settings::get_settings,
            commands::settings::set_settings,
            commands::settings::tool_status,
            commands::settings::thumbnail_cache_size,
            commands::settings::clear_thumbnail_cache,
            commands::settings::list_favorites,
            commands::settings::add_favorite,
            commands::settings::remove_favorite,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
