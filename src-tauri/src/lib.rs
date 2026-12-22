mod autostart;
mod backup;
mod clip;
mod commands;
mod db;
mod download;
mod drives;
mod details;
mod duplicates;
mod face_model;
mod faces;
mod similar;
mod sublinks;
mod error;
mod fingerprint;
mod indexer;
mod legacy;
mod library;
mod media;
mod missing;
mod player;
mod query;
mod rename;
mod shellmenu;
mod srt;
mod stats;
mod state;
mod tools;
mod visual;
mod watcher;

use state::{AppState, Shared};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Listener, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder, WindowEvent};

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Size of the tray flyout, in logical pixels.
const FLYOUT: (f64, f64) = (340.0, 348.0);

/// When the flyout last hid itself, so the click on the tray icon that took focus away from it
/// doesn't open it straight back up.
static FLYOUT_HIDDEN_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// The PowerToys-style panel above the tray icon: indexing progress, Open and Quit.
fn toggle_flyout(app: &AppHandle, icon: tauri::Rect) {
    if let Some(w) = app.get_webview_window("tray") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
            return;
        }
    }
    let just_hid = FLYOUT_HIDDEN_AT
        .lock()
        .ok()
        .and_then(|t| *t)
        .is_some_and(|t| t.elapsed() < std::time::Duration::from_millis(300));
    if just_hid {
        return;
    }
    let window = match app.get_webview_window("tray") {
        Some(w) => w,
        None => {
            let Ok(w) = WebviewWindowBuilder::new(app, "tray", WebviewUrl::default())
                .title("Cinedex")
                .inner_size(FLYOUT.0, FLYOUT.1)
                .resizable(false)
                .decorations(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .shadow(true)
                .visible(false)
                .build()
            else {
                return;
            };
            w
        }
    };
    // Centred over the icon, on whichever side of the screen the taskbar is.
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = icon.position.to_physical::<f64>(scale);
    let size = icon.size.to_physical::<f64>(scale);
    let (w, h) = (FLYOUT.0 * scale, FLYOUT.1 * scale);
    let gap = 10.0 * scale;
    let (cx, cy) = (pos.x + size.width / 2.0, pos.y + size.height / 2.0);
    let (mut x, mut y) = (cx - w / 2.0, pos.y - h - gap);
    if let Ok(Some(m)) = window.monitor_from_point(cx, cy) {
        let area = m.work_area();
        let (left, top) = (area.position.x as f64, area.position.y as f64);
        let (right, bottom) = (left + area.size.width as f64, top + area.size.height as f64);
        x = x.clamp(left + gap, (right - w - gap).max(left));
        y = if cy > top + (bottom - top) / 2.0 { bottom - h - gap } else { top + gap };
    }
    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.show();
    let _ = window.set_focus();
}

/// Paths from Explorer's "Add to Cinedex watchlist", gathered for a moment: selecting several items
/// starts one Cinedex per item, and they all arrive here.
static WATCHLIST_INBOX: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());
static INBOX_SCHEDULED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn queue_for_watchlist(app: &AppHandle, paths: Vec<std::path::PathBuf>) {
    use std::sync::atomic::Ordering;
    if let Ok(mut inbox) = WATCHLIST_INBOX.lock() {
        inbox.extend(paths);
    }
    if INBOX_SCHEDULED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // Wait for the rest of a multi-item selection, and for startup if Cinedex was just opened.
        std::thread::sleep(std::time::Duration::from_millis(800));
        while app.try_state::<AppState>().is_none() {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        INBOX_SCHEDULED.store(false, Ordering::SeqCst);
        let paths: Vec<std::path::PathBuf> = WATCHLIST_INBOX.lock().map(|mut i| std::mem::take(&mut *i)).unwrap_or_default();
        if paths.is_empty() {
            return;
        }
        let state = app.state::<AppState>();
        let message = match commands::watchlist::add_paths(&state.shared, &paths) {
            Ok(intake) => {
                state.indexer.ensure_file_media(intake.new_files.clone());
                let _ = app.emit("watchlist-changed", ());
                commands::watchlist::intake_message(&intake)
            }
            Err(e) => format!("Couldn't add to your watchlist: {e}"),
        };
        use tauri_plugin_notification::NotificationExt;
        let _ = app.notification().builder().title("Cinedex").body(message).show();
    });
}

#[tauri::command]
fn tray_open_main(app: AppHandle) {
    if let Some(w) = app.get_webview_window("tray") {
        let _ = w.hide();
    }
    show_main(&app);
}

#[tauri::command]
fn tray_quit(app: AppHandle) {
    app.exit(0);
}

/// A tray icon: a click shows indexing progress (the flyout); right-click has Open and Quit.
fn tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Cinedex", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Cinedex")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                toggle_flyout(tray.app_handle(), rect);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // One Cinedex at a time: a second start hands its arguments over and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(paths) = shellmenu::watchlist_args(&argv) {
                queue_for_watchlist(app, paths);
            } else if !argv.iter().any(|a| a == autostart::BACKGROUND_FLAG) {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        // Native file drags out of the window (e.g. subtitles onto VLC).
        .plugin(tauri_plugin_drag::init())
        .setup(|app| {
            // Started with Windows: stay in the tray, and give the drives a minute before indexing.
            let args: Vec<String> = std::env::args().collect();
            let background = args.iter().any(|a| a == autostart::BACKGROUND_FLAG);
            if background {
                autostart::delay_indexing(autostart::SIGN_IN_DELAY);
            }
            // Keep Explorer's menu entries current (entries added by newer versions, for example).
            if shellmenu::enabled() {
                let _ = shellmenu::set(true);
            }
            // Started from Explorer's menu: add the items quietly from the tray, no window.
            let from_explorer = shellmenu::watchlist_args(&args);
            if let Some(paths) = from_explorer.clone() {
                queue_for_watchlist(app.handle(), paths);
            }
            let data_dir = app.path().app_data_dir()?;
            // Before the first open after the rename, bring over the old "Video Organizer" library.
            legacy::import_library(&data_dir)?;
            let thumbs_dir = data_dir.join("thumbs");
            std::fs::create_dir_all(&thumbs_dir)?;
            let conn = db::open(&data_dir.join("library.db"))?;
            // Clean up any stale pathless records left by interrupted copies/downloads.
            let _ = library::prune_pathless_orphans(&conn, &thumbs_dir);
            // Weekly safety net for the user's labels and history; never blocks startup.
            let backups_dir = data_dir.join("backups");
            let _ = backup::auto_backup(&conn, &backups_dir, std::time::SystemTime::now());
            let shared = Arc::new(Shared::new(conn, thumbs_dir));
            let indexer = indexer::spawn(shared.clone(), app.handle().clone());
            // Keep favorites searchable: rescan them in the background on every start.
            for path in commands::settings::favorite_paths(&shared.db())? {
                if std::path::Path::new(&path).is_dir() {
                    indexer.scan(path.into());
                }
            }
            let handle = app.handle().clone();
            let visual = visual::Visual::start(&data_dir, shared.clone(), Box::new(move |s| {
                let _ = handle.emit("visual-status", s.clone());
            }))?;
            let handle = app.handle().clone();
            let faces = faces::Faces::start(&data_dir, shared.clone(), Box::new(move |s| {
                let _ = handle.emit("faces-status", s.clone());
            }))?;
            // New videos in pinned folders, as soon as they finish copying: indexed like an opened
            // folder's, after which visual search and faces pick them up.
            let watcher = {
                let (db_shared, handle) = (shared.clone(), app.handle().clone());
                watcher::Watcher::start(
                    move || {
                        commands::settings::favorite_paths(&db_shared.db())
                            .unwrap_or_default()
                            .into_iter()
                            .map(std::path::PathBuf::from)
                            .collect()
                    },
                    move |files| {
                        if let Some(state) = handle.try_state::<AppState>() {
                            state.indexer.ensure_file_media(files);
                        }
                    },
                )
            };
            app.manage(AppState { shared, indexer, backups_dir, visual, faces, watcher });
            tray(app)?;
            if !background && from_explorer.is_none() {
                show_main(app.handle());
            }
            // A video's length just became known (e.g. one the watcher found): it can be indexed now.
            let handle = app.handle().clone();
            app.listen_any("media-updated", move |_| {
                let state = handle.state::<AppState>();
                state.visual.wake();
                state.faces.wake();
            });
            // A finished scan may have found new videos: have the indexers look now, before the
            // quit-when-idle check below sees nothing to do.
            let handle = app.handle().clone();
            app.listen_any("scan-status", move |e| {
                let done = serde_json::from_str::<serde_json::Value>(e.payload()).is_ok_and(|s| s["active"] == false);
                if done {
                    let state = handle.state::<AppState>();
                    state.visual.wake();
                    state.faces.wake();
                }
            });
            // With the window closed for background indexing, quit once there's nothing left to do.
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(30));
                let hidden = handle.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true));
                if hidden && !handle.state::<AppState>().busy() {
                    handle.exit(0);
                }
            });
            Ok(())
        })
        // Closing the window while indexing hides it instead; the tray icon brings it back.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } if window.label() == "tray" => {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::CloseRequested { api, .. } => {
                if window.app_handle().state::<AppState>().busy() {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    // The (hidden) flyout would otherwise keep the app running.
                    window.app_handle().exit(0);
                }
            }
            // The flyout goes away when you click anywhere else, like other tray panels.
            WindowEvent::Focused(false) if window.label() == "tray" => {
                let _ = window.hide();
                if let Ok(mut t) = FLYOUT_HIDDEN_AT.lock() {
                    *t = Some(std::time::Instant::now());
                }
            }
            _ => {}
        })
        // Thumbnails are served as `thumb://localhost/<fingerprint>.jpg`
        // (`http://thumb.localhost/...` on Windows), only from the thumbnail cache.
        // Asynchronous so disk reads never stall the WebView2 UI/scroll thread.
        .register_asynchronous_uri_scheme_protocol("thumb", |ctx, request, responder| {
            let name = request.uri().path().trim_start_matches('/').to_string();
            let thumbs_dir = ctx.app_handle().state::<AppState>().shared.thumbs_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(serve_thumbnail(&thumbs_dir, &name));
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::list_drives,
            commands::fs::list_dir,
            commands::fs::list_subfolders,
            commands::fs::folder_previews,
            commands::fs::search_folders,
            commands::fs::folder_subtitles,
            commands::fs::reveal_in_explorer,
            commands::fs::open_in_explorer,
            commands::fs::rename_file,
            commands::fs::delete_files,
            commands::fs::folder_contents,
            commands::fs::delete_folders,
            commands::library::get_video,
            commands::library::index_paths,
            commands::library::set_watched,
            commands::library::ensure_media,
            commands::library::forget_videos,
            commands::library::list_duplicates,
            commands::library::list_similar,
            commands::library::video_details,
            commands::library::preview_frames,
            commands::library::shuffle_rediscover,
            commands::library::link_subtitle,
            commands::library::unlink_subtitle,
            commands::library::dismiss_similar,
            commands::library::merge_videos,
            commands::library::watch_stats,
            commands::library::list_tags,
            commands::library::create_tag,
            commands::library::update_tag,
            commands::library::delete_tag,
            commands::library::merge_tags,
            commands::library::add_tags,
            commands::library::remove_tags,
            commands::library::tag_folders,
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
            commands::settings::scan_folder,
            commands::settings::scan_favorites,
            commands::settings::scan_status,
            commands::drives::drive_overview,
            commands::drives::library_health,
            commands::drives::clean_library_health,
            commands::drives::check_repoint,
            commands::drives::repoint_drive,
            commands::drives::forget_drive,
            commands::drives::find_missing,
            commands::drives::clean_missing,
            commands::backup::backup_status,
            commands::backup::create_backup,
            commands::backup::inspect_backup,
            commands::backup::restore_backup,
            commands::smart::list_smart_labels,
            commands::smart::create_smart_label,
            commands::smart::update_smart_label,
            commands::smart::delete_smart_label,
            commands::watchlist::list_playlists,
            commands::watchlist::create_playlist,
            commands::watchlist::rename_playlist,
            commands::watchlist::delete_playlist,
            commands::watchlist::playlist_memberships,
            commands::watchlist::list_watchlist,
            commands::watchlist::add_to_watchlist,
            commands::watchlist::remove_from_watchlist,
            commands::watchlist::set_watchlist_done,
            commands::watchlist::reorder_watchlist,
            commands::watchlist::clear_watchlist,
            commands::visual::visual_status,
            commands::visual::visual_download_model,
            commands::visual::visual_cancel_download,
            commands::visual::visual_set_enabled,
            commands::visual::visual_start,
            commands::visual::visual_pause,
            commands::visual::visual_stop,
            commands::visual::visual_search,
            commands::visual::visual_similar,
            commands::visual::visual_scan_duplicates,
            tray_open_main,
            commands::settings::get_autostart,
            commands::settings::set_autostart,
            commands::settings::get_shell_menu,
            commands::settings::set_shell_menu,
            tray_quit,
            commands::faces::faces_status,
            commands::faces::faces_download_model,
            commands::faces::faces_cancel_download,
            commands::faces::faces_set_enabled,
            commands::faces::faces_start,
            commands::faces::faces_pause,
            commands::faces::faces_stop,
            commands::faces::list_people,
            commands::faces::get_person,
            commands::faces::person_appearances,
            commands::faces::people_in_video,
            commands::faces::similar_people,
            commands::faces::name_suggestions,
            commands::faces::recently_watched_people,
            commands::faces::person_companions,
            commands::faces::people_summaries,
            commands::faces::unknown_faces,
            commands::faces::rename_person,
            commands::faces::set_person_cover,
            commands::faces::hide_person,
            commands::faces::merge_people,
            commands::faces::split_appearance,
            commands::faces::create_person,
            commands::faces::add_people_to_videos,
            commands::faces::add_people_to_folders,
            commands::faces::remove_people_from_videos,
            commands::faces::add_person_tags,
            commands::faces::remove_person_tags,
            commands::faces::people_by_tag,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn serve_thumbnail(thumbs_dir: &std::path::Path, name: &str) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};
    // Only accept `<hex fingerprint>.jpg` and its frames `<hex fingerprint>-<n>.jpg` (preview) and
    // `<hex fingerprint>-v<n>.jpg` (visual search) and `-f<n>.jpg` (faces), so nothing outside the
    // cache can be requested.
    let valid = name.strip_suffix(".jpg").is_some_and(|stem| {
        let (fp, frame) = stem.split_once('-').unwrap_or((stem, "0"));
        let frame = frame.strip_prefix(['v', 'f']).unwrap_or(frame);
        !fp.is_empty()
            && fp.chars().all(|c| c.is_ascii_hexdigit())
            && !frame.is_empty()
            && frame.chars().all(|c| c.is_ascii_digit())
    });
    let body = valid.then(|| std::fs::read(thumbs_dir.join(name)).ok()).flatten();
    match body {
        Some(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, "image/jpeg")
            .header(header::CACHE_CONTROL, "max-age=86400")
            .body(bytes),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new()),
    }
    .expect("valid response")
}

#[cfg(test)]
mod tests {
    #[test]
    fn serves_only_cache_files() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["ab12.jpg", "ab12-3.jpg", "ab12-v7.jpg"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        let status = |name: &str| super::serve_thumbnail(dir.path(), name).status().as_u16();
        assert_eq!(status("ab12.jpg"), 200, "thumbnail");
        assert_eq!(status("ab12-3.jpg"), 200, "preview frame");
        assert_eq!(status("ab12-v7.jpg"), 200, "visual search frame");
        assert_eq!(status("ab12-f2.jpg"), 404, "a face that isn't there");
        for bad in ["ab12-.jpg", "ab12-x.jpg", "ab12-v.jpg", "ab12-vv1.jpg", "../ab12.jpg", "ab12.png", "-3.jpg", "ab12-3-4.jpg"] {
            assert_eq!(status(bad), 404, "{bad}");
        }
    }
}
