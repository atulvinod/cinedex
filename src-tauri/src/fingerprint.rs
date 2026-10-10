use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use xxhash_rust::xxh3::Xxh3;

const CHUNK: u64 = 64 * 1024;

/// Fast content identity: xxh3 over the file size plus its first and last 64 KB.
/// Stable across renames, moves and drive-letter changes.
pub fn fingerprint(path: &Path) -> io::Result<(String, u64)> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    let mut h = Xxh3::new();
    h.update(&size.to_le_bytes());

    let mut buf = vec![0u8; CHUNK as usize];
    let n = read_up_to(&mut f, &mut buf)?;
    h.update(&buf[..n]);

    if size > CHUNK * 2 {
        f.seek(SeekFrom::Start(size - CHUNK))?;
        let n = read_up_to(&mut f, &mut buf)?;
        h.update(&buf[..n]);
    } else if size > CHUNK {
        f.seek(SeekFrom::Start(CHUNK))?;
        let n = read_up_to(&mut f, &mut buf)?;
        h.update(&buf[..n]);
    }
    Ok((format!("{:032x}", h.digest128()), size))
}

fn read_up_to(f: &mut File, buf: &mut [u8]) -> io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match f.read(&mut buf[total..])? {
            0 => break,
            n => total += n,
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_across_rename_and_copy() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.mkv");
        let data: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&a, &data).unwrap();
        let fa = fingerprint(&a).unwrap();

        let b = dir.path().join("renamed.mkv");
        std::fs::rename(&a, &b).unwrap();
        assert_eq!(fingerprint(&b).unwrap(), fa);

        let c = dir.path().join("copy.mkv");
        std::fs::copy(&b, &c).unwrap();
        assert_eq!(fingerprint(&c).unwrap(), fa);
    }

    #[test]
    fn differs_when_content_differs() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.mp4");
        let b = dir.path().join("b.mp4");
        std::fs::write(&a, vec![1u8; 200_000]).unwrap();
        let mut other = vec![1u8; 200_000];
        other[199_999] = 2;
        std::fs::write(&b, other).unwrap();
        assert_ne!(fingerprint(&a).unwrap(), fingerprint(&b).unwrap());
    }

    #[test]
    fn small_files() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("tiny.mp4");
        std::fs::write(&a, b"abc").unwrap();
        assert_eq!(fingerprint(&a).unwrap().1, 3);
    }
}
