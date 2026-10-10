//! mpv via its JSON IPC server (a named pipe on Windows).
use super::{PlayRequest, Session};
use crate::error::{Error, Result};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::thread;
use std::time::Duration;

pub struct Handle {
    child: Child,
    pipe: String,
}

pub fn spawn(exe: &PathBuf, req: &PlayRequest) -> Result<Handle> {
    let pipe = format!(r"\\.\pipe\video-organizer-{}", uuid::Uuid::new_v4());
    let mut cmd = Command::new(exe);
    cmd.arg(format!("--input-ipc-server={pipe}"))
        .arg("--force-window=immediate")
        .arg("--keep-open=no");
    if req.start_s > 0.0 {
        cmd.arg(format!("--start={:.1}", req.start_s));
    }
    if let Some(sub) = &req.subtitle {
        cmd.arg(format!("--sub-file={}", sub.display()));
    }
    cmd.arg("--").arg(&req.path);
    let child = cmd.spawn().map_err(|e| Error::msg(format!("Failed to start mpv: {e}")))?;
    Ok(Handle { child, pipe })
}

impl Handle {
    /// Blocks until mpv exits, feeding position updates into the session.
    pub fn track(mut self, session: &mut Session) {
        if let Some(pipe) = self.connect() {
            let _ = observe(pipe, session);
        }
        let _ = self.child.wait();
    }

    fn connect(&mut self) -> Option<File> {
        // mpv creates the pipe shortly after startup.
        for _ in 0..100 {
            if let Ok(f) = OpenOptions::new().read(true).write(true).open(&self.pipe) {
                return Some(f);
            }
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return None;
            }
            thread::sleep(Duration::from_millis(100));
        }
        None
    }
}

fn observe(mut pipe: File, session: &mut Session) -> std::io::Result<()> {
    for (id, prop) in [(1, "time-pos"), (2, "duration")] {
        writeln!(pipe, "{}", json!({ "command": ["observe_property", id, prop] }))?;
    }
    let reader = BufReader::new(pipe.try_clone()?);
    for line in reader.lines() {
        let Ok(msg) = serde_json::from_str::<Value>(&line?) else { continue };
        if msg["event"] != "property-change" {
            continue;
        }
        match msg["name"].as_str() {
            Some("time-pos") => session.report(msg["data"].as_f64(), None),
            Some("duration") => session.report(None, msg["data"].as_f64()),
            _ => {}
        }
    }
    Ok(())
}
