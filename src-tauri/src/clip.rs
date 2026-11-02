//! CLIP ViT-B/16 (ONNX): turns video frames and search text into vectors in the same space,
//! so a frame and a description of it point the same way.
use crate::error::{Error, Result};
use ort::session::Session;
use ort::value::Tensor;
use regex::Regex;
use std::collections::HashMap;
use std::path::Path;

/// Length of every embedding.
pub const DIM: usize = 512;
/// Frames go in as 224×224 RGB.
pub const SIDE: usize = 224;
const MEAN: [f32; 3] = [0.481_454_66, 0.457_827_5, 0.408_210_73];
const STD: [f32; 3] = [0.268_629_54, 0.261_302_6, 0.275_777_1];
const START: i64 = 49406;
const END: i64 = 49407;
const CONTEXT: usize = 77;

fn ort_err(e: impl std::fmt::Display) -> Error {
    Error::msg(format!("AI model: {e}"))
}

pub fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
}

/// CLIP's byte-level BPE tokenizer (the same rules as Hugging Face's `CLIPTokenizer`).
pub struct Tokenizer {
    vocab: HashMap<String, i64>,
    ranks: HashMap<(String, String), usize>,
    bytes: [char; 256],
    pattern: Regex,
}

impl Tokenizer {
    pub fn load(vocab_json: &Path, merges_txt: &Path) -> Result<Self> {
        let vocab: HashMap<String, i64> =
            serde_json::from_slice(&std::fs::read(vocab_json)?).map_err(|e| Error::msg(e.to_string()))?;
        let merges = std::fs::read_to_string(merges_txt)?;
        // CLIP only uses the first 49152 - 256 - 2 merges; the header line is skipped.
        let ranks = merges
            .lines()
            .skip(1)
            .take(49152 - 256 - 2)
            .filter_map(|l| l.split_once(' '))
            .enumerate()
            .map(|(i, (a, b))| ((a.to_string(), b.to_string()), i))
            .collect();
        // GPT-2's reversible byte -> printable character table.
        let mut printable: Vec<u32> = (b'!' as u32..=b'~' as u32).chain(0xA1..=0xAC).chain(0xAE..=0xFF).collect();
        let mut chars: Vec<u32> = printable.clone();
        let mut extra = 0;
        for b in 0..256u32 {
            if !printable.contains(&b) {
                printable.push(b);
                chars.push(256 + extra);
                extra += 1;
            }
        }
        let mut bytes = ['\0'; 256];
        for (b, c) in printable.iter().zip(chars) {
            bytes[*b as usize] = char::from_u32(c).unwrap_or('?');
        }
        let pattern = Regex::new(r"(?i)<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+")
            .map_err(|e| Error::msg(e.to_string()))?;
        Ok(Self { vocab, ranks, bytes, pattern })
    }

    fn bpe(&self, token: &str) -> Vec<String> {
        let mut word: Vec<String> = token.chars().map(String::from).collect();
        if let Some(last) = word.last_mut() {
            last.push_str("</w>");
        }
        loop {
            let best = word
                .windows(2)
                .filter_map(|p| self.ranks.get(&(p[0].clone(), p[1].clone())).map(|r| (*r, p[0].clone(), p[1].clone())))
                .min_by_key(|(r, ..)| *r);
            let Some((_, a, b)) = best else { break };
            let mut merged = Vec::with_capacity(word.len());
            let mut i = 0;
            while i < word.len() {
                if i + 1 < word.len() && word[i] == a && word[i + 1] == b {
                    merged.push(format!("{a}{b}"));
                    i += 2;
                } else {
                    merged.push(std::mem::take(&mut word[i]));
                    i += 1;
                }
            }
            word = merged;
            if word.len() == 1 {
                break;
            }
        }
        word
    }

    /// Token ids with the start and end markers, at most 77 long.
    pub fn encode(&self, text: &str) -> Vec<i64> {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        let mut ids = vec![START];
        for m in self.pattern.find_iter(&text) {
            let mapped: String = m.as_str().bytes().map(|b| self.bytes[b as usize]).collect();
            ids.extend(self.bpe(&mapped).iter().filter_map(|t| self.vocab.get(t)));
        }
        ids.truncate(CONTEXT - 1);
        ids.push(END);
        ids
    }
}

/// Raw 224×224 RGB bytes -> normalised channel-first floats, appended to `out`.
pub fn push_pixels(rgb: &[u8], out: &mut Vec<f32>) {
    let n = SIDE * SIDE;
    let start = out.len();
    out.resize(start + 3 * n, 0.0);
    for (p, px) in rgb.chunks_exact(3).take(n).enumerate() {
        for c in 0..3 {
            out[start + c * n + p] = (px[c] as f32 / 255.0 - MEAN[c]) / STD[c];
        }
    }
}

/// Image half: frames to vectors. Uses the GPU through DirectML when there is one.
pub struct Vision {
    session: Session,
    pub gpu: bool,
    /// The graphics card's name, when running on one.
    pub device: Option<String>,
}

/// Name of the GPU DirectML picks for "high performance": the dedicated card on laptops.
#[cfg(windows)]
fn high_performance_gpu() -> Option<String> {
    use windows::Win32::Graphics::Dxgi::*;
    unsafe {
        let factory: IDXGIFactory6 = CreateDXGIFactory1().ok()?;
        let adapter: IDXGIAdapter1 = factory.EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE).ok()?;
        let desc = adapter.GetDesc1().ok()?;
        let len = desc.Description.iter().position(|c| *c == 0).unwrap_or(desc.Description.len());
        Some(String::from_utf16_lossy(&desc.Description[..len]).trim().to_string()).filter(|n| !n.is_empty())
    }
}

impl Vision {
    pub fn load(model: &Path, threads: usize) -> Result<Self> {
        #[cfg(windows)]
        {
            let gpu = || -> Result<Session> {
                Session::builder()
                    .map_err(ort_err)?
                    .with_memory_pattern(false)
                    .map_err(ort_err)?
                    .with_parallel_execution(false)
                    .map_err(ort_err)?
                    .with_execution_providers([ort::ep::DirectML::default()
                        // The dedicated graphics card on laptops that also have an integrated one.
                        .with_performance_preference(ort::ep::directml::PerformancePreference::HighPerformance)
                        .build()
                        .error_on_failure()])
                    .map_err(ort_err)?
                    .commit_from_file(model)
                    .map_err(ort_err)
            };
            if let Ok(session) = gpu() {
                return Ok(Self { session, gpu: true, device: high_performance_gpu() });
            }
        }
        let session = Session::builder()
            .map_err(ort_err)?
            .with_intra_threads(threads)
            .map_err(ort_err)?
            .commit_from_file(model)
            .map_err(ort_err)?;
        Ok(Self { session, gpu: false, device: None })
    }

    /// `pixels` holds `count` frames from [`push_pixels`]; returns one unit vector per frame.
    pub fn embed(&mut self, pixels: Vec<f32>, count: usize) -> Result<Vec<Vec<f32>>> {
        let input = Tensor::from_array(([count, 3, SIDE, SIDE], pixels)).map_err(ort_err)?;
        let out = self.session.run(ort::inputs!["pixel_values" => input]).map_err(ort_err)?;
        let (_, data) = out["image_embeds"].try_extract_tensor::<f32>().map_err(ort_err)?;
        Ok(data
            .chunks_exact(DIM)
            .map(|c| {
                let mut v = c.to_vec();
                normalize(&mut v);
                v
            })
            .collect())
    }
}

/// Text half: a search phrase to a vector. Always on the CPU; one phrase takes milliseconds.
pub struct Text {
    session: Session,
    tokenizer: Tokenizer,
}

impl Text {
    pub fn load(model: &Path, vocab: &Path, merges: &Path) -> Result<Self> {
        let session = Session::builder()
            .map_err(ort_err)?
            .with_intra_threads(2)
            .map_err(ort_err)?
            .commit_from_file(model)
            .map_err(ort_err)?;
        Ok(Self { session, tokenizer: Tokenizer::load(vocab, merges)? })
    }

    pub fn embed(&mut self, text: &str) -> Result<Vec<f32>> {
        let ids = self.tokenizer.encode(text);
        let input = Tensor::from_array(([1, ids.len()], ids)).map_err(ort_err)?;
        let out = self.session.run(ort::inputs!["input_ids" => input]).map_err(ort_err)?;
        let (_, data) = out["text_embeds"].try_extract_tensor::<f32>().map_err(ort_err)?;
        let mut v = data[..DIM].to_vec();
        normalize(&mut v);
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The model files from Hugging Face, if this machine has them (`CINEDEX_CLIP_DIR`).
    fn model_dir() -> Option<std::path::PathBuf> {
        std::env::var_os("CINEDEX_CLIP_DIR").map(Into::into).filter(|d: &std::path::PathBuf| d.join("vocab.json").exists())
    }

    #[test]
    fn tokenizes_like_hugging_face() {
        let Some(dir) = model_dir() else { return };
        let t = Tokenizer::load(&dir.join("vocab.json"), &dir.join("merges.txt")).unwrap();
        // From transformers' CLIPTokenizer.
        assert_eq!(t.encode("A Beach,  at sunset!"), vec![49406, 320, 2117, 267, 536, 3424, 256, 49407]);
    }

    /// Checks the real model against reference vectors from Python (`transformers`):
    /// `CINEDEX_CLIP_REF=<dir with ref_text.txt, ref_frame0.txt>;<video>;<seconds>`.
    #[test]
    #[ignore]
    fn matches_reference_vectors() {
        let (Some(dir), Some(spec)) = (model_dir(), std::env::var("CINEDEX_CLIP_REF").ok()) else { return };
        let parts: Vec<&str> = spec.split(';').collect();
        let read = |name: &str| -> Vec<f32> {
            std::fs::read_to_string(Path::new(parts[0]).join(name)).unwrap().trim().split(',').map(|x| x.parse().unwrap()).collect()
        };
        let cos = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();

        let mut text = Text::load(&dir.join("onnx/text_model.onnx"), &dir.join("vocab.json"), &dir.join("merges.txt")).unwrap();
        let t = text.embed("a beach at sunset").unwrap();
        let tc = cos(&t, &read("ref_text.txt"));
        assert!(tc > 0.999, "text cosine {tc}");

        let ffmpeg = which::which("ffmpeg").unwrap();
        let jpg = std::env::temp_dir().join("cinedex-clip-test.jpg");
        let rgb = crate::media::clip_frame(&ffmpeg, Path::new(parts[1]), parts[2].parse().unwrap(), &jpg).unwrap();
        let mut pixels = Vec::new();
        for _ in 0..8 {
            push_pixels(&rgb, &mut pixels);
        }
        let mut vision = Vision::load(&dir.join("onnx/vision_model.onnx"), 4).unwrap();
        let started = std::time::Instant::now();
        let v = vision.embed(pixels.clone(), 8).unwrap();
        let first = started.elapsed();
        let started = std::time::Instant::now();
        vision.embed(pixels, 8).unwrap();
        let ic = cos(&v[0], &read("ref_frame0.txt"));
        println!("gpu {} {:?} · text {tc:.4} · image {ic:.4} · 8 frames {first:?} then {:?}", vision.gpu, vision.device, started.elapsed());
        // The reference went through a 320px JPEG and PIL resizing, so it can't match exactly.
        assert!(ic > 0.9, "image cosine {ic}");
    }

    #[test]
    fn pixels_are_channel_first_and_normalised() {
        let rgb = vec![255u8; SIDE * SIDE * 3];
        let mut out = Vec::new();
        push_pixels(&rgb, &mut out);
        assert_eq!(out.len(), 3 * SIDE * SIDE);
        assert!((out[0] - (1.0 - MEAN[0]) / STD[0]).abs() < 1e-5);
        assert!((out[SIDE * SIDE] - (1.0 - MEAN[1]) / STD[1]).abs() < 1e-5);
    }
}
