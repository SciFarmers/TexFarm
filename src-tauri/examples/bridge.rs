//! Runs one backend command for the browser dev server: `bridge <command>`, JSON arguments on stdin.
//! It writes raw bytes for files and PDFs, and JSON for everything else. Errors go to stderr with exit code 1.
use serde_json::{json, Value};
use std::io::{Read, Write};
use texfarm_lib::{core::*, decode, term, word::*};

fn run(cmd: &str, a: &Value) -> Res<Vec<u8>> {
    let s = |k: &str| a[k].as_str().unwrap_or_default();
    let js = |v: Value| Ok(v.to_string().into_bytes());
    let root = s("root");
    match cmd {
        "list_files" => js(json!(list_files(root)?)),
        "read_text" => js(json!(read_text(root, s("path"))?)),
        "read_sources" => js(json!(read_sources(root)?)),
        "read_bytes" => read_bytes(root, s("path")),
        "read_pdf" => read_pdf(root, s("main")),
        "stat_files" => {
            let paths: Vec<String> = serde_json::from_value(a["paths"].clone()).map_err(|e| e.to_string())?;
            js(json!(stat_files(root, &paths)))
        }
        "write_text" => js(json!(write_text(root, s("path"), s("text"), a["expected"].as_str())?)),
        "rename_file" => js(json!(rename_file(root, s("from"), s("to"))?)),
        "export_pdf" => js(json!(export_pdf(root, s("main"), s("dest"))?)),
        "compile" => js(json!(compile(root, s("main"), s("engine"))?)),
        "check_update" => js(Value::Null), // only the packaged app can replace itself
        "build_progress" => js(json!(build_progress(root, s("main"))?)),
        "new_paper" => js(json!(new_paper(s("folder"))?)),
        "open_guide" => js(json!(open_guide()?)),
        "tool_status" => js(json!(tool_status())),
        "install_tool" => js(json!(install_tool(s("tool"))?)),
        "tool_progress" => js(json!(tool_progress(s("tool")))),
        "word_begin" => js(json!(word_begin(root, s("main"))?)),
        "word_figure" => js(json!(word_figure(root, s("name"), &decode(s("png"))?)?)),
        "word_render" => word_render(root, s("main"), s("engine"), s("tex")),
        "word_convert" => js(json!(word_convert(root, s("tex"))?)),
        "word_save" => js(json!(word_save(root, s("dest"), &decode(s("docx"))?)?)),
        "source_to_pdf" => js(json!(source_to_pdf(root, s("main"), s("path"), a["line"].as_u64().unwrap_or(1) as u32)?)),
        "pdf_to_source" => js(json!(pdf_to_source(
            root,
            s("main"),
            a["page"].as_u64().unwrap_or(1) as u32,
            a["x"].as_f64().unwrap_or(0.0),
            a["y"].as_f64().unwrap_or(0.0)
        )?)),
        _ => Err(format!("{cmd} is not available in the browser")),
    }
}

/// `bridge term`: one terminal for the dev server. Each line on stdin is JSON; the terminal goes to stdout as it is.
fn terminal() {
    let mut id = 0;
    for line in std::io::stdin().lines().map_while(Result::ok) {
        let a: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let n = |k: &str| a[k].as_u64().unwrap_or(80) as u16;
        if let Some(root) = a["root"].as_str() {
            id = term::open(root, a["command"].as_str().unwrap_or(""), n("cols"), n("rows"), |b| {
                if b.is_empty() {
                    std::process::exit(0);
                }
                let mut out = std::io::stdout();
                let _ = out.write_all(&b).and_then(|_| out.flush());
            })
            .unwrap();
        } else if let Some(data) = a["data"].as_str() {
            term::write(id, data);
        } else {
            term::resize(id, n("cols"), n("rows"));
        }
    }
    term::close(id);
}

fn main() {
    let cmd = std::env::args().nth(1).unwrap_or_default();
    if cmd == "term" {
        return terminal();
    }
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    match run(&cmd, &serde_json::from_str(&input).unwrap_or(Value::Null)) {
        Ok(bytes) => std::io::stdout().write_all(&bytes).unwrap(),
        Err(e) => {
            eprint!("{e}");
            std::process::exit(1);
        }
    }
}
