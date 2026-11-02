//! ffprobe metadata and ffmpeg thumbnails.
use crate::error::{Error, Result};
use crate::tools::hidden_command;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;

#[derive(Debug, Default, PartialEq)]
pub struct Probe {
    pub duration_s: Option<f64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub codec: Option<String>,
}

pub fn probe(ffprobe: &PathBuf, file: &Path) -> Result<Probe> {
    let out = hidden_command(ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(file)
        .stdin(Stdio::null())
        .output()?;
    if !out.status.success() {
        return Err(Error::msg(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    let json: Value = serde_json::from_slice(&out.stdout).map_err(|e| Error::msg(e.to_string()))?;
    Ok(parse_probe(&json))
}

fn parse_probe(json: &Value) -> Probe {
    let video = json["streams"]
        .as_array()
        .and_then(|s| s.iter().find(|s| s["codec_type"] == "video"));
    let num = |v: &Value| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64());
    Probe {
        duration_s: num(&json["format"]["duration"]).or_else(|| video.and_then(|v| num(&v["duration"]))),
        width: video.and_then(|v| v["width"].as_i64()),
        height: video.and_then(|v| v["height"].as_i64()),
        codec: video.and_then(|v| v["codec_name"].as_str().map(String::from)),
    }
}

/// Grab a frame ~10% into the video (capped at 5 minutes), scaled to 480px wide.
pub fn thumbnail(ffmpeg: &PathBuf, file: &Path, duration_s: Option<f64>, out: &Path) -> Result<()> {
    let at = duration_s.map(|d| (d * 0.1).min(300.0)).unwrap_or(5.0);
    frame(ffmpeg, file, at, 480, out)
}

/// One frame at `at_s` seconds, `width` px wide, written to `out` as a JPEG.
pub fn frame(ffmpeg: &PathBuf, file: &Path, at_s: f64, width: u32, out: &Path) -> Result<()> {
    let tmp = out.with_extension("tmp.jpg");
    let status = hidden_command(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-ss", &format!("{at_s:.2}"), "-i"])
        .arg(file)
        .args(["-frames:v", "1", "-vf", &format!("scale={width}:-2"), "-q:v", "4"])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if !status.success() || !tmp.exists() {
        let _ = std::fs::remove_file(&tmp);
        return Err(Error::msg("ffmpeg failed to extract a frame"));
    }
    std::fs::rename(&tmp, out)?;
    Ok(())
}

/// One frame at `at_s` for visual search, from a single decode: 224×224 RGB bytes, centre-cropped
/// the way CLIP expects, plus a 320px JPEG at `jpg` to show in results.
pub fn clip_frame(ffmpeg: &PathBuf, file: &Path, at_s: f64, jpg: &Path) -> Result<Vec<u8>> {
    let side = crate::clip::SIDE;
    let filter = format!(
        "[0:v]split=2[a][b];[a]scale={side}:{side}:force_original_aspect_ratio=increase:flags=bicubic,crop={side}:{side}[c];[b]scale=320:-2[d]"
    );
    let out = hidden_command(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-ss", &format!("{at_s:.2}"), "-i"])
        .arg(file)
        .args(["-an", "-sn", "-filter_complex", &filter])
        .args(["-map", "[c]", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
        .args(["-map", "[d]", "-frames:v", "1", "-q:v", "5"])
        .arg(jpg)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    if !out.status.success() || out.stdout.len() != side * side * 3 {
        let _ = std::fs::remove_file(jpg);
        return Err(Error::msg("ffmpeg failed to extract a frame"));
    }
    Ok(out.stdout)
}

/// One frame at `at_s` for finding faces: `width`×`height` RGB bytes, the picture fitted inside
/// and the rest black.
pub fn raw_frame(ffmpeg: &PathBuf, file: &Path, at_s: f64, width: usize, height: usize) -> Result<Vec<u8>> {
    let filter = format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease:flags=bicubic,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2"
    );
    let out = hidden_command(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-ss", &format!("{at_s:.2}"), "-i"])
        .arg(file)
        .args(["-an", "-sn", "-frames:v", "1", "-vf", &filter, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()?;
    if !out.status.success() || out.stdout.len() != width * height * 3 {
        return Err(Error::msg("ffmpeg failed to extract a frame"));
    }
    Ok(out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ffprobe_json() {
        let json: Value = serde_json::from_str(
            r#"{"streams":[{"codec_type":"audio","codec_name":"aac"},
                {"codec_type":"video","codec_name":"hevc","width":1920,"height":1080}],
               "format":{"duration":"5400.120000"}}"#,
        )
        .unwrap();
        assert_eq!(
            parse_probe(&json),
            Probe { duration_s: Some(5400.12), width: Some(1920), height: Some(1080), codec: Some("hevc".into()) }
        );
    }
}
