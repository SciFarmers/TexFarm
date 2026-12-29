//! Everything the app does on disk. No Tauri types here, so tests and `examples/bridge.rs` use the same code.
use crate::os;
use crate::synctex::SyncTex;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Instant;

pub type Res<T> = Result<T, String>;

const MAX_FILES: usize = 5000;
const MAX_TEXT_BYTES: u64 = 4_000_000;
const SKIP_DIRS: [&str; 4] = ["node_modules", "__pycache__", "target", "__MACOSX"];

fn err(context: &str, e: impl std::fmt::Display) -> String {
    format!("{context}: {e}")
}

/// The real path, without the `\\?\` that Windows puts in front of it: TeX does not understand that.
pub(crate) fn canonical(path: impl AsRef<Path>) -> std::io::Result<PathBuf> {
    dunce::canonicalize(path)
}

/// Resolve a project-relative path. Rejects absolute paths, `..` and symlinks that leave the project.
pub(crate) fn resolve(root: &str, path: &str) -> Res<PathBuf> {
    let rel = Path::new(path);
    // On Windows, `a.tex:b` is a hidden part of a file.
    if path.is_empty() || (cfg!(windows) && path.contains(':')) || !rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("{path}: not a path inside the project"));
    }
    let root = canonical(root).map_err(|e| err(root, e))?;
    let full = root.join(rel);
    // A new file does not exist yet, so check the closest folder that does.
    let mut probe = full.as_path();
    while fs::symlink_metadata(probe).is_err() {
        probe = probe.parent().ok_or("no parent folder")?;
    }
    let real = canonical(probe).map_err(|e| err(path, e))?;
    if !real.starts_with(&root) {
        return Err(format!("{path}: points outside the project"));
    }
    Ok(if probe == full { real } else { full })
}

/// Version stamp of a file: nanosecond mtime and size, as a string because JS numbers lose precision.
fn stamp(path: &Path) -> Res<String> {
    let m = fs::metadata(path).map_err(|e| err(&path.display().to_string(), e))?;
    Ok(os::stamp(&m))
}

#[derive(Serialize)]
pub struct Listing {
    pub files: Vec<String>,
    pub truncated: bool,
}

/// List project files. Stays on one file system, so mounted cluster folders are not walked.
pub fn list_files(root: &str) -> Res<Listing> {
    let base = canonical(root).map_err(|e| err(root, e))?;
    let disk = os::disk(&fs::metadata(&base).map_err(|e| err(root, e))?);
    let mut files = Vec::new();
    let mut truncated = false;
    let mut queue = std::collections::VecDeque::from([base.clone()]);
    'walk: while let Some(dir) = queue.pop_front() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue }; // does not follow symlinks
            if meta.is_dir() {
                if os::disk(&meta) == disk {
                    queue.push_back(entry.path());
                }
            } else {
                if files.len() == MAX_FILES {
                    truncated = true;
                    break 'walk;
                }
                if let Ok(rel) = entry.path().strip_prefix(&base) {
                    files.push(os::page_path(rel));
                }
            }
        }
    }
    Ok(Listing { files, truncated })
}

#[derive(Serialize)]
pub struct TextFile {
    pub text: String,
    pub stamp: String,
}

pub fn read_text(root: &str, path: &str) -> Res<TextFile> {
    let full = resolve(root, path)?;
    let stamp = stamp(&full)?;
    let bytes = fs::read(&full).map_err(|e| err(path, e))?;
    let text = String::from_utf8(bytes).map_err(|_| format!("{path}: not a UTF-8 text file"))?;
    Ok(TextFile { text, stamp })
}

/// The text of every .tex and .bib file, for completion, macro values and finding main documents.
pub fn read_sources(root: &str) -> Res<HashMap<String, String>> {
    let mut out = HashMap::new();
    for file in list_files(root)?.files {
        if ![".tex", ".bib", ".cls", ".sty"].iter().any(|e| file.ends_with(e)) {
            continue;
        }
        let Ok(full) = resolve(root, &file) else { continue };
        if fs::metadata(&full).map(|m| m.len() > MAX_TEXT_BYTES).unwrap_or(true) {
            continue;
        }
        if let Ok(text) = fs::read_to_string(&full) {
            out.insert(file, text);
        }
    }
    Ok(out)
}

pub fn read_bytes(root: &str, path: &str) -> Res<Vec<u8>> {
    fs::read(resolve(root, path)?).map_err(|e| err(path, e))
}

/// Current stamps. A missing file gives null.
pub fn stat_files(root: &str, paths: &[String]) -> Vec<Option<String>> {
    paths.iter().map(|p| resolve(root, p).and_then(|f| stamp(&f)).ok()).collect()
}

/// Open a web page in the default browser. Only web addresses, so nothing on the disk can be opened through it.
pub fn open_url(url: &str) -> Res<()> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(format!("{url}: not a web address"));
    }
    if url.contains(|c: char| c.is_whitespace() || c.is_control() || c == '"') {
        return Err("This web address has characters that do not belong there.".into());
    }
    let ok = os::open_url(url).status().map_err(|e| err("open", e))?.success();
    if ok { Ok(()) } else { Err(format!("{url} could not be opened")) }
}

#[derive(Serialize)]
pub struct WriteResult {
    /// False when the file changed on disk since `expected`; nothing is written then.
    pub written: bool,
    pub stamp: String,
}

/// Save through a temporary file and a rename, so a crash never leaves half a file.
/// `expected` is the stamp the editor loaded, "" for a file that must not exist, or null to overwrite.
pub fn write_text(root: &str, path: &str, text: &str, expected: Option<&str>) -> Res<WriteResult> {
    let full = resolve(root, path)?;
    let current = if full.exists() { stamp(&full)? } else { String::new() };
    if expected.is_some_and(|e| e != current) {
        return Ok(WriteResult { written: false, stamp: current });
    }
    let dir = full.parent().ok_or("no parent folder")?;
    fs::create_dir_all(dir).map_err(|e| err(path, e))?;
    let name = full.file_name().unwrap_or_default().to_string_lossy();
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        if let Ok(meta) = fs::metadata(&full) {
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, &full)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(err(path, e));
    }
    Ok(WriteResult { written: true, stamp: stamp(&full)? })
}

pub fn rename_file(root: &str, from: &str, to: &str) -> Res<()> {
    let (src, dst) = (resolve(root, from)?, resolve(root, to)?);
    if dst.exists() {
        return Err(format!("{to} already exists"));
    }
    fs::create_dir_all(dst.parent().ok_or("no parent folder")?).map_err(|e| err(to, e))?;
    fs::rename(src, dst).map_err(|e| err(from, e))
}

// ---- Compile ----

static GUIDE: include_dir::Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/guide");

/// Put the guide, which is a LaTeX project, into the home folder of the user, and give its path.
/// A file that is there stays as it is, because people change the guide to try the app.
pub fn open_guide() -> Res<String> {
    fn put(dir: &include_dir::Dir, to: &Path) -> std::io::Result<()> {
        for file in dir.files() {
            let path = to.join(file.path());
            fs::create_dir_all(path.parent().unwrap_or(to))?;
            if path.exists() {
                continue;
            }
            match file.contents_utf8().filter(|_| cfg!(windows)) {
                Some(text) => fs::write(path, text.replace(r"\newcommand{\cmdkey}{Cmd}", r"\newcommand{\cmdkey}{Ctrl}"))?,
                None => fs::write(path, file.contents())?,
            }
        }
        dir.dirs().try_for_each(|d| put(d, to))
    }
    let home = std::env::var("TEXFARM_HOME").map_or_else(|_| os::home(), |dir| Ok(dir.into()))?;
    // Each version has its own folder, so a new guide does not mix with an old one that somebody changed.
    let root = home.join(concat!("TexFarm Guide ", env!("CARGO_PKG_VERSION")));
    put(&GUIDE, &root).map_err(|e| err("TexFarm Guide", e))?;
    Ok(root.to_string_lossy().into_owned())
}

static PAPER: include_dir::Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/paper");

/// Start a small paper in a new folder. A folder that holds something is never touched.
pub fn new_paper(folder: &str) -> Res<String> {
    let dir = Path::new(folder);
    if !dir.is_absolute() {
        return Err("The new paper needs a full path.".into());
    }
    if dir.exists() && fs::read_dir(dir).map_or(true, |mut d| d.next().is_some()) {
        return Err("There is already something with this name. Choose another name for the new paper.".into());
    }
    fs::create_dir_all(dir).and_then(|_| PAPER.files().try_for_each(|f| fs::write(dir.join(f.path()), f.contents()))).map_err(|e| err("New paper", e))?;
    Ok(folder.into())
}

/// Where the app keeps the programs that it downloads.
pub(crate) fn support_dir() -> Res<PathBuf> {
    std::env::var("TEXFARM_SUPPORT").map_or_else(|_| os::support_dir(), |dir| Ok(dir.into()))
}

/// The folders with programs. TEXFARM_PATH replaces the list, for tests that act like a computer without TeX.
pub(crate) fn tool_path() -> std::ffi::OsString {
    if let Some(path) = std::env::var_os("TEXFARM_PATH") {
        return path;
    }
    let path = std::env::var_os("PATH").unwrap_or_else(|| "/usr/bin:/bin".into());
    let dirs = os::tool_dirs().into_iter().chain(std::env::split_paths(&path));
    std::env::join_paths(dirs).unwrap_or(path.clone())
}

pub(crate) fn find_tool(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&tool_path()).map(|d| d.join(os::program(name))).find(|p| p.is_file())
}
/// A program that the app downloaded.
pub(crate) fn own_tool(name: &str) -> Option<PathBuf> {
    support_dir().ok().map(|d| d.join(os::program(name))).filter(|p| p.is_file())
}
/// latexmk is a Perl script. TeX Live for Windows brings Perl, and MiKTeX does not.
fn find_latexmk() -> Option<PathBuf> {
    find_tool("latexmk").filter(|p| !p.to_string_lossy().to_lowercase().contains("miktex") || find_tool("perl").is_some())
}

/// A Tectonic of the user comes first, then the one that the app downloaded.
fn find_tectonic() -> Option<PathBuf> {
    find_tool("tectonic").or_else(|| own_tool("tectonic"))
}

#[derive(Serialize)]
pub struct ToolStatus {
    pub latexmk: bool,
    pub tectonic: bool,
    pub pandoc: bool,
    pub biber: bool,
}
pub fn tool_status() -> ToolStatus {
    ToolStatus { latexmk: find_latexmk().is_some(), tectonic: find_tectonic().is_some(), pandoc: crate::word::pandoc().is_some(), biber: biber_pair().is_some() }
}
pub fn install_tool(tool: &str) -> Res<()> {
    match tool {
        "tectonic" => install_tectonic(),
        "pandoc" => crate::word::install_pandoc(),
        "biber" => install_biber(),
        _ => Err(format!("{tool}: not a tool of this app")),
    }
}

/// The folders of downloads of one tool that are running, or that a closed app left behind.
fn downloads(name: &str) -> Vec<PathBuf> {
    let start = format!("download-{name}-");
    let dir = support_dir().and_then(|d| fs::read_dir(d).map_err(|e| e.to_string()));
    dir.into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&start)).map(|e| e.path()).collect()
}
/// Bytes of a tool that are here so far.
pub fn tool_progress(tool: &str) -> u64 {
    if tool == "biber" {
        // Two downloads, one after the other.
        let first = if biber_dir().is_ok_and(|d| d.join("biblatex").is_dir()) { BIBLATEX_BYTES } else { progress("biblatex") };
        return first + progress("biber");
    }
    progress(tool)
}
fn progress(name: &str) -> u64 {
    downloads(name).iter().filter_map(|d| fs::metadata(d.join("archive")).ok()).map(|m| m.len()).max().unwrap_or(0)
}

/// The official release of Tectonic. To update, change the version and all checksums from the GitHub release page.
const TECTONIC_VERSION: &str = "0.17.0";
const TECTONIC_BUILD: (&str, &str) = if cfg!(windows) {
    ("x86_64-pc-windows-msvc.zip", "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f")
} else if cfg!(target_arch = "aarch64") {
    ("aarch64-apple-darwin.tar.gz", "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667")
} else {
    ("x86_64-apple-darwin.tar.gz", "7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80")
};

/// Download one program of an official release into the support folder, and check it before use.
pub(crate) fn download_tool(what: &str, url: &str, sha: &str, member: &str, name: &str) -> Res<()> {
    download(what, url, sha, member, name, &support_dir()?.join(os::program(name)), false)
}
/// The same for a file or folder that goes to `dest`. With `gunzip` the checksum is the one of the .tar inside,
/// because GitHub may pack the source of a release again.
fn download(what: &str, url: &str, sha: &str, member: &str, name: &str, dest: &Path, gunzip: bool) -> Res<()> {
    let dir = support_dir()?;
    for old in downloads(name) {
        // curl stops after an hour, so an older folder belongs to an app that was closed.
        let age = fs::metadata(&old).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if age.is_some_and(|a| a.as_secs() > 3900) {
            let _ = fs::remove_dir_all(old);
        }
    }
    let work = dir.join(format!("download-{name}-{}", std::process::id()));
    fs::create_dir_all(&work).map_err(|e| err("support folder", e))?;
    // A slow network may take its time. A dead one may not.
    let curl = ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20", "--speed-limit", "2000", "--speed-time", "60", "--max-time", "3600", "-o", "archive", url];
    let result = run_in(&work, "curl", &curl).and_then(|_| {
        if gunzip {
            let packed = fs::File::open(work.join("archive")).map_err(|e| err(what, e))?;
            let mut tar = fs::File::create(work.join("tar")).map_err(|e| err(what, e))?;
            std::io::copy(&mut flate2::read::GzDecoder::new(packed), &mut tar).map_err(|e| err(what, e))?;
            drop(tar);
            fs::rename(work.join("tar"), work.join("archive")).map_err(|e| err(what, e))?;
        }
        unpack(&work, what, sha, member, dest)
    });
    let _ = fs::remove_dir_all(&work);
    result
}
/// Run a program of the system in a folder.
fn run_in(dir: &Path, tool: &str, args: &[&str]) -> Res<String> {
    let out = os::command(os::system_tool(tool)).args(args).current_dir(dir).output().map_err(|e| err(tool, e))?;
    if !out.status.success() {
        return Err(err(tool, String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}
fn checksum(file: &Path) -> Res<String> {
    use sha2::Digest;
    let bytes = fs::read(file).map_err(|e| err("download", e))?;
    Ok(sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect())
}
/// Take one program out of `work/archive`. It appears at its place only when it is whole and has the right checksum.
fn unpack(work: &Path, what: &str, sha: &str, member: &str, dest: &Path) -> Res<()> {
    if checksum(&work.join("archive"))? != sha {
        return Err(format!("The {what} download does not match its checksum, so it was deleted. Try again later."));
    }
    run_in(work, "tar", &["-xf", "archive", member])?; // the tar of macOS and of Windows reads zip files too
    fs::rename(work.join(member), dest).map_err(|e| err(what, e))
}

/// Download Tectonic (22 MB). It is not part of the app, because its PDF writer is GPL code.
fn install_tectonic() -> Res<()> {
    let (build, sha) = TECTONIC_BUILD;
    let v = TECTONIC_VERSION;
    let url = format!("https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40{v}/tectonic-{v}-{build}");
    download_tool("Tectonic", &url, sha, &os::program("tectonic"), "tectonic")
}

/// Biber, and the version of biblatex that writes the files it reads. Tectonic brings a biblatex of 2022 and no Biber,
/// and the two work only as a pair. To update, take a Biber and a biblatex that both name the same control file version.
const BIBER_VERSION: &str = "2.22";
const BIBER_BUILD: (&str, &str) = if cfg!(windows) {
    ("Windows/biber-MSWIN64.zip", "b3be34ac97b34aae93a4bd46788a71c80e9dc803c2601cfe211d423b417f40f9")
} else {
    ("MacOS/biber-darwin_universal.tar.gz", "b0dc9804c803057a65f8dd5399f4c10e8dde207678dc9806a90a9d232afa0f37")
};
const BIBLATEX: (&str, &str) = ("3.21", "2025/07/10");
const BIBLATEX_TAR: &str = "8f35615c0d5c18dbb28206ac47af66b53d66361ff4632bc6c93913dfd564e453";
const BIBLATEX_BYTES: u64 = 18_878_282;

fn biber_dir() -> Res<PathBuf> {
    Ok(support_dir()?.join(format!("biber-{BIBER_VERSION}")))
}
/// The folder with both, when it is complete.
fn biber_pair() -> Option<PathBuf> {
    biber_dir().ok().filter(|d| d.join(os::program("biber")).is_file() && d.join("biblatex").is_dir())
}
fn install_biber() -> Res<()> {
    let dir = biber_dir()?;
    fs::create_dir_all(&dir).map_err(|e| err("support folder", e))?;
    let (version, date) = BIBLATEX;
    if !dir.join("biblatex").is_dir() {
        let raw = dir.join("biblatex.new");
        let _ = fs::remove_dir_all(&raw);
        let url = format!("https://codeload.github.com/plk/biblatex/tar.gz/refs/tags/v{version}");
        download("biblatex", &url, BIBLATEX_TAR, &format!("biblatex-{version}/tex/latex/biblatex"), "biblatex", &raw, true)?;
        // The source leaves the version open, and the release script of biblatex writes it in.
        let sty = raw.join("biblatex.sty");
        let text = fs::read_to_string(&sty).map_err(|e| err("biblatex", e))?.replacen("{DATE}", &format!("{{{date}}}"), 1).replacen("{VERSION}", &format!("{{{version}}}"), 1);
        fs::write(&sty, text).and_then(|_| fs::rename(&raw, dir.join("biblatex"))).map_err(|e| err("biblatex", e))?;
    }
    let (build, sha) = BIBER_BUILD;
    let url = format!("https://downloads.sourceforge.net/project/biblatex-biber/biblatex-biber/{BIBER_VERSION}/binaries/{build}");
    let program = os::program("biber");
    download("Biber", &url, sha, &program, "biber", &dir.join(&program), false)
}
/// The log of a document that needs Biber names its control file.
fn calls_biber(log: &str) -> bool {
    log.contains(".bcf")
}
/// Tectonic looks in these folders before its own bundle.
fn use_pair(cmd: &mut Command, pair: &Path) {
    let styles = pair.join("biblatex");
    for dir in [styles.clone(), styles.join("bbx"), styles.join("cbx"), styles.join("lbx")] {
        cmd.arg("-Z").arg(format!("search-path={}", dir.display()));
    }
    let path = std::env::split_paths(&tool_path()).collect::<Vec<_>>();
    if let Ok(path) = std::env::join_paths(std::iter::once(pair.to_path_buf()).chain(path)) {
        cmd.env("PATH", path);
    }
}

/// Build output lives outside the project, so the app never touches a PDF that is tracked in git.
pub fn build_dir(root: &str) -> Res<PathBuf> {
    let real = canonical(root).map_err(|e| err(root, e))?;
    let mut hash: u64 = 0xcbf29ce484222325; // FNV-1a, stable between runs
    for b in real.to_string_lossy().bytes() {
        hash = (hash ^ b as u64).wrapping_mul(0x100000001b3);
    }
    let base = std::env::var("TEXFARM_CACHE").map_or_else(|_| os::cache_dir(), |dir| Ok(dir.into()))?;
    let name = real.file_name().unwrap_or_default().to_string_lossy().into_owned();
    Ok(base.join(format!("{name}-{hash:016x}")))
}

pub(crate) fn jobname(main: &str) -> Res<String> {
    Ok(Path::new(main).file_stem().ok_or("no main document")?.to_string_lossy().into_owned())
}

/// The PDF of a main document: the app's own build, else one that sits beside the source.
pub fn read_pdf(root: &str, main: &str) -> Res<Vec<u8>> {
    let main_path = resolve(root, main)?;
    let built = build_dir(root)?.join(format!("{}.pdf", jobname(main)?));
    fs::read(built).or_else(|_| fs::read(main_path.with_extension("pdf"))).map_err(|e| err("no PDF yet", e))
}

pub fn export_pdf(root: &str, main: &str, dest: &str) -> Res<String> {
    let bytes = read_pdf(root, main)?;
    let dest = with_ending(dest, "pdf");
    fs::write(&dest, bytes).map_err(|e| err(&dest, e))?;
    Ok(dest)
}

/// A save dialog can give a name without its ending, and then no program opens the file.
/// The dialog did not ask about the longer name, so a file that has it already stays, and this one gets a number.
pub(crate) fn with_ending(dest: &str, ending: &str) -> String {
    if dest.to_lowercase().ends_with(&format!(".{ending}")) {
        return dest.into();
    }
    let free = |name: &String| !Path::new(name).exists();
    std::iter::once(format!("{dest}.{ending}")).chain((2..).map(|n| format!("{dest} {n}.{ending}"))).find(free).unwrap()
}

#[derive(Serialize)]
pub struct CompileResult {
    pub ok: bool,
    pub stopped: bool,
    pub engine: String,
    pub ms: u64,
    pub log: String,
    /// The .aux text, which holds the printed number of every label.
    pub aux: String,
    /// A tool to install before the next build, because this paper cannot do without it.
    pub needs: Option<String>,
}

static RUNNING: AtomicU32 = AtomicU32::new(0);
static STOPPED: AtomicBool = AtomicBool::new(false);

pub fn stop_compile() {
    let pid = RUNNING.load(Ordering::SeqCst);
    if pid > 0 {
        STOPPED.store(true, Ordering::SeqCst);
        os::stop(pid); // also pdflatex under latexmk
    }
}

fn lossy(path: &Path) -> String {
    fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

/// "auto" is latexmk with pdfLaTeX when TeX is installed, else Tectonic.
fn pick_engine(engine: &str) -> &str {
    match engine {
        "auto" if find_latexmk().is_some() => "pdflatex",
        "auto" => "tectonic",
        other => other,
    }
}

/// Run a TeX program in `dir`. Gives its exit status and its log.
fn run_tex(mut cmd: Command, dir: &Path, out: &Path, job: &str) -> Res<(bool, String)> {
    let console_path = out.join(format!("{job}.console"));
    let console = fs::File::create(&console_path).map_err(|e| err("cache folder", e))?;
    let log_path = out.join(format!("{job}.log"));
    let _ = fs::remove_file(&log_path);
    if !cmd.get_envs().any(|(name, _)| name == "PATH") {
        cmd.env("PATH", tool_path());
    }
    cmd.current_dir(dir)
        .env("max_print_line", "10000") // no hard wraps in the log, so it can be parsed
        .stdin(Stdio::null())
        .stdout(console.try_clone().map_err(|e| e.to_string())?)
        .stderr(console);
    os::own_group(&mut cmd);
    STOPPED.store(false, Ordering::SeqCst);
    let mut child = cmd.spawn().map_err(|e| err("TeX", e))?;
    RUNNING.store(child.id(), Ordering::SeqCst);
    let status = child.wait();
    RUNNING.store(0, Ordering::SeqCst);
    let mut log = lossy(&log_path);
    if log.is_empty() {
        log = lossy(&console_path);
    }
    Ok((status.map_err(|e| e.to_string())?.success(), log))
}

/// True when the paper names .bib files, none of them is there, and its finished reference list is. arXiv gives papers like this.
fn only_bbl(root: &str, main_path: &Path) -> bool {
    let dir = main_path.parent().unwrap_or(Path::new(""));
    if !main_path.with_extension("bbl").is_file() {
        return false;
    }
    let mut names = Vec::new();
    for (path, text) in read_sources(root).unwrap_or_default() {
        if !path.ends_with(".tex") {
            continue;
        }
        for line in text.lines() {
            let code = line.split('%').next().unwrap_or("");
            for part in code.split("\\bibliography{").skip(1) {
                names.extend(part.split('}').next().unwrap_or("").split(',').map(|n| n.trim().trim_end_matches(".bib").to_string()));
            }
        }
    }
    !names.is_empty() && !names.iter().any(|n| dir.join(format!("{n}.bib")).is_file())
}
/// Where the copy of a main document lies that reads its .bbl. See `compile`.
fn bbl_copy(out: &Path, main_path: &Path) -> PathBuf {
    out.join("with-bbl").join(main_path.file_name().unwrap_or_default())
}

pub fn compile(root: &str, main: &str, engine: &str) -> Res<CompileResult> {
    let start = Instant::now();
    let pair = biber_pair();
    // The log of the last build tells if this paper uses Biber. When that has changed, one more run is needed.
    let last = calls_biber(&lossy(&build_dir(root)?.join(format!("{}.log", jobname(main)?))));
    let mut result = compile_once(root, main, engine, pair.as_deref().filter(|_| last))?;
    if result.engine == "tectonic" && !result.stopped {
        let now = calls_biber(&result.log);
        if now && pair.is_none() {
            result.needs = Some("biber".into());
        } else if now != last && pair.is_some() {
            result = compile_once(root, main, engine, pair.as_deref().filter(|_| now))?;
        }
    }
    // The PDF writer of Tectonic can lose an object of a large paper with many figures and links. It works when it does not
    // pack the objects, which makes the file a little larger. A mark in the build folder saves the failed run next time.
    if result.engine == "tectonic" && !result.stopped && !result.ok {
        let out = build_dir(root)?;
        let console = lossy(&out.join(format!("{}.console", jobname(main)?)));
        let mark = out.join(if console.contains("TFM \"bbm") { NO_BBM } else { LOOSE });
        if console.contains("xdvipdfmx engine had an unrecoverable error") && !mark.exists() {
            fs::write(&mark, "").map_err(|e| err("cache folder", e))?;
            let used = calls_biber(&result.log);
            result = compile_once(root, main, engine, pair.as_deref().filter(|_| used))?;
            if !result.ok && !out.join(main_pdf(main)?).exists() {
                let _ = fs::remove_file(&mark); // it did not help
            }
        }
    }
    result.ms = start.elapsed().as_millis() as u64;
    Ok(result)
}
/// The name of the mark for a paper whose PDF objects must not be packed.
const LOOSE: &str = "loose-objects";
/// The same for a paper with the package bbm. Its fonts exist only as METAFONT, which Tectonic cannot run,
/// so the signs come from dsfont, such as the 1 of an indicator.
const NO_BBM: &str = "no-bbm";
fn main_pdf(main: &str) -> Res<String> {
    Ok(format!("{}.pdf", jobname(main)?))
}
fn compile_once(root: &str, main: &str, engine: &str, pair: Option<&Path>) -> Res<CompileResult> {
    let main_path = resolve(root, main)?;
    let main_dir = main_path.parent().ok_or("no parent folder")?;
    let out = build_dir(root)?;
    fs::create_dir_all(&out).map_err(|e| err("cache folder", e))?;
    let engine = pick_engine(engine);
    let file = main_path.file_name().unwrap_or_default();
    let mut cmd;
    if engine == "tectonic" {
        let tool = find_tectonic().ok_or("Tectonic is not installed yet.")?;
        cmd = os::command(tool);
        cmd.args(["-X", "compile", "--synctex", "--keep-logs", "--keep-intermediates", "--outdir"]).arg(&out);
        cmd.arg("-Z").arg(format!("search-path={}", out.display()));
        // One missing image must not cost the whole PDF. latexmk below does the same with nonstopmode.
        cmd.args(["-Z", "continue-on-errors"]);
        if let Some(pair) = pair {
            use_pair(&mut cmd, pair);
        }
        let copy = bbl_copy(&out, &main_path);
        let _ = fs::remove_file(&copy);
        let mut head = Vec::new();
        if out.join(LOOSE).exists() {
            head.extend(b"\\AtBeginDocument{\\special{dvipdfmx:config C 0x0040}}");
        }
        if out.join(NO_BBM).exists() {
            head.extend(b"\\AtBeginDocument{\\DeclareMathAlphabet{\\mathbbm}{U}{dsrom}{m}{n}}");
        }
        if only_bbl(root, &main_path) {
            // Tectonic always runs BibTeX, which would write an empty list over the one of the paper. latexmk does not.
            // So a copy of the main document reads the list by itself. It adds no line, so all line numbers stay.
            head.extend(b"\\AtBeginDocument{\\renewcommand\\bibliography[1]{\\input{\\jobname.bbl}}}");
            let _ = fs::remove_file(out.join(file).with_extension("bbl"));
        }
        if !head.is_empty() {
            let mut text = head;
            text.extend(fs::read(&main_path).map_err(|e| err(main, e))?);
            fs::create_dir_all(copy.parent().unwrap_or(&out)).and_then(|_| fs::write(&copy, text)).map_err(|e| err("cache folder", e))?;
            cmd.arg("-Z").arg(format!("search-path={}", main_dir.display())).arg(&copy);
        } else {
            cmd.arg(file);
        }
    } else {
        let mode = match engine {
            "pdflatex" => "-pdf",
            "xelatex" => "-pdfxe",
            "lualatex" => "-pdflua",
            _ => return Err(format!("unknown engine {engine}")),
        };
        let tool = find_latexmk().ok_or("latexmk not found. Install TeX Live, or choose Tectonic.")?;
        cmd = os::command(tool);
        cmd.args([mode, "-synctex=1", "-interaction=nonstopmode", "-file-line-error"]);
        cmd.arg(format!("-outdir={}", out.display())).arg(file);
        // The build folder comes first, so xr finds a fresh .aux of the other document before an old one.
        cmd.env("TEXINPUTS", os::tex_inputs(&out));
    }
    let job = jobname(main)?;
    let (ok, log) = run_tex(cmd, main_dir, &out, &job)?;
    Ok(CompileResult {
        ok: ok && !log.lines().any(|l| l.starts_with("! ")), // Tectonic then ends with success
        stopped: STOPPED.load(Ordering::SeqCst),
        engine: engine.into(),
        ms: 0,
        needs: None,
        log,
        aux: lossy(&out.join(format!("{job}.aux"))),
    })
}

/// The LaTeX files that Tectonic has downloaded in the running build, and the last one. It gets them when a paper needs them.
pub fn build_progress(root: &str, main: &str) -> Res<(usize, String)> {
    let console = lossy(&build_dir(root)?.join(format!("{}.console", jobname(main)?)));
    let names = console.lines().filter_map(|l| l.strip_prefix("note: downloading "));
    Ok(names.fold((0, String::new()), |(n, _), name| (n + 1, name.trim().into())))
}

/// Build a document that the app made, as if it stood beside the main document. One run, for drawings without references.
pub(crate) fn compile_text(root: &str, main: &str, engine: &str, tex: &str, out: &Path) -> Res<Vec<u8>> {
    let main_dir = resolve(root, main)?.parent().ok_or("no parent folder")?.to_path_buf();
    let (file, pdf) = (out.join("drawings.tex"), out.join("drawings.pdf"));
    let _ = fs::remove_file(&pdf);
    fs::write(&file, tex).map_err(|e| err("cache folder", e))?;
    let engine = pick_engine(engine);
    let mut cmd;
    if engine == "tectonic" {
        cmd = os::command(find_tectonic().ok_or("Tectonic is not installed yet.")?);
        cmd.args(["-X", "compile", "--reruns", "0", "--keep-logs", "-Z", "continue-on-errors", "--outdir"]).arg(out);
        cmd.arg("-Z").arg(format!("search-path={}", main_dir.display())).arg(&file);
        if let Some(pair) = biber_pair().filter(|_| jobname(main).is_ok_and(|job| calls_biber(&lossy(&build_dir(root).unwrap_or_default().join(format!("{job}.log")))))) {
            use_pair(&mut cmd, &pair);
        }
    } else {
        cmd = os::command(find_tool(engine).ok_or(format!("{engine} not found"))?);
        cmd.arg("-interaction=nonstopmode").arg(format!("-output-directory={}", out.display())).arg(&file);
        cmd.env("TEXINPUTS", os::tex_inputs(&build_dir(root)?));
    }
    let (_, log) = run_tex(cmd, &main_dir, out, "drawings")?;
    fs::read(&pdf).map_err(|_| log.lines().find(|l| l.starts_with('!') || l.starts_with("error")).unwrap_or("TeX made no PDF").to_string())
}

// ---- SyncTeX ----

/// The SyncTeX data of a document, and the project path of every input file in it.
fn open_synctex(root: &str, main: &str) -> Res<(SyncTex, HashMap<u32, String>)> {
    let out = build_dir(root)?;
    let sync = SyncTex::open(&out.join(format!("{}.synctex.gz", jobname(main)?)))?;
    let base = canonical(root).map_err(|e| err(root, e))?;
    let main_path = resolve(root, main)?;
    let main_dir = main_path.parent().ok_or("no parent folder")?.to_path_buf();
    let copy = canonical(bbl_copy(&out, &main_path)).ok();
    let files = sync
        .inputs
        .iter()
        .filter_map(|(tag, name)| {
            let mut real = canonical(main_dir.join(name)).ok()?;
            if Some(&real) == copy.as_ref() {
                real = canonical(&main_path).ok()?;
            }
            Some((*tag, os::page_path(real.strip_prefix(&base).ok()?)))
        })
        .collect();
    Ok((sync, files))
}

#[derive(Serialize)]
pub struct PdfPlace {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Source line to a box in the PDF, in points from the top left of the page.
pub fn source_to_pdf(root: &str, main: &str, path: &str, line: u32) -> Res<PdfPlace> {
    let (sync, files) = open_synctex(root, main)?;
    let b = files
        .iter()
        .filter(|(_, f)| *f == path)
        .find_map(|(tag, _)| sync.forward(*tag, line))
        .ok_or("This file has no text in the PDF. Build the PDF again, or check the main document.")?;
    Ok(PdfPlace { page: b.page, x: b.x, y: b.base - b.h, w: b.w, h: b.h + b.d })
}

#[derive(Serialize)]
pub struct SourcePlace {
    pub path: String,
    pub line: u32,
}

pub fn pdf_to_source(root: &str, main: &str, page: u32, x: f64, y: f64) -> Res<SourcePlace> {
    let (sync, files) = open_synctex(root, main)?;
    // A generated .bbl is not in the project, so a click in the references goes to the closest project text.
    let (tag, line) = sync.inverse(page, x, y, |t| files.contains_key(&t)).ok_or("No source for this place. Build the PDF again first.")?;
    Ok(SourcePlace { path: files[&tag].clone(), line })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("sections")).unwrap();
        fs::write(
            dir.path().join("main.tex"),
            "\\documentclass{article}\n\\begin{document}\n\\input{sections/a}\n\\end{document}\n",
        )
        .unwrap();
        fs::write(dir.path().join("sections/a.tex"), "First line.\n\nSecond paragraph \\label{x}.\n").unwrap();
        dir
    }

    #[test]
    fn opens_only_web_addresses() {
        for bad in ["file:///etc/hosts", "/Applications", "-a Terminal", "javascript:1", "https://a.org/ -x", "https://a.org/\"&calc"] {
            assert!(open_url(bad).is_err());
        }
    }
    #[test]
    fn rejects_paths_outside_the_project() {
        let dir = project();
        let root = dir.path().to_str().unwrap();
        for p in ["../x.tex", "/etc/hosts", "", "sections/../../x"] {
            assert!(read_text(root, p).is_err(), "{p}");
        }
        #[cfg(windows)]
        for p in [r"..\x.tex", r"C:\Windows\win.ini", "C:main.tex", "main.tex:hidden", r"\\server\share\x.tex"] {
            assert!(read_text(root, p).is_err() && write_text(root, p, "", None).is_err(), "{p}");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc", dir.path().join("link")).unwrap();
        #[cfg(unix)]
        assert!(read_text(root, "link/hosts").is_err() && write_text(root, "link/new.tex", "", None).is_err());
    }

    #[test]
    fn the_guide_keeps_what_the_user_changed() {
        let home = tempfile::tempdir().unwrap();
        std::env::set_var("TEXFARM_HOME", home.path());
        let root = open_guide().unwrap();
        let main = read_text(&root, "main.tex").unwrap().text;
        assert!(main.contains(if cfg!(windows) { r"\cmdkey}{Ctrl}" } else { r"\cmdkey}{Cmd}" }));
        write_text(&root, "main.tex", "mine", None).unwrap();
        fs::remove_file(Path::new(&root).join("refs.bib")).unwrap();
        assert_eq!(open_guide().unwrap(), root);
        assert_eq!(read_text(&root, "main.tex").unwrap().text, "mine");
        assert!(read_text(&root, "refs.bib").is_ok());
    }

    #[test]
    fn progress_names_the_file_that_tectonic_gets() {
        let dir = project();
        let root = dir.path().to_str().unwrap();
        assert_eq!(build_progress(root, "main.tex").unwrap(), (0, String::new()));
        let out = build_dir(root).unwrap();
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("main.console"), "note: Running TeX ...\nnote: downloading article.cls\r\nnote: downloading float.sty\n").unwrap();
        assert_eq!(build_progress(root, "main.tex").unwrap(), (2, "float.sty".into()));
        fs::remove_dir_all(out).unwrap();
    }

    #[test]
    fn paths_have_the_same_form_on_every_system() {
        let dir = project();
        let root = dir.path().to_str().unwrap();
        assert_eq!(list_files(root).unwrap().files, ["main.tex", "sections/a.tex"]);
        assert!(read_sources(root).unwrap().contains_key("sections/a.tex"));
        assert!(!build_dir(root).unwrap().to_string_lossy().contains('?'));
    }

    #[test]
    fn save_refuses_to_overwrite_an_outside_change() {
        let dir = project();
        let root = dir.path().to_str().unwrap();
        let loaded = read_text(root, "main.tex").unwrap();
        fs::write(dir.path().join("main.tex"), "changed elsewhere").unwrap();
        assert!(!write_text(root, "main.tex", "mine", Some(&loaded.stamp)).unwrap().written);
        assert_eq!(read_text(root, "main.tex").unwrap().text, "changed elsewhere");
        assert!(write_text(root, "main.tex", "mine", None).unwrap().written);
        assert!(!write_text(root, "main.tex", "", Some("")).unwrap().written);
        assert!(write_text(root, "new/b.tex", "", Some("")).unwrap().written);
    }

    #[cfg(unix)]
    #[test]
    fn save_keeps_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = project();
        let file = dir.path().join("main.tex");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        write_text(dir.path().to_str().unwrap(), "main.tex", "x", None).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
    }

    #[test]
    fn a_download_is_used_only_when_it_is_whole() {
        let dir = tempfile::tempdir().unwrap();
        let (work, dest) = (dir.path().join("work"), dir.path().join("tool"));
        fs::create_dir_all(work.join("in")).unwrap();
        fs::write(work.join("in/tool"), "program").unwrap();
        for (args, kind) in [(["-czf", "archive", "in/tool"], "tar.gz"), (["-caf", "a.zip", "in/tool"], "zip")] {
            run_in(&work, "tar", &args).unwrap();
            if kind == "zip" {
                fs::rename(work.join("a.zip"), work.join("archive")).unwrap();
            }
            let sha = checksum(&work.join("archive")).unwrap();
            // A wrong file, such as the login page of a hotel network.
            let e = unpack(&work, "Tool", &"0".repeat(64), "in/tool", &dest).unwrap_err();
            assert!(e.contains("checksum") && !dest.exists());
            // The right file without the program in it.
            assert!(unpack(&work, "Tool", &sha, "in/other", &dest).is_err() && !dest.exists());
            unpack(&work, "Tool", &sha, "in/tool", &dest).unwrap();
            assert_eq!(fs::read_to_string(&dest).unwrap(), "program");
            fs::remove_file(&dest).unwrap();
            fs::write(work.join("in/tool"), "program").unwrap();
            // Half a download.
            let whole = fs::read(work.join("archive")).unwrap();
            fs::write(work.join("archive"), &whole[..whole.len() / 2]).unwrap();
            assert!(unpack(&work, "Tool", &sha, "in/tool", &dest).is_err() && !dest.exists());
        }
        assert!(install_tool("../curl").is_err());
    }

    /// Downloads 69 MB. Run it after a version change: cargo test -- --ignored --test-threads=1
    #[test]
    #[ignore]
    fn installs_both_tools_on_a_computer_without_tex() {
        let support = tempfile::tempdir().unwrap();
        std::env::set_var("TEXFARM_SUPPORT", support.path());
        std::env::set_var("TEXFARM_PATH", if cfg!(windows) { r"C:\Windows\System32" } else { "/usr/bin:/bin" });
        assert!(!tool_status().latexmk && !tool_status().tectonic);
        // Both at the same time, as on the first start.
        let pandoc = std::thread::spawn(|| install_tool("pandoc"));
        install_tool("tectonic").unwrap();
        pandoc.join().unwrap().unwrap();
        assert!(tool_status().tectonic && tool_status().pandoc);
        assert_eq!(fs::read_dir(support.path()).unwrap().count(), 2); // nothing else stays behind
        let dir = project();
        let root = dir.path().to_str().unwrap();
        let r = compile(root, "main.tex", "auto").unwrap();
        assert!(r.ok && r.engine == "tectonic", "{}", r.log);
        let place = source_to_pdf(root, "main.tex", "sections/a.tex", 3).unwrap();
        let back = pdf_to_source(root, "main.tex", 1, place.x + 5.0, place.y + place.h / 2.0).unwrap();
        assert_eq!((back.path.as_str(), back.line), ("sections/a.tex", 3));
        // Tectonic has no fonts for bbm. The file of the author stays as it is.
        fs::write(dir.path().join("bbm.tex"), "\\documentclass{article}\\usepackage{bbm}\\begin{document}$\\mathbbm{1}_A$\\end{document}\n").unwrap();
        let r = compile(root, "bbm.tex", "tectonic").unwrap();
        assert!(r.ok, "{}", r.log);
        assert!(!fs::read_to_string(dir.path().join("bbm.tex")).unwrap().contains("dsrom"));
        fs::remove_dir_all(build_dir(root).unwrap()).unwrap();
    }

    /// Downloads Tectonic, Biber and biblatex, about 115 MB.
    #[test]
    #[ignore]
    fn builds_a_paper_that_needs_biber() {
        let support = tempfile::tempdir().unwrap();
        std::env::set_var("TEXFARM_SUPPORT", support.path());
        std::env::set_var("TEXFARM_PATH", if cfg!(windows) { r"C:\Windows\System32" } else { "/usr/bin:/bin" });
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        fs::write(dir.path().join("main.tex"), "\\documentclass{article}\\usepackage[style=authoryear]{biblatex}\\addbibresource{r.bib}\\begin{document}See \\textcite{cow}.\\printbibliography\\end{document}").unwrap();
        fs::write(dir.path().join("r.bib"), "@book{cow, author={Farmer, Ann}, title={Cows}, publisher={Field}, year={2020}}").unwrap();
        install_tool("tectonic").unwrap();
        assert_eq!(compile(root, "main.tex", "tectonic").unwrap().needs.as_deref(), Some("biber"));
        install_tool("biber").unwrap();
        for _ in 0..2 {
            let r = compile(root, "main.tex", "tectonic").unwrap();
            assert!(r.ok && r.needs.is_none(), "{}", r.log);
            assert!(!r.log.contains("undefined") && r.log.contains("biblatex.sty"), "{}", r.log);
        }
        assert!(lossy(&build_dir(root).unwrap().join("main.bbl")).contains("Farmer"));
        fs::remove_dir_all(build_dir(root).unwrap()).unwrap();
    }

    #[test]
    fn a_new_paper_never_writes_over_something() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("cows");
        let name = folder.to_str().unwrap();
        assert_eq!(new_paper(name).unwrap(), name);
        assert!(folder.join("main.tex").is_file() && folder.join("refs.bib").is_file());
        fs::write(folder.join("main.tex"), "mine").unwrap();
        assert!(new_paper(name).is_err() && new_paper("cows").is_err() && new_paper(folder.join("main.tex").to_str().unwrap()).is_err());
        assert_eq!(fs::read_to_string(folder.join("main.tex")).unwrap(), "mine");
    }

    /// Needs latexmk.
    #[test]
    fn compiles_outside_the_project_and_syncs_both_ways() {
        let dir = project();
        let root = dir.path().to_str().unwrap();
        let before = list_files(root).unwrap().files;
        let r = compile(root, "main.tex", "pdflatex").unwrap();
        assert!(r.ok, "{}", r.log);
        assert!(r.aux.contains("\\newlabel{x}"));
        assert_eq!(list_files(root).unwrap().files, before);
        let place = source_to_pdf(root, "main.tex", "sections/a.tex", 3).unwrap();
        assert_eq!(place.page, 1);
        let back = pdf_to_source(root, "main.tex", 1, place.x + 5.0, place.y + place.h / 2.0).unwrap();
        assert_eq!((back.path.as_str(), back.line), ("sections/a.tex", 3));

        fs::write(dir.path().join("sections/a.tex"), "\\nosuchmacro\n").unwrap();
        let r = compile(root, "main.tex", "pdflatex").unwrap();
        assert!(!r.ok && r.log.contains("Undefined control sequence"));
        fs::remove_dir_all(build_dir(root).unwrap()).unwrap();
    }
    #[test]
    fn a_paper_with_only_its_bbl_keeps_its_references() {
        if find_tectonic().is_none() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let bbl = "\\begin{thebibliography}{1}\n\\bibitem{bean} Bean. Rows of corn.\n\\end{thebibliography}\n";
        fs::write(dir.path().join("main.bbl"), bbl).unwrap();
        fs::write(dir.path().join("main.tex"), "\\documentclass{article}\n\\begin{document}\nCorn \\cite{bean}.\n\\bibliographystyle{plain}\n\\bibliography{gone}\n\\end{document}\n").unwrap();
        let r = compile(root, "main.tex", "tectonic").unwrap();
        assert!(r.ok && r.aux.contains("\\bibcite{bean}{1}"), "{}", r.log);
        assert_eq!(fs::read_to_string(dir.path().join("main.bbl")).unwrap(), bbl);
        let place = source_to_pdf(root, "main.tex", "main.tex", 3).unwrap();
        assert_eq!(pdf_to_source(root, "main.tex", place.page, place.x + 5.0, place.y + place.h / 2.0).unwrap().path, "main.tex");
        // With its .bib, BibTeX makes the list again.
        fs::write(dir.path().join("gone.bib"), "@article{bean, author={Bean, B.}, title={Rows}, journal={Farm}, year={2020}}\n").unwrap();
        let r = compile(root, "main.tex", "tectonic").unwrap();
        assert!(r.ok && fs::read_to_string(build_dir(root).unwrap().join("main.bbl")).unwrap().contains("Farm"), "{}", r.log);
        fs::remove_dir_all(build_dir(root).unwrap()).unwrap();
    }
}
