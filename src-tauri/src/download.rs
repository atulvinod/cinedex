//! One-time downloads of AI model files, pinned to a repository revision and checked by hash.
use crate::error::{Error, Result};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub struct ModelFile {
    /// Name on disk.
    pub name: &'static str,
    /// Path under the repository URL.
    pub remote: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

pub fn total_bytes(files: &[ModelFile]) -> u64 {
    files.iter().map(|f| f.size).sum()
}

/// Every file is there with the right size (hashes are checked when downloading).
pub fn present(dir: &Path, files: &[ModelFile]) -> bool {
    files.iter().all(|f| std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size))
}

/// Download the files that are missing into `dir`, reporting bytes done (of all files) as it goes.
/// Each file lands as `<name>.part` and is renamed only once its hash matches.
pub fn fetch(dir: &Path, repo: &str, files: &[ModelFile], cancel: &AtomicBool, progress: impl Fn(u64)) -> Result<()> {
    let tls = native_tls::TlsConnector::new().map_err(|e| Error::msg(e.to_string()))?;
    let agent = ureq::AgentBuilder::new()
        .tls_connector(Arc::new(tls))
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(60))
        .build();
    let mut done: u64 = 0;
    for f in files {
        let dest = dir.join(f.name);
        if std::fs::metadata(&dest).is_ok_and(|m| m.len() == f.size) {
            done += f.size;
            progress(done);
            continue;
        }
        let part = dir.join(format!("{}.part", f.name));
        let resp = agent.get(&format!("{repo}/{}", f.remote)).call().map_err(|e| Error::msg(e.to_string()))?;
        let mut body = resp.into_reader();
        let mut file = std::io::BufWriter::new(std::fs::File::create(&part)?);
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        let mut last = Instant::now();
        let mut got: u64 = 0;
        loop {
            if cancel.load(Ordering::Relaxed) {
                drop(file);
                let _ = std::fs::remove_file(&part);
                return Err(Error::msg("cancelled"));
            }
            let n = body.read(&mut buf)?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
            got += n as u64;
            if last.elapsed() >= Duration::from_millis(250) {
                last = Instant::now();
                progress(done + got);
            }
        }
        file.flush()?;
        drop(file);
        let digest: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if got != f.size || digest != f.sha256 {
            let _ = std::fs::remove_file(&part);
            return Err(Error::msg(format!("{} didn't match the expected file", f.name)));
        }
        std::fs::rename(&part, &dest)?;
        done += f.size;
        progress(done);
    }
    Ok(())
}
