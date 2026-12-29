//! Reads SyncTeX files, so jumping between source and PDF needs no TeX installation.
//! Positions are in PDF points from the top left of the page.
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

/// Scaled points of TeX per PDF point.
const SP_PER_BP: f64 = 65536.0 * 72.27 / 72.0;

#[derive(Clone, Debug)]
pub struct HBox {
    pub page: u32,
    pub x: f64,
    pub base: f64,
    pub w: f64,
    pub h: f64,
    pub d: f64,
    /// True when another box sits inside this one.
    outer: bool,
    tag: u32,
    line: u32,
}
struct Leaf {
    /// Index of the closest horizontal box around it.
    parent: usize,
    tag: u32,
    line: u32,
    x: f64,
}
pub struct SyncTex {
    pub inputs: HashMap<u32, String>,
    boxes: Vec<HBox>,
    leaves: Vec<Leaf>,
}

impl SyncTex {
    pub fn open(path: &Path) -> Result<Self, String> {
        let bytes = std::fs::read(path).map_err(|_| "No SyncTeX data yet. Build the PDF first.")?;
        let mut text = Vec::new();
        flate2::read::MultiGzDecoder::new(&bytes[..]).read_to_end(&mut text).map_err(|e| format!("SyncTeX: {e}"))?;
        Ok(Self::parse(&String::from_utf8_lossy(&text)))
    }

    pub fn parse(text: &str) -> Self {
        let mut s = SyncTex { inputs: HashMap::new(), boxes: vec![], leaves: vec![] };
        let (mut unit, mut mag, mut dx, mut dy) = (1.0, 1000.0, 0.0, 0.0);
        let mut page = 0;
        let mut last_v = 0.0;
        // One entry per open box; vertical boxes hold None.
        let mut stack: Vec<Option<usize>> = vec![];
        for l in text.lines() {
            if let Some(rest) = l.strip_prefix("Input:") {
                if let Some((tag, name)) = rest.split_once(':') {
                    if let (Ok(tag), false) = (tag.parse(), name.is_empty()) {
                        s.inputs.insert(tag, name.to_string());
                    }
                }
                continue;
            }
            let header = |k: &str| l.strip_prefix(k).and_then(|v| v.trim().parse::<f64>().ok());
            if page == 0 {
                unit = header("Unit:").unwrap_or(unit);
                mag = header("Magnification:").unwrap_or(mag);
                dx = header("X Offset:").unwrap_or(dx);
                dy = header("Y Offset:").unwrap_or(dy);
            }
            let Some(kind) = l.chars().next() else { continue };
            let rest = &l[kind.len_utf8()..];
            match kind {
                '{' => {
                    page = rest.parse().unwrap_or(0);
                    stack.clear();
                }
                '}' => page = 0,
                ']' | ')' => {
                    stack.pop();
                }
                '[' | '(' | 'v' | 'h' | 'x' | 'k' | 'g' | '$' | 'r' if page > 0 => {
                    let mut parts = rest.split(':');
                    let nums = |p: Option<&str>| -> Vec<Option<f64>> { p.unwrap_or("").split(',').map(|n| n.parse().ok()).collect() };
                    let (link, point, size) = (nums(parts.next()), nums(parts.next()), nums(parts.next()));
                    let get = |v: &[Option<f64>], i: usize| v.get(i).copied().flatten().unwrap_or(0.0);
                    let scale = unit * mag / 1000.0 / SP_PER_BP;
                    let x = (get(&point, 0) + dx) * scale;
                    // "=" repeats the last vertical position.
                    let v = point.get(1).copied().flatten().unwrap_or(last_v);
                    last_v = v;
                    let (tag, line) = (get(&link, 0) as u32, get(&link, 1) as u32);
                    if kind == '(' {
                        for i in stack.iter().flatten() {
                            s.boxes[*i].outer = true;
                        }
                        s.boxes.push(HBox {
                            page,
                            x,
                            base: (v + dy) * scale,
                            w: get(&size, 0) * scale,
                            h: get(&size, 1) * scale,
                            d: get(&size, 2) * scale,
                            outer: false,
                            tag,
                            line,
                        });
                        stack.push(Some(s.boxes.len() - 1));
                    } else {
                        if kind != '[' && kind != 'v' {
                            if let Some(parent) = stack.iter().rev().flatten().next() {
                                s.leaves.push(Leaf { parent: *parent, tag, line, x });
                            }
                        }
                        if kind == '[' {
                            stack.push(None);
                        }
                    }
                }
                _ => {}
            }
        }
        s
    }

    /// The first printed line that holds a source line, or the closest source line of that file.
    pub fn forward(&self, tag: u32, line: u32) -> Option<&HBox> {
        let visible = |b: &HBox| b.w > 0.0 && b.h + b.d > 0.0;
        self.leaves
            .iter()
            .filter(|l| l.tag == tag && visible(&self.boxes[l.parent]))
            .min_by_key(|l| l.line.abs_diff(line)) // the first one wins a tie, which is the first in reading order
            .map(|l| &self.boxes[l.parent])
    }

    /// The file tag and line that made a place on a page. `known` says which tags are project files.
    pub fn inverse(&self, page: u32, x: f64, y: f64, known: impl Fn(u32) -> bool) -> Option<(u32, u32)> {
        let mut own: HashMap<usize, Vec<&Leaf>> = HashMap::new();
        for l in self.leaves.iter().filter(|l| self.boxes[l.parent].page == page && known(l.tag)) {
            own.entry(l.parent).or_default().push(l);
        }
        // A figure is a box without text or boxes in it, so it counts by its own line.
        for (i, b) in self.boxes.iter().enumerate() {
            if b.page == page && !b.outer && b.h > 0.0 && known(b.tag) {
                own.entry(i).or_default();
            }
        }
        let score = |b: &HBox| {
            let out = |v: f64, lo: f64, hi: f64| (lo - v).max(v - hi).max(0.0);
            3.0 * out(y, b.base - b.h, b.base + b.d) + out(x, b.x, b.x + b.w)
        };
        // Of boxes at the same distance take the last one, which is the innermost.
        // Size does not tell: a scaled figure can be larger than the box around it.
        let best = own
            .keys()
            .copied()
            .filter(|&i| self.boxes[i].w > 0.0)
            .min_by(|&a, &b| score(&self.boxes[a]).total_cmp(&score(&self.boxes[b])).then(b.cmp(&a)))?;
        let leaf = own[&best].iter().min_by(|a, b| (a.x - x).abs().total_cmp(&(b.x - x).abs()));
        Some(leaf.map_or((self.boxes[best].tag, self.boxes[best].line), |l| (l.tag, l.line)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "SyncTeX Version:1\nInput:1:/p/main.tex\nInput:2:\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{1\n[1,9:0,6578176:6578176,6578176,0\n(1,3:657818,657818:3289088,65782,0\nx1,3:657818,657818\ng1,4:1973454,=\n)\n(1,7:657818,1315635:3289088,65782,0\nx1,7:657818,1315635\n)\n]\n}1\nInput:3:/p/a.tex\n";

    #[test]
    fn reads_boxes_and_goes_both_ways() {
        let s = SyncTex::parse(SAMPLE);
        assert_eq!(s.inputs.len(), 2);
        let b = s.forward(1, 7).unwrap();
        assert_eq!((b.page, b.x.round(), b.base.round(), b.w.round()), (1, 10.0, 20.0, 50.0));
        assert_eq!(s.forward(1, 100).unwrap().base.round(), 20.0);
        assert!(s.forward(3, 1).is_none());
        assert_eq!(s.inverse(1, 12.0, 10.0, |_| true), Some((1, 3)));
        assert_eq!(s.inverse(1, 40.0, 9.5, |_| true), Some((1, 4)));
        assert_eq!(s.inverse(1, 300.0, 21.0, |_| true), Some((1, 7)));
        assert_eq!(s.inverse(2, 1.0, 1.0, |_| true), None);
    }

    #[test]
    fn survives_damaged_data() {
        for t in ["", "{1\n)\n]\n(", "{1\n(1:2\nx\n$,,:::\n)", "Input:x", "{x\nx1,1:1,1"] {
            SyncTex::parse(t).inverse(1, 0.0, 0.0, |_| true);
        }
    }
}
