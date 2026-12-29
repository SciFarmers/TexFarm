//! Word export: gives the page the output of the last build, and runs pandoc on the text that src/word made of it.
use crate::core::*;
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Official pandoc. To update, change the version and all checksums from its GitHub release page.
const PANDOC_VERSION: &str = "3.15";
const PANDOC_BUILD: (&str, &str) = if cfg!(windows) {
    ("windows-x86_64", "e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247")
} else if cfg!(target_arch = "aarch64") {
    ("arm64-macOS", "71b87dae3a842e217588afcc2a263562eed7e97c262b15793721d7a687f17903")
} else {
    ("x86_64-macOS", "90e0c66d00fb4dd2333c11d26498f57093548a68e58a1d0f5ffe874dd8624ca8")
};

pub(crate) fn pandoc() -> Option<PathBuf> {
    find_tool("pandoc").or_else(|| own_tool("pandoc"))
}

/// Download pandoc. It is one program without anything to install, but it is GPL, so it is not part of the app.
pub(crate) fn install_pandoc() -> Res<()> {
    let (build, sha) = PANDOC_BUILD;
    let v = PANDOC_VERSION;
    let url = format!("https://github.com/jgm/pandoc/releases/download/{v}/pandoc-{v}-{build}.zip");
    let member = if cfg!(windows) { format!("pandoc-{v}/pandoc.exe") } else { format!("pandoc-{v}-{}/bin/pandoc", build.trim_end_matches("-macOS")) };
    download_tool("Pandoc", &url, sha, &member, "pandoc")
}

fn work_dir(root: &str) -> Res<PathBuf> {
    Ok(build_dir(root)?.join("word"))
}

#[derive(Serialize)]
pub struct WordBuild {
    /// Name of the main document without its extension.
    pub main: String,
    pub aux: HashMap<String, String>,
    pub bbl: String,
}

/// Start a new export. Gives the .aux and .bbl files of the last build, which hold every printed number.
pub fn word_begin(root: &str, main: &str) -> Res<WordBuild> {
    let work = work_dir(root)?;
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(work.join("figures")).map_err(|e| e.to_string())?;
    let text = |p: &Path| fs::read(p).map(|b| String::from_utf8_lossy(&b).into_owned());
    let main_dir = resolve(root, main)?.parent().ok_or("no parent folder")?.to_path_buf();
    let built = build_dir(root)?;
    let mut aux = HashMap::new();
    // The build folder comes last, because its files are newer.
    // \include writes an .aux for each chapter, in the same folders as the sources.
    let mut dirs = vec![(built.clone(), 0), (main_dir.clone(), 3)];
    let mut found = Vec::new();
    while let Some((dir, depth)) = dirs.pop() {
        for path in fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()) {
            if path.is_dir() && depth < 3 && path != work {
                dirs.push((path, depth + 1));
            } else {
                found.push(path);
            }
        }
    }
    for path in found {
        if path.extension().is_some_and(|e| e == "aux") {
            if let (Some(stem), Ok(t)) = (path.file_stem(), text(&path)) {
                aux.insert(stem.to_string_lossy().into_owned(), t);
            }
        }
    }
    let main = jobname(main)?.to_string();
    // Papers often come with their .bbl and without the .bib. Then the build makes no new one.
    let name = format!("{main}.bbl");
    let bbl = text(&built.join(&name)).or_else(|_| text(&main_dir.join(&name))).unwrap_or_default();
    Ok(WordBuild { main, aux, bbl })
}

/// Add one figure as PNG. `name` is a file name without a folder or extension.
pub fn word_figure(root: &str, name: &str, png: &[u8]) -> Res<()> {
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err(format!("{name}: not a figure name"));
    }
    fs::write(work_dir(root)?.join("figures").join(format!("{name}.png")), png).map_err(|e| format!("{name}: {e}"))
}

/// PDF pages with the parts of the paper that only TeX can draw.
pub fn word_render(root: &str, main: &str, engine: &str, tex: &str) -> Res<Vec<u8>> {
    compile_text(root, main, engine, tex, &work_dir(root)?)
}

#[derive(Serialize)]
pub struct WordResult {
    /// The .docx in base64. The page still has to style it.
    pub docx: String,
    /// Commands and files that pandoc left out, so the user knows what to check.
    pub skipped: Vec<String>,
    /// Mathematics that pandoc could not write as a formula. It stands in the file as TeX code.
    pub formulas: Vec<String>,
}

pub fn word_convert(root: &str, tex: &str) -> Res<WordResult> {
    let work = work_dir(root)?;
    let pandoc = pandoc().ok_or("Word export is not set up yet.")?;
    fs::write(work.join("paper.tex"), tex).map_err(|e| e.to_string())?;
    let out = crate::os::command(pandoc)
        .current_dir(&work)
        .args(["--verbose", "--log=pandoc.json", "paper.tex", "-f", "latex", "-t", "docx", "-o", "paper.docx"])
        .output()
        .map_err(|e| format!("pandoc: {e}"))?;
    if !out.status.success() {
        let text = String::from_utf8_lossy(&out.stderr).into_owned();
        return Err(format!("pandoc: {}", text.lines().filter(|l| !l.starts_with("[INFO]")).collect::<Vec<_>>().join(" ")));
    }
    let docx = base64::engine::general_purpose::STANDARD.encode(fs::read(work.join("paper.docx")).map_err(|e| e.to_string())?);
    let log = fs::read_to_string(work.join("pandoc.json")).unwrap_or_default();
    let log: Vec<serde_json::Value> = serde_json::from_str(&log).unwrap_or_default();
    let formulas = log.iter().filter(|e| e["type"] == "CouldNotConvertTeXMath").filter_map(|e| e["contents"].as_str().map(String::from)).collect();
    let mut skipped: Vec<String> = log
        .iter()
        .filter_map(|e| match e["type"].as_str()? {
            "SkippedContent" => e["contents"].as_str().map(String::from),
            "CouldNotFetchResource" => e["resource"].as_str().map(String::from),
            _ => None,
        })
        .collect();
    skipped.sort();
    skipped.dedup();
    Ok(WordResult { docx, skipped, formulas })
}

/// Write the finished file to the place that the user picked in the save dialog.
/// Gives the real place, because a name without an ending gets one.
pub fn word_save(root: &str, dest: &str, docx: &[u8]) -> Res<String> {
    let dest = with_ending(dest, "docx");
    fs::write(&dest, docx).map_err(|e| format!("{dest}: {e}"))?;
    let _ = fs::remove_dir_all(work_dir(root)?);
    Ok(dest)
}
