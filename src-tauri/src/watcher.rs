//! Watching pinned folders for new videos while Cinedex runs.
//!
//! Windows reports changes to watched folders (no polling, so idle drives can still sleep). A new
//! video is handed on once its size has stayed the same for a few seconds, i.e. the copy finished.
//! When you eject a drive, Windows asks first; the watcher lets go of that drive's folders then,
//! so the eject isn't blocked, and picks them up again once the drive is back.
use crate::library::is_open_for_write;
use crate::srt::is_video;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher as _};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

/// A file counts as copied once its size hasn't changed for this long.
const SETTLE: Duration = Duration::from_secs(5);
/// How often pending files are checked, and released or missing folders retried.
const TICK: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(30);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

enum Msg {
    Event(Event),
    /// The pinned folders may have changed: read them again now.
    Refresh,
}

struct Inner {
    watcher: Mutex<Option<RecommendedWatcher>>,
    /// Folders being watched right now.
    active: Mutex<HashSet<PathBuf>>,
    /// Folders let go of for an eject; watched again once they're reachable.
    released: Mutex<HashSet<PathBuf>>,
    /// The hidden window that hears about ejects (as an integer, for sharing between threads).
    #[cfg_attr(not(windows), allow(dead_code))]
    hwnd: std::sync::atomic::AtomicIsize,
}

impl Inner {
    fn unwatch(&self, root: &Path) {
        if let Some(w) = lock(&self.watcher).as_mut() {
            let _ = w.unwatch(root);
        }
        lock(&self.active).remove(root);
    }
}

pub struct Watcher {
    tx: Sender<Msg>,
}

impl Watcher {
    /// Start watching the folders `roots` gives (read again every half minute, and on
    /// [`refresh`](Self::refresh)); `on_new` gets videos that turned up and finished copying.
    pub fn start(roots: impl Fn() -> Vec<PathBuf> + Send + 'static, on_new: impl Fn(Vec<PathBuf>) + Send + 'static) -> Self {
        let (tx, rx) = channel();
        let inner = Arc::new(Inner {
            watcher: Mutex::new(None),
            active: Mutex::new(HashSet::new()),
            released: Mutex::new(HashSet::new()),
            hwnd: std::sync::atomic::AtomicIsize::new(0),
        });
        let events = tx.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(e) = res {
                let _ = events.send(Msg::Event(e));
            }
        });
        *lock(&inner.watcher) = watcher.ok();
        #[cfg(windows)]
        {
            let inner = inner.clone();
            std::thread::Builder::new()
                .name("watcher-devices".into())
                .spawn(move || devices::run(&inner))
                .expect("spawn device watcher");
        }
        std::thread::Builder::new()
            .name("watcher".into())
            .spawn(move || run(&inner, rx, roots, on_new))
            .expect("spawn watcher");
        Self { tx }
    }

    /// Read the folders to watch again now (e.g. after pinning or unpinning one).
    pub fn refresh(&self) {
        let _ = self.tx.send(Msg::Refresh);
    }
}

/// Folders worth watching: no duplicates, and none inside another (a recursive watch covers it).
fn tidy(roots: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut sorted = roots;
    sorted.sort_by_key(|p| p.as_os_str().len());
    for r in sorted {
        if !out.iter().any(|o| r.starts_with(o)) {
            out.push(r);
        }
    }
    out
}

/// Files created, written to or renamed into place.
fn is_new_video(e: &Event) -> bool {
    matches!(e.kind, EventKind::Create(_) | EventKind::Modify(_))
}

struct PendingFile {
    size: u64,
    mtime: Option<SystemTime>,
    since: Instant,
}

fn run(inner: &Inner, rx: Receiver<Msg>, roots: impl Fn() -> Vec<PathBuf>, on_new: impl Fn(Vec<PathBuf>)) {
    let mut pending: HashMap<PathBuf, PendingFile> = HashMap::new();
    let mut last_retry = Instant::now() - RETRY;
    let mut last_check = Instant::now() - TICK;
    loop {
        let mut handle = |msg: Msg| match msg {
            Msg::Event(e) if is_new_video(&e) => {
                let now = Instant::now();
                for p in e.paths {
                    if p.file_name().is_some_and(|n| is_video(&n.to_string_lossy())) {
                        // Reset the settle timer on every create/modify event; size and mtime are
                        // recorded at the next check so pre-allocated or streaming writes stay pending.
                        pending
                            .entry(p)
                            .and_modify(|s| s.since = now)
                            .or_insert(PendingFile { size: u64::MAX, mtime: None, since: now });
                    }
                }
            }
            Msg::Event(_) => {}
            Msg::Refresh => last_retry = Instant::now() - RETRY,
        };
        match rx.recv_timeout(TICK) {
            Ok(msg) => {
                handle(msg);
                // Drain bursts of write events before polling file metadata.
                while let Ok(more) = rx.try_recv() {
                    handle(more);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }

        // Watch wanted folders that aren't (yet, or again after an eject) and are reachable.
        if last_retry.elapsed() >= RETRY {
            last_retry = Instant::now();
            let wanted = tidy(roots());
            let mut changed = false;
            let stale: Vec<PathBuf> = lock(&inner.active).iter().filter(|r| !wanted.contains(r)).cloned().collect();
            for r in stale {
                inner.unwatch(&r);
                changed = true;
            }
            lock(&inner.released).retain(|r| wanted.contains(r));
            for r in &wanted {
                if lock(&inner.active).contains(r) || !r.is_dir() {
                    continue;
                }
                let ok = lock(&inner.watcher).as_mut().is_some_and(|w| w.watch(r, RecursiveMode::Recursive).is_ok());
                if ok {
                    lock(&inner.active).insert(r.clone());
                    lock(&inner.released).remove(r);
                    changed = true;
                }
            }
            #[cfg(windows)]
            if changed {
                devices::sync(inner);
            }
            #[cfg(not(windows))]
            let _ = changed;
        }

        // Hand on files whose writer has closed and whose size + mtime have settled; forget gone ones.
        if last_check.elapsed() >= TICK && !pending.is_empty() {
            last_check = Instant::now();
            let mut ready = Vec::new();
            pending.retain(|path, state| match std::fs::metadata(path) {
                Ok(m) if m.is_file() => {
                    let size = m.len();
                    let mtime = m.modified().ok();
                    if size == 0 || size != state.size || mtime != state.mtime || is_open_for_write(path) {
                        state.size = size;
                        state.mtime = mtime;
                        state.since = Instant::now();
                        true
                    } else if state.since.elapsed() >= SETTLE {
                        ready.push(path.clone());
                        false
                    } else {
                        true
                    }
                }
                _ => false,
            });
            if !ready.is_empty() {
                on_new(ready);
            }
        }
    }
}

#[cfg(windows)]
mod devices {
    //! A hidden message-only window that hears when a drive with a watched folder is about to be
    //! ejected, so the watch (and this window's own handle) can be closed in time.
    use super::{lock, Inner};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::atomic::Ordering;
    use std::sync::{Mutex, OnceLock};
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, INVALID_HANDLE_VALUE, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    const WM_SYNC: u32 = WM_APP + 1;

    /// Per watched folder: an open handle to it and its device-notification registration.
    struct Registration {
        handle: HANDLE,
        notify: HDEVNOTIFY,
    }
    // The handles are only used from the device thread; the map lives in a static for the window procedure.
    unsafe impl Send for Registration {}

    static STATE: OnceLock<(&'static Inner, Mutex<HashMap<PathBuf, Registration>>)> = OnceLock::new();

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Ask the device thread to match its registrations to the watched folders.
    pub fn sync(inner: &Inner) {
        let hwnd = inner.hwnd.load(Ordering::Relaxed);
        if hwnd != 0 {
            unsafe { PostMessageW(hwnd as HWND, WM_SYNC, 0, 0) };
        }
    }

    fn release(reg: Registration) {
        unsafe {
            UnregisterDeviceNotification(reg.notify);
            CloseHandle(reg.handle);
        }
    }

    fn resync(hwnd: HWND) {
        let Some((inner, regs)) = STATE.get() else { return };
        let active = lock(&inner.active).clone();
        let mut regs = lock(regs);
        let gone: Vec<PathBuf> = regs.keys().filter(|r| !active.contains(*r)).cloned().collect();
        for r in gone {
            if let Some(reg) = regs.remove(&r) {
                release(reg);
            }
        }
        for root in active {
            if regs.contains_key(&root) {
                continue;
            }
            let path = wide(&root.to_string_lossy());
            let handle = unsafe {
                CreateFileW(
                    path.as_ptr(),
                    0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS,
                    std::ptr::null_mut(),
                )
            };
            if handle == INVALID_HANDLE_VALUE {
                continue;
            }
            let mut filter: DEV_BROADCAST_HANDLE = unsafe { std::mem::zeroed() };
            filter.dbch_size = std::mem::size_of::<DEV_BROADCAST_HANDLE>() as u32;
            filter.dbch_devicetype = DBT_DEVTYP_HANDLE;
            filter.dbch_handle = handle;
            let notify = unsafe { RegisterDeviceNotificationW(hwnd, (&filter as *const DEV_BROADCAST_HANDLE).cast(), DEVICE_NOTIFY_WINDOW_HANDLE) };
            if notify.is_null() {
                unsafe { CloseHandle(handle) };
                continue;
            }
            regs.insert(root, Registration { handle, notify });
        }
    }

    /// An eject is coming (or happened) for the drive behind `handle`: let go of its folders.
    fn on_remove(handle: HANDLE) {
        let Some((inner, regs)) = STATE.get() else { return };
        let roots: Vec<PathBuf> = lock(regs).iter().filter(|(_, r)| r.handle == handle).map(|(p, _)| p.clone()).collect();
        for root in roots {
            inner.unwatch(&root);
            lock(&inner.released).insert(root.clone());
            if let Some(reg) = lock(regs).remove(&root) {
                release(reg);
            }
        }
    }

    unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        match msg {
            WM_SYNC => {
                resync(hwnd);
                0
            }
            WM_DEVICECHANGE if (wparam as u32 == DBT_DEVICEQUERYREMOVE || wparam as u32 == DBT_DEVICEREMOVECOMPLETE) && lparam != 0 => {
                let header = lparam as *const DEV_BROADCAST_HDR;
                if (*header).dbch_devicetype == DBT_DEVTYP_HANDLE {
                    on_remove((*(lparam as *const DEV_BROADCAST_HANDLE)).dbch_handle);
                }
                // TRUE: go ahead with the removal.
                1
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn run(inner: &Inner) {
        // The window procedure needs the shared state; it lives for the whole run of the app.
        let inner: &'static Inner = unsafe { &*(inner as *const Inner) };
        if STATE.set((inner, Mutex::new(HashMap::new()))).is_err() {
            return;
        }
        unsafe {
            let class = wide("CinedexDriveWatch");
            let instance = GetModuleHandleW(std::ptr::null());
            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(wndproc);
            wc.hInstance = instance;
            wc.lpszClassName = class.as_ptr();
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(0, class.as_ptr(), class.as_ptr(), 0, 0, 0, 0, 0, HWND_MESSAGE, std::ptr::null_mut(), instance, std::ptr::null());
            if hwnd.is_null() {
                return;
            }
            inner.hwnd.store(hwnd as isize, Ordering::Relaxed);
            resync(hwnd);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_and_repeated_roots_are_watched_once() {
        let roots = vec![PathBuf::from("F:\\Movies\\2024"), PathBuf::from("F:\\Movies"), PathBuf::from("G:\\"), PathBuf::from("F:\\Movies")];
        let mut t = tidy(roots);
        t.sort();
        assert_eq!(t, vec![PathBuf::from("F:\\Movies"), PathBuf::from("G:\\")]);
    }

    #[test]
    fn reports_new_videos_once_they_finish_copying() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = channel();
        let root = dir.path().to_path_buf();
        let _w = Watcher::start(move || vec![root.clone()], move |files| {
            let _ = tx.send(files);
        });
        // Give the watch a moment to start.
        std::thread::sleep(Duration::from_millis(500));
        std::fs::write(dir.path().join("notes.txt"), b"not a video").unwrap();
        let video = dir.path().join("clip.mp4");
        std::fs::write(&video, b"part one").unwrap();
        std::thread::sleep(Duration::from_secs(2));
        std::fs::write(&video, b"part one and part two").unwrap();
        let got = rx.recv_timeout(Duration::from_secs(20)).expect("the new video is reported");
        assert_eq!(got, vec![video]);
        assert!(rx.recv_timeout(Duration::from_secs(3)).is_err(), "reported once, and the text file never");
    }
}
