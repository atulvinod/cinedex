//! Faces in a frame: SCRFD finds them (with five landmarks), each is aligned to ArcFace's 112×112
//! template, checked for quality and turned into a 512-number fingerprint by ArcFace (w600k_r50).
//! The same person gives similar fingerprints across videos, lighting and angles.
use crate::error::{Error, Result};
use ort::session::Session;
use ort::value::Tensor;
use std::path::Path;

pub const DIM: usize = 512;
/// Frames go in at this size (letterboxed): 1280 wide is enough for faces to be recognisable.
pub const FRAME_W: usize = 1280;
pub const FRAME_H: usize = 720;
/// The detector looks at a half-size copy, padded to a square.
const DET: usize = 640;
const DET_THRESHOLD: f32 = 0.5;
const ALIGNED: usize = 112;
/// Where the eyes, nose and mouth corners sit in an aligned ArcFace face.
const TEMPLATE: [[f32; 2]; 5] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

/// Quality bar, tuned in the 100-video experiment: below it a face is too small, blurry, turned
/// away or uncertain to tell people apart, and only causes wrong matches.
const MIN_SCORE: f32 = 0.65;
const MIN_SIDE: f32 = 56.0;
const MIN_NORM: f32 = 18.0;
const MIN_SHARPNESS: f32 = 40.0;
const FRONTAL: std::ops::RangeInclusive<f32> = 0.15..=0.85;

fn ort_err(e: impl std::fmt::Display) -> Error {
    Error::msg(format!("Face model: {e}"))
}

/// One face that passed the quality bar.
pub struct Face {
    /// Box in frame pixels: x, y, width, height.
    pub bbox: [f32; 4],
    pub embedding: Vec<f32>,
    /// Higher is clearer: detection confidence × sharpness, for picking a face to show.
    pub quality: f32,
}

fn session(model: &Path, gpu: bool) -> Result<Session> {
    let builder = Session::builder().map_err(ort_err)?;
    #[cfg(windows)]
    if gpu {
        return builder
            .with_memory_pattern(false)
            .map_err(ort_err)?
            .with_parallel_execution(false)
            .map_err(ort_err)?
            .with_execution_providers([ort::ep::DirectML::default()
                .with_performance_preference(ort::ep::directml::PerformancePreference::HighPerformance)
                .build()
                .error_on_failure()])
            .map_err(ort_err)?
            .commit_from_file(model)
            .map_err(ort_err);
    }
    let threads = std::thread::available_parallelism().map(|n| (n.get() / 2).max(1)).unwrap_or(2);
    builder.with_intra_threads(threads).map_err(ort_err)?.commit_from_file(model).map_err(ort_err)
}

pub struct FaceModel {
    detector: Session,
    recognizer: Session,
    pub gpu: bool,
}

impl FaceModel {
    /// On the graphics card through DirectML when possible, else the processor.
    pub fn load(detector: &Path, recognizer: &Path) -> Result<Self> {
        if let (Ok(d), Ok(r)) = (session(detector, true), session(recognizer, true)) {
            return Ok(Self { detector: d, recognizer: r, gpu: true });
        }
        Ok(Self { detector: session(detector, false)?, recognizer: session(recognizer, false)?, gpu: false })
    }

    /// Faces in one `FRAME_W`×`FRAME_H` RGB frame that are good enough to recognise.
    pub fn faces(&mut self, rgb: &[u8]) -> Result<Vec<Face>> {
        let mut out = Vec::new();
        for (bbox, score, kps) in self.detect(rgb)? {
            let side = bbox[2].min(bbox[3]);
            let frontal = (kps[2][0] - kps[0][0]) / (kps[1][0] - kps[0][0]).max(1e-3);
            if score < MIN_SCORE || side < MIN_SIDE || !FRONTAL.contains(&frontal) {
                continue;
            }
            let aligned = align(rgb, &kps);
            let sharpness = sharpness(&aligned);
            if sharpness < MIN_SHARPNESS {
                continue;
            }
            let mut e = self.embed(&aligned)?;
            let norm = e.iter().map(|x| x * x).sum::<f32>().sqrt();
            if norm < MIN_NORM {
                continue;
            }
            e.iter_mut().for_each(|x| *x /= norm);
            out.push(Face { bbox, embedding: e, quality: score * sharpness.min(1000.0) });
        }
        Ok(out)
    }

    /// SCRFD on a half-size copy; boxes and landmarks come back in frame pixels.
    fn detect(&mut self, rgb: &[u8]) -> Result<Vec<([f32; 4], f32, [[f32; 2]; 5])>> {
        let (w, h) = (FRAME_W / 2, FRAME_H / 2);
        let n = DET * DET;
        let mut input = vec![0f32; 3 * n];
        // Each detector pixel averages 2×2 frame pixels; below the frame is black padding.
        for y in 0..h {
            for x in 0..w {
                for c in 0..3 {
                    let at = |yy: usize, xx: usize| rgb[(yy * FRAME_W + xx) * 3 + c] as f32;
                    let v = (at(2 * y, 2 * x) + at(2 * y, 2 * x + 1) + at(2 * y + 1, 2 * x) + at(2 * y + 1, 2 * x + 1)) / 4.0;
                    input[c * n + y * DET + x] = (v - 127.5) / 128.0;
                }
            }
        }
        for c in 0..3 {
            for y in h..DET {
                for x in 0..DET {
                    input[c * n + y * DET + x] = -127.5 / 128.0;
                }
            }
        }
        let tensor = Tensor::from_array(([1, 3, DET, DET], input)).map_err(ort_err)?;
        let outputs = self.detector.run(ort::inputs![tensor]).map_err(ort_err)?;
        let mut found: Vec<([f32; 4], f32, [[f32; 2]; 5])> = Vec::new();
        for (i, stride) in [8usize, 16, 32].into_iter().enumerate() {
            let (_, scores) = outputs[i].try_extract_tensor::<f32>().map_err(ort_err)?;
            let (_, boxes) = outputs[i + 3].try_extract_tensor::<f32>().map_err(ort_err)?;
            let (_, kps) = outputs[i + 6].try_extract_tensor::<f32>().map_err(ort_err)?;
            let side = DET / stride;
            for (a, &score) in scores.iter().enumerate() {
                if score < DET_THRESHOLD {
                    continue;
                }
                // Two anchors per grid cell, row by row.
                let cell = a / 2;
                let (cx, cy) = (((cell % side) * stride) as f32, ((cell / side) * stride) as f32);
                let s = stride as f32;
                let b = &boxes[a * 4..a * 4 + 4];
                let (x0, y0, x1, y1) = (cx - b[0] * s, cy - b[1] * s, cx + b[2] * s, cy + b[3] * s);
                let k = &kps[a * 10..a * 10 + 10];
                let mut points = [[0f32; 2]; 5];
                for (j, p) in points.iter_mut().enumerate() {
                    *p = [(cx + k[2 * j] * s) * 2.0, (cy + k[2 * j + 1] * s) * 2.0];
                }
                found.push(([x0 * 2.0, y0 * 2.0, (x1 - x0) * 2.0, (y1 - y0) * 2.0], score, points));
            }
        }
        Ok(nms(found, 0.4))
    }

    fn embed(&mut self, aligned: &[u8]) -> Result<Vec<f32>> {
        let n = ALIGNED * ALIGNED;
        let mut input = vec![0f32; 3 * n];
        for (p, px) in aligned.chunks_exact(3).enumerate() {
            for c in 0..3 {
                input[c * n + p] = (px[c] as f32 - 127.5) / 127.5;
            }
        }
        let tensor = Tensor::from_array(([1, 3, ALIGNED, ALIGNED], input)).map_err(ort_err)?;
        let outputs = self.recognizer.run(ort::inputs![tensor]).map_err(ort_err)?;
        let (_, data) = outputs[0].try_extract_tensor::<f32>().map_err(ort_err)?;
        Ok(data[..DIM].to_vec())
    }
}

/// Keep the most confident of overlapping boxes.
fn nms(mut found: Vec<([f32; 4], f32, [[f32; 2]; 5])>, iou_limit: f32) -> Vec<([f32; 4], f32, [[f32; 2]; 5])> {
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut kept: Vec<([f32; 4], f32, [[f32; 2]; 5])> = Vec::new();
    for f in found {
        if kept.iter().all(|k| iou(&k.0, &f.0) <= iou_limit) {
            kept.push(f);
        }
    }
    kept
}

fn iou(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let x0 = a[0].max(b[0]);
    let y0 = a[1].max(b[1]);
    let x1 = (a[0] + a[2]).min(b[0] + b[2]);
    let y1 = (a[1] + a[3]).min(b[1] + b[3]);
    let inter = (x1 - x0).max(0.0) * (y1 - y0).max(0.0);
    inter / (a[2] * a[3] + b[2] * b[3] - inter).max(1e-6)
}

/// Least-squares similarity transform (rotation, uniform scale, shift) taking `src` onto `dst`.
/// Returns [a, -b, tx; b, a, ty] as (a, b, tx, ty).
fn similarity(src: &[[f32; 2]; 5], dst: &[[f32; 2]; 5]) -> (f32, f32, f32, f32) {
    let mean = |p: &[[f32; 2]; 5]| {
        let (sx, sy) = p.iter().fold((0.0, 0.0), |(x, y), q| (x + q[0], y + q[1]));
        (sx / 5.0, sy / 5.0)
    };
    let (smx, smy) = mean(src);
    let (dmx, dmy) = mean(dst);
    let (mut dot, mut cross, mut var) = (0f32, 0f32, 0f32);
    for (s, d) in src.iter().zip(dst) {
        let (sx, sy, dx, dy) = (s[0] - smx, s[1] - smy, d[0] - dmx, d[1] - dmy);
        dot += sx * dx + sy * dy;
        cross += sx * dy - sy * dx;
        var += sx * sx + sy * sy;
    }
    let (a, b) = (dot / var.max(1e-6), cross / var.max(1e-6));
    (a, b, dmx - (a * smx - b * smy), dmy - (b * smx + a * smy))
}

/// The face cut out and straightened to ArcFace's 112×112 template (RGB, bilinear).
fn align(rgb: &[u8], kps: &[[f32; 2]; 5]) -> Vec<u8> {
    let (a, b, tx, ty) = similarity(kps, &TEMPLATE);
    // Inverse of [a -b; b a]: [a b; -b a] / (a² + b²).
    let det = (a * a + b * b).max(1e-9);
    let mut out = vec![0u8; ALIGNED * ALIGNED * 3];
    for v in 0..ALIGNED {
        for u in 0..ALIGNED {
            let (du, dv) = (u as f32 - tx, v as f32 - ty);
            let x = (a * du + b * dv) / det;
            let y = (-b * du + a * dv) / det;
            let px = sample(rgb, FRAME_W, FRAME_H, x, y);
            out[(v * ALIGNED + u) * 3..][..3].copy_from_slice(&px);
        }
    }
    out
}

fn sample(rgb: &[u8], w: usize, h: usize, x: f32, y: f32) -> [u8; 3] {
    if x < 0.0 || y < 0.0 || x > (w - 1) as f32 || y > (h - 1) as f32 {
        return [0, 0, 0];
    }
    let (x0, y0) = (x.floor() as usize, y.floor() as usize);
    let (x1, y1) = ((x0 + 1).min(w - 1), (y0 + 1).min(h - 1));
    let (fx, fy) = (x - x0 as f32, y - y0 as f32);
    let mut px = [0u8; 3];
    for (c, out) in px.iter_mut().enumerate() {
        let at = |xx: usize, yy: usize| rgb[(yy * w + xx) * 3 + c] as f32;
        let top = at(x0, y0) * (1.0 - fx) + at(x1, y0) * fx;
        let bottom = at(x0, y1) * (1.0 - fx) + at(x1, y1) * fx;
        *out = (top * (1.0 - fy) + bottom * fy).round() as u8;
    }
    px
}

/// Variance of the Laplacian of the grey face: low means blurry.
fn sharpness(aligned: &[u8]) -> f32 {
    let grey: Vec<f32> = aligned
        .chunks_exact(3)
        .map(|p| 0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32)
        .collect();
    let at = |x: usize, y: usize| grey[y * ALIGNED + x];
    let mut values = Vec::with_capacity(ALIGNED * ALIGNED);
    for y in 1..ALIGNED - 1 {
        for x in 1..ALIGNED - 1 {
            values.push(at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1) - 4.0 * at(x, y));
        }
    }
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    values.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / values.len() as f32
}

/// A picture of the face for showing: its box with some room around it, 160px wide, as a JPEG.
pub fn crop_jpeg(rgb: &[u8], bbox: &[f32; 4]) -> Result<Vec<u8>> {
    let margin = 0.35 * bbox[2].max(bbox[3]);
    let x0 = (bbox[0] - margin).max(0.0);
    let y0 = (bbox[1] - margin).max(0.0);
    let x1 = (bbox[0] + bbox[2] + margin).min((FRAME_W - 1) as f32);
    let y1 = (bbox[1] + bbox[3] + margin).min((FRAME_H - 1) as f32);
    let (cw, ch) = ((x1 - x0).max(1.0), (y1 - y0).max(1.0));
    let ow = 160usize;
    let oh = ((ow as f32 * ch / cw).round() as usize).clamp(1, 400);
    let mut out = Vec::with_capacity(ow * oh * 3);
    for v in 0..oh {
        for u in 0..ow {
            let x = x0 + (u as f32 + 0.5) * cw / ow as f32;
            let y = y0 + (v as f32 + 0.5) * ch / oh as f32;
            out.extend_from_slice(&sample(rgb, FRAME_W, FRAME_H, x, y));
        }
    }
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, 85)
        .encode(&out, ow as u16, oh as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| Error::msg(e.to_string()))?;
    Ok(jpeg)
}

/// Average-linkage grouping: items join while the average similarity between two groups is at
/// least `min_sim`. `sim(i, j)` compares items; returns the groups as lists of item indexes.
pub fn group(n: usize, min_sim: f32, sim: impl Fn(usize, usize) -> f32) -> Vec<Vec<usize>> {
    let mut groups: Vec<Vec<usize>> = (0..n).map(|i| vec![i]).collect();
    let pair: Vec<Vec<f32>> = (0..n).map(|i| (0..n).map(|j| if i == j { 1.0 } else { sim(i, j) }).collect()).collect();
    loop {
        let mut best = (min_sim, usize::MAX, usize::MAX);
        for a in 0..groups.len() {
            for b in a + 1..groups.len() {
                let total: f32 = groups[a].iter().flat_map(|&i| groups[b].iter().map(move |&j| (i, j))).map(|(i, j)| pair[i][j]).sum();
                let avg = total / (groups[a].len() * groups[b].len()) as f32;
                if avg >= best.0 {
                    best = (avg, a, b);
                }
            }
        }
        if best.1 == usize::MAX {
            return groups;
        }
        let merged = groups.remove(best.2);
        groups[best.1].extend(merged);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn similarity_recovers_a_known_transform() {
        // Scale 2, rotate 90°, shift (10, 20): (x, y) -> (-2y + 10, 2x + 20).
        let src = [[1.0, 0.0], [0.0, 1.0], [2.0, 3.0], [-1.0, 4.0], [5.0, -2.0]];
        let dst = src.map(|[x, y]| [-2.0 * y + 10.0, 2.0 * x + 20.0]);
        let (a, b, tx, ty) = similarity(&src, &dst);
        assert!((a - 0.0).abs() < 1e-4 && (b - 2.0).abs() < 1e-4, "{a} {b}");
        assert!((tx - 10.0).abs() < 1e-3 && (ty - 20.0).abs() < 1e-3, "{tx} {ty}");
    }

    #[test]
    fn overlapping_boxes_keep_the_most_confident() {
        let k = [[0.0; 2]; 5];
        let kept = nms(vec![([0.0, 0.0, 10.0, 10.0], 0.6, k), ([1.0, 1.0, 10.0, 10.0], 0.9, k), ([50.0, 50.0, 10.0, 10.0], 0.7, k)], 0.4);
        assert_eq!(kept.iter().map(|f| f.1).collect::<Vec<_>>(), [0.9, 0.7]);
    }

    #[test]
    fn groups_by_average_similarity() {
        // 0,1,2 alike; 3 alone; 4 is close to 3 only.
        let v = [[1.0, 0.0], [0.95, 0.31], [0.9, 0.44], [0.0, 1.0], [0.3, 0.95]];
        let sim = |i: usize, j: usize| v[i][0] * v[j][0] + v[i][1] * v[j][1];
        let mut g = group(5, 0.8, sim);
        g.iter_mut().for_each(|x| x.sort());
        g.sort();
        assert_eq!(g, vec![vec![0, 1, 2], vec![3, 4]]);
    }
}
