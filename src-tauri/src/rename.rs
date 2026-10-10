//! Planning file renames: name validation, and carrying a video's paired subtitles along.
use crate::error::{Error, Result};
use crate::srt::{is_subtitle, is_video, pair, stem};

const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Reject names Windows can't store, or that would move the file elsewhere.
pub fn validate_name(name: &str) -> Result<()> {
    if name.trim().is_empty() {
        return Err(Error::msg("The name can't be empty"));
    }
    if let Some(c) = name.chars().find(|c| r#"<>:"/\|?*"#.contains(*c) || c.is_control()) {
        return Err(Error::msg(format!("A file name can't contain \"{c}\"")));
    }
    if name.ends_with('.') || name.ends_with(' ') || name.starts_with(' ') {
        return Err(Error::msg("A file name can't start with a space or end with a space or dot"));
    }
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&base.as_str()) {
        return Err(Error::msg(format!("\"{base}\" is a reserved name on Windows")));
    }
    Ok(())
}

/// Names of the subtitles in `siblings` that pair with the video `video` (same folder).
pub fn paired_subtitles(video: &str, siblings: &[String]) -> Vec<String> {
    let videos: Vec<String> = siblings.iter().filter(|n| is_video(n)).cloned().collect();
    let Some(me) = videos.iter().position(|v| v == video) else { return Vec::new() };
    siblings
        .iter()
        .filter(|n| is_subtitle(n) && matches!(pair(&videos, n), Some((i, _)) if i == me))
        .cloned()
        .collect()
}

/// The renames to perform, main file first, as (old name, new name) within one folder.
///
/// `siblings` are the file names currently in the folder. When `with_subtitles` is set and
/// the file is a video, subtitles paired to it keep their suffix:
/// `Movie.en.srt` → `New.en.srt` when renaming `Movie.mkv` → `New.mkv`.
pub fn plan(old: &str, new: &str, with_subtitles: bool, siblings: &[String]) -> Result<Vec<(String, String)>> {
    validate_name(new)?;
    let video = is_video(old);
    if video && !is_video(new) {
        return Err(Error::msg("Keep a video extension (e.g. .mkv or .mp4) so the file stays a video"));
    }
    if is_subtitle(old) && !is_subtitle(new) {
        return Err(Error::msg("Keep a subtitle extension (e.g. .srt)"));
    }

    let mut renames = vec![(old.to_string(), new.to_string())];
    if video && with_subtitles {
        let (old_stem, new_stem) = (stem(old), stem(new));
        for sub in paired_subtitles(old, siblings) {
            // Pairing is case-insensitive, so cut by character count, not by text.
            let rest: String = sub.chars().skip(old_stem.chars().count()).collect();
            renames.push((sub, format!("{new_stem}{rest}")));
        }
    }

    // Refuse to overwrite anything. A case-only change of the same file is fine.
    for (from, to) in &renames {
        let clash = siblings
            .iter()
            .any(|s| s.eq_ignore_ascii_case(to) && !s.eq_ignore_ascii_case(from));
        if clash {
            return Err(Error::msg(format!("\"{to}\" already exists in this folder")));
        }
    }
    Ok(renames.into_iter().filter(|(from, to)| from != to).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn validates_names() {
        assert!(validate_name("Movie (2019).mkv").is_ok());
        assert!(validate_name("").is_err());
        assert!(validate_name("a/b.mkv").is_err());
        assert!(validate_name("what?.mkv").is_err());
        assert!(validate_name("movie.mkv.").is_err());
        assert!(validate_name("CON.mkv").is_err());
    }

    #[test]
    fn carries_paired_subtitles_only() {
        let dir = names(&["Movie.mkv", "Movie.en.srt", "Movie.srt", "movie.HI.forced.srt", "Movie2.mkv", "Movie2.srt", "Other.srt"]);
        let renames = plan("Movie.mkv", "Film.mkv", true, &dir).unwrap();
        assert_eq!(
            renames,
            vec![
                ("Movie.mkv".into(), "Film.mkv".into()),
                ("Movie.en.srt".into(), "Film.en.srt".into()),
                ("Movie.srt".into(), "Film.srt".into()),
                ("movie.HI.forced.srt".into(), "Film.HI.forced.srt".into()),
            ]
        );
        assert_eq!(plan("Movie.mkv", "Film.mkv", false, &dir).unwrap().len(), 1);
        assert_eq!(paired_subtitles("Movie2.mkv", &dir), vec!["Movie2.srt".to_string()]);
        assert!(paired_subtitles("Missing.mkv", &dir).is_empty());
    }

    #[test]
    fn refuses_clashes_and_extension_changes() {
        let dir = names(&["A.mkv", "A.en.srt", "B.mkv", "B.en.srt"]);
        assert!(plan("A.mkv", "b.mkv", false, &dir).is_err(), "video name taken");
        assert!(plan("A.mkv", "C.mkv", true, &names(&["A.mkv", "A.en.srt", "C.en.srt"])).is_err(), "subtitle name taken");
        assert!(plan("A.mkv", "A.txt", false, &dir).is_err());
        assert!(plan("A.en.srt", "A.en.mkv", false, &dir).is_err());
    }

    #[test]
    fn allows_case_only_rename_and_noop() {
        let dir = names(&["movie.mkv"]);
        assert_eq!(plan("movie.mkv", "Movie.mkv", true, &dir).unwrap(), vec![("movie.mkv".into(), "Movie.mkv".into())]);
        assert!(plan("movie.mkv", "movie.mkv", true, &dir).unwrap().is_empty());
    }
}
