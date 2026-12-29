//! Everything that differs between macOS and Windows. The rest of the backend is the same on both.
use std::path::{Path, PathBuf};
use std::process::Command;

pub use system::*;

/// The home folder of the user.
pub fn home() -> Result<PathBuf, String> {
    std::env::home_dir().filter(|h| !h.as_os_str().is_empty()).ok_or_else(|| "The home folder is not known.".into())
}

/// A path inside the project as the page knows it: with `/`, on every system.
pub fn page_path(relative: &Path) -> String {
    let text = relative.to_string_lossy();
    if cfg!(windows) { text.replace('\\', "/") } else { text.into_owned() }
}

/// The value of TEXINPUTS: `first`, then the folder of the document, then the normal places.
pub fn tex_inputs(first: &Path) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    format!("{}{sep}.{sep}", first.display())
}

#[cfg(unix)]
mod system {
    use super::*;
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::process::CommandExt;

    /// Version stamp of a file: nanosecond mtime and size.
    pub fn stamp(m: &std::fs::Metadata) -> String {
        format!("{}.{}.{}", m.mtime(), m.mtime_nsec(), m.size())
    }
    /// The file system of a folder.
    pub fn disk(m: &std::fs::Metadata) -> u64 {
        m.dev()
    }
    pub fn command(program: impl AsRef<Path>) -> Command {
        Command::new(program.as_ref())
    }
    /// Make a TeX run the leader of its own group, so `stop` also reaches the programs that it starts.
    pub fn own_group(cmd: &mut Command) {
        cmd.process_group(0);
    }
    pub fn stop(pid: u32) {
        unsafe { libc::killpg(pid as i32, libc::SIGTERM) };
    }
    pub fn open_url(url: &str) -> Command {
        let mut cmd = command("/usr/bin/open");
        cmd.arg(url);
        cmd
    }
    /// Where the app keeps the programs that it downloads.
    pub fn support_dir() -> Result<PathBuf, String> {
        Ok(home()?.join("Library/Application Support/texfarm"))
    }
    pub fn cache_dir() -> Result<PathBuf, String> {
        Ok(home()?.join("Library/Caches/texfarm"))
    }
    /// Apps started from Finder get a bare PATH, so these places of TeX tools come first.
    pub fn tool_dirs() -> Vec<PathBuf> {
        let home = home().unwrap_or_default();
        ["/Library/TeX/texbin".into(), home.join(".local/bin"), home.join(".cargo/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()].into()
    }
    pub fn program(name: &str) -> String {
        name.into()
    }
    /// A program that is part of the system.
    pub fn system_tool(name: &str) -> PathBuf {
        Path::new("/usr/bin").join(name)
    }
    /// What the assistant pane runs: `line` in the login shell of the user, or only the shell.
    pub fn shell(line: &str) -> Vec<String> {
        let shell = std::env::var("SHELL").ok().filter(|s| s.starts_with('/')).unwrap_or_else(|| "/bin/zsh".into());
        let mut all = vec![shell, "-l".into(), "-i".into()];
        if !line.is_empty() {
            all.extend(["-c".into(), line.into()]);
        }
        all
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::process::CommandExt;

    pub fn stamp(m: &std::fs::Metadata) -> String {
        format!("{}.{}", m.last_write_time(), m.file_size())
    }
    /// Mounted folders are links on Windows, and links are never walked.
    pub fn disk(_: &std::fs::Metadata) -> u64 {
        0
    }
    pub fn command(program: impl AsRef<Path>) -> Command {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000; // else a black window opens for each build
        let mut cmd = Command::new(program.as_ref());
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    pub fn own_group(_: &mut Command) {}
    pub fn stop(pid: u32) {
        let _ = command(system_tool("taskkill")).args(["/T", "/F", "/PID", &pid.to_string()]).output();
    }
    /// Not `cmd /c start`, which would read `&` in an address as a second command.
    pub fn open_url(url: &str) -> Command {
        let mut cmd = command(system_tool("rundll32"));
        cmd.arg("url.dll,FileProtocolHandler").arg(url);
        cmd
    }
    /// The folder that the installer knows as the data of the app. The app itself is in `TexFarm` beside it.
    fn data() -> Result<PathBuf, String> {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map_or_else(|| Ok::<_, String>(home()?.join("AppData/Local")), Ok)?;
        Ok(local.join("org.scifarmers.texfarm"))
    }
    pub fn support_dir() -> Result<PathBuf, String> {
        Ok(data()?.join("tools"))
    }
    pub fn cache_dir() -> Result<PathBuf, String> {
        Ok(data()?.join("builds"))
    }
    /// The installers of TeX Live and MiKTeX set PATH, and apps get it.
    pub fn tool_dirs() -> Vec<PathBuf> {
        Vec::new()
    }
    pub fn program(name: &str) -> String {
        format!("{name}.exe")
    }
    pub fn system_tool(name: &str) -> PathBuf {
        let windows = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
        windows.join("System32").join(program(name))
    }
    /// cmd runs the assistants, because PowerShell blocks the scripts that npm installs.
    pub fn shell(line: &str) -> Vec<String> {
        let tool = |n: &str| system_tool(n).to_string_lossy().into_owned();
        if line.is_empty() {
            vec![tool(r"WindowsPowerShell\v1.0\powershell"), "-NoLogo".into()]
        } else {
            vec![tool("cmd"), "/D".into(), "/C".into(), line.into()]
        }
    }
}
