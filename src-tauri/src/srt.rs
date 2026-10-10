use std::path::Path;

pub const VIDEO_EXTS: &[&str] = &[
    "mkv", "mp4", "m4v", "avi", "mov", "wmv", "webm", "flv", "mpg", "mpeg", "ts", "m2ts", "3gp",
    "ogv", "vob",
];
pub const SUB_EXTS: &[&str] = &["srt", "ass", "ssa", "vtt", "sub"];

fn ext_of(name: &str) -> Option<String> {
    Path::new(name)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
}

pub fn is_video(name: &str) -> bool {
    ext_of(name).is_some_and(|e| VIDEO_EXTS.contains(&e.as_str()))
}

pub fn is_subtitle(name: &str) -> bool {
    ext_of(name).is_some_and(|e| SUB_EXTS.contains(&e.as_str()))
}

pub fn stem(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Match a subtitle file name to one of the given video file names.
///
/// `Movie.srt`, `Movie.en.srt` and `Movie.eng.forced.srt` all pair with `Movie.mkv`.
/// When several videos qualify (e.g. `Movie` and `Movie.Part2`) the longest stem wins.
/// Returns the index of the video and the language suffix, if any.
pub fn pair(video_names: &[String], sub_name: &str) -> Option<(usize, Option<String>)> {
    let sub_stem = stem(sub_name).to_lowercase();
    let mut best: Option<(usize, usize, Option<String>)> = None;
    for (i, v) in video_names.iter().enumerate() {
        let vs = stem(v).to_lowercase();
        let lang = if sub_stem == vs {
            Some(None)
        } else if let Some(rest) = sub_stem.strip_prefix(&format!("{vs}.")) {
            (!rest.is_empty()).then(|| Some(rest.to_string()))
        } else {
            None
        };
        if let Some(lang) = lang {
            if best.as_ref().map_or(true, |b| vs.len() > b.1) {
                best = Some((i, vs.len(), lang));
            }
        }
    }
    best.map(|(i, _, lang)| (i, lang))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vids(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn exact_and_language_suffixes() {
        let v = vids(&["Movie.mkv", "Other.mp4"]);
        assert_eq!(pair(&v, "Movie.srt"), Some((0, None)));
        assert_eq!(pair(&v, "Movie.en.srt"), Some((0, Some("en".into()))));
        assert_eq!(pair(&v, "movie.ENG.forced.srt"), Some((0, Some("eng.forced".into()))));
        assert_eq!(pair(&v, "Other.hi.srt"), Some((1, Some("hi".into()))));
    }

    #[test]
    fn orphans_and_prefix_traps() {
        let v = vids(&["Movie.mkv"]);
        assert_eq!(pair(&v, "Movie2.srt"), None);
        assert_eq!(pair(&v, "Unrelated.srt"), None);
    }

    #[test]
    fn longest_stem_wins() {
        let v = vids(&["Show.mkv", "Show.S01E01.mkv"]);
        assert_eq!(pair(&v, "Show.S01E01.en.srt"), Some((1, Some("en".into()))));
        assert_eq!(pair(&v, "Show.en.srt"), Some((0, Some("en".into()))));
    }

    #[test]
    fn extension_checks() {
        assert!(is_video("a.MKV"));
        assert!(!is_video("a.srt"));
        assert!(is_subtitle("a.SRT"));
        assert!(!is_subtitle("a.txt"));
    }
}
