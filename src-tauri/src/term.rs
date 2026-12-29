//! Terminals for the assistant pane. Each one runs a command in the project folder, in the shell of the user,
//! so the PATH, the sign-in and the API keys are the ones of their own terminal. The app never reads those keys.
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex};

struct Session {
    master: Box<dyn MasterPty + Send>,
    input: Box<dyn Write + Send>,
    child: Box<dyn ChildKiller + Send + Sync>,
}
static SESSIONS: LazyLock<Mutex<HashMap<u32, Session>>> = LazyLock::new(Default::default);
static NEXT: AtomicU32 = AtomicU32::new(1);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(2), pixel_width: 0, pixel_height: 0 }
}

/// `output` gets every chunk of the terminal, and an empty one when the command ends. An empty command opens the shell.
pub fn open(root: &str, command: &str, cols: u16, rows: u16, output: impl Fn(Vec<u8>) + Send + 'static) -> Result<u32, String> {
    let pty = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::from_argv(crate::os::shell(command).into_iter().map(Into::into).collect());
    cmd.cwd(root);
    // The installer of Claude Code for Windows does not put its folder in PATH, and people then see "not recognized".
    #[cfg(windows)]
    if let Some(path) = cmd.get_env("PATH").map(|p| p.to_owned()) {
        let home = crate::os::home()?;
        let more = [home.join(r".local\bin"), home.join(r"AppData\Roaming\npm")];
        if let Ok(all) = std::env::join_paths(std::env::split_paths(&path).chain(more)) {
            cmd.env("PATH", all);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("COLORFGBG", "0;15"); // dark text on a light background, for programs that ask
    if cfg!(unix) && std::env::var("LANG").is_err() {
        cmd.env("LANG", "en_US.UTF-8"); // apps started from Finder have none
    }
    let mut child = pty.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pty.slave); // else the reader never sees the end
    let mut reader = pty.master.try_clone_reader().map_err(|e| e.to_string())?;
    let input = pty.master.take_writer().map_err(|e| e.to_string())?;
    let id = NEXT.fetch_add(1, Ordering::SeqCst);
    SESSIONS.lock().unwrap().insert(id, Session { master: pty.master, input, child: child.clone_killer() });
    // Windows ends the output only when the terminal is closed, and not when the program ends.
    let ended = std::thread::spawn(move || {
        if cfg!(windows) {
            let _ = child.wait();
            drop(SESSIONS.lock().unwrap().remove(&id));
        }
        child
    });
    std::thread::spawn(move || {
        let mut buf = [0; 16384];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            output(buf[..n].to_vec());
        }
        let _ = ended.join().map(|mut child| child.wait());
        SESSIONS.lock().unwrap().remove(&id);
        output(Vec::new());
    });
    Ok(id)
}

pub fn write(id: u32, data: &str) {
    if let Some(s) = SESSIONS.lock().unwrap().get_mut(&id) {
        let _ = s.input.write_all(data.as_bytes()).and_then(|_| s.input.flush());
    }
}
pub fn resize(id: u32, cols: u16, rows: u16) {
    if let Some(s) = SESSIONS.lock().unwrap().get(&id) {
        let _ = s.master.resize(size(cols, rows));
    }
}
pub fn close(id: u32) {
    if let Some(mut s) = SESSIONS.lock().unwrap().remove(&id) {
        let _ = s.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[cfg(unix)]
    #[test]
    fn runs_a_command_in_the_project_and_takes_input() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        let (tx, rx) = mpsc::channel();
        let id = open(root.to_str().unwrap(), "pwd; read x; echo \"got $x\"; stty size", 91, 33, move |b| tx.send(b).unwrap()).unwrap();
        write(id, "hello\n");
        let mut all = String::new();
        loop {
            let chunk = rx.recv_timeout(Duration::from_secs(20)).expect("no end of the command");
            if chunk.is_empty() {
                break;
            }
            all += &String::from_utf8_lossy(&chunk);
        }
        assert!(all.contains(root.to_str().unwrap()) && all.contains("got hello") && all.contains("33 91"), "{all}");
        write(id, "late"); // the session is gone, so this does nothing
        close(id);
    }

    #[cfg(windows)]
    #[test]
    fn runs_a_command_in_the_project_and_takes_input() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let (tx, rx) = mpsc::channel();
        let id = open(root.to_str().unwrap(), "cd & set /p x= & call echo got %^x%", 91, 33, move |b| tx.send(b).unwrap()).unwrap();
        let mut all = String::new();
        let mut typed = false;
        loop {
            let chunk = rx.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no end of the command: {all}"));
            if chunk.is_empty() {
                break;
            }
            let text = String::from_utf8_lossy(&chunk).into_owned();
            if text.contains("\x1b[6n") {
                write(id, "\x1b[1;1R"); // Windows asks where the cursor is, and xterm.js answers
            }
            all += &text;
            if !typed && all.contains(root.file_name().unwrap().to_str().unwrap()) {
                typed = true;
                write(id, "hello\r");
            }
        }
        assert!(all.contains("got hello"), "{all}");
        write(id, "late");
        close(id);
    }
}
