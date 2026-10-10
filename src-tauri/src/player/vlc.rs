//! VLC via its built-in HTTP interface, bound to localhost with a random password.
use super::{PlayRequest, Session};
use crate::error::{Error, Result};
use base64::Engine;
use rand::Rng;
use serde_json::Value;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::thread;
use std::time::Duration;

pub struct Handle {
    child: Child,
    port: u16,
    password: String,
}

fn free_port() -> Result<u16> {
    Ok(TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

pub fn spawn(exe: &PathBuf, req: &PlayRequest) -> Result<Handle> {
    let port = free_port()?;
    let password: String = rand::thread_rng()
        .sample_iter(&rand::distributions::Alphanumeric)
        .take(24)
        .map(char::from)
        .collect();
    let mut cmd = Command::new(exe);
    cmd.args(["--no-one-instance", "--play-and-exit", "--extraintf=http", "--http-host=127.0.0.1"])
        .arg(format!("--http-port={port}"))
        .arg(format!("--http-password={password}"));
    if req.start_s > 0.0 {
        cmd.arg(format!("--start-time={:.1}", req.start_s));
    }
    if let Some(sub) = &req.subtitle {
        cmd.arg(format!("--sub-file={}", sub.display()));
    }
    cmd.arg(&req.path);
    let child = cmd.spawn().map_err(|e| Error::msg(format!("Failed to start VLC: {e}")))?;
    Ok(Handle { child, port, password })
}

impl Handle {
    /// Polls VLC's status every 2s until it exits.
    pub fn track(mut self, session: &mut Session) {
        let url = format!("http://127.0.0.1:{}/requests/status.json", self.port);
        let auth = format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!(":{}", self.password))
        );
        let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(2)).build();
        loop {
            if !matches!(self.child.try_wait(), Ok(None)) {
                break;
            }
            if let Ok(resp) = agent.get(&url).set("Authorization", &auth).call() {
                if let Ok(status) = resp.into_json::<Value>() {
                    // When stopped VLC reports time 0, which would wipe the resume point.
                    if matches!(status["state"].as_str(), Some("playing" | "paused")) {
                        let length = status["length"].as_f64().filter(|l| *l > 0.0);
                        let pos = match (status["position"].as_f64(), length) {
                            (Some(p), Some(l)) => Some(p * l),
                            _ => status["time"].as_f64(),
                        };
                        session.report(pos, length);
                    }
                }
            }
            thread::sleep(Duration::from_secs(2));
        }
        let _ = self.child.wait();
    }
}
