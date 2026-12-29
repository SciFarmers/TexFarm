pub mod core;
mod os;
mod synctex;
pub mod term;
mod update;
pub mod word;

use core::*;
use std::collections::HashMap;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{ipc::Response, Emitter};

// Every command is async, so disk and TeX work never blocks the window.

#[tauri::command(async)]
fn list_files(root: String) -> Res<Listing> {
    core::list_files(&root)
}
#[tauri::command(async)]
fn read_text(root: String, path: String) -> Res<TextFile> {
    core::read_text(&root, &path)
}
#[tauri::command(async)]
fn read_sources(root: String) -> Res<HashMap<String, String>> {
    core::read_sources(&root)
}
#[tauri::command(async)]
fn read_bytes(root: String, path: String) -> Res<Response> {
    core::read_bytes(&root, &path).map(Response::new)
}
#[tauri::command(async)]
fn read_pdf(root: String, main: String) -> Res<Response> {
    core::read_pdf(&root, &main).map(Response::new)
}
#[tauri::command(async)]
fn stat_files(root: String, paths: Vec<String>) -> Vec<Option<String>> {
    core::stat_files(&root, &paths)
}
#[tauri::command(async)]
fn write_text(root: String, path: String, text: String, expected: Option<String>) -> Res<WriteResult> {
    core::write_text(&root, &path, &text, expected.as_deref())
}
#[tauri::command(async)]
fn open_url(url: String) -> Res<()> {
    core::open_url(&url)
}
#[tauri::command(async)]
fn rename_file(root: String, from: String, to: String) -> Res<()> {
    core::rename_file(&root, &from, &to)
}
#[tauri::command(async)]
fn export_pdf(root: String, main: String, dest: String) -> Res<String> {
    core::export_pdf(&root, &main, &dest)
}
#[tauri::command(async)]
fn compile(root: String, main: String, engine: String) -> Res<CompileResult> {
    core::compile(&root, &main, &engine)
}
#[tauri::command(async)]
fn build_progress(root: String, main: String) -> Res<(usize, String)> {
    core::build_progress(&root, &main)
}
#[tauri::command(async)]
fn new_paper(folder: String) -> Res<String> {
    core::new_paper(&folder)
}
#[tauri::command(async)]
fn open_guide() -> Res<String> {
    core::open_guide()
}
#[tauri::command(async)]
fn tool_status() -> ToolStatus {
    core::tool_status()
}
#[tauri::command(async)]
fn install_tool(tool: String) -> Res<()> {
    core::install_tool(&tool)
}
#[tauri::command(async)]
fn tool_progress(tool: String) -> u64 {
    core::tool_progress(&tool)
}
#[tauri::command(async)]
fn stop_compile() {
    core::stop_compile()
}
#[tauri::command(async)]
fn source_to_pdf(root: String, main: String, path: String, line: u32) -> Res<PdfPlace> {
    core::source_to_pdf(&root, &main, &path, line)
}
#[tauri::command(async)]
fn pdf_to_source(root: String, main: String, page: u32, x: f64, y: f64) -> Res<SourcePlace> {
    core::pdf_to_source(&root, &main, page, x, y)
}

#[tauri::command(async)]
fn word_begin(root: String, main: String) -> Res<word::WordBuild> {
    word::word_begin(&root, &main)
}
#[tauri::command(async)]
fn word_figure(root: String, name: String, png: String) -> Res<()> {
    word::word_figure(&root, &name, &decode(&png)?)
}
#[tauri::command(async)]
fn word_convert(root: String, tex: String) -> Res<word::WordResult> {
    word::word_convert(&root, &tex)
}
#[tauri::command(async)]
fn word_render(root: String, main: String, engine: String, tex: String) -> Res<Response> {
    word::word_render(&root, &main, &engine, &tex).map(Response::new)
}
#[tauri::command(async)]
fn word_save(root: String, dest: String, docx: String) -> Res<String> {
    word::word_save(&root, &dest, &decode(&docx)?)
}
pub fn decode(data: &str) -> Res<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn term_open(root: String, command: String, cols: u16, rows: u16, output: tauri::ipc::Channel<Response>) -> Res<u32> {
    term::open(&root, &command, cols, rows, move |bytes| {
        let _ = output.send(Response::new(bytes));
    })
}
#[tauri::command]
fn term_write(id: u32, data: String) {
    term::write(id, &data) // not async, so keys stay in order
}
#[tauri::command]
fn term_resize(id: u32, cols: u16, rows: u16) {
    term::resize(id, cols, rows)
}
#[tauri::command]
fn term_close(id: u32) {
    term::close(id)
}

/// `open -a "TexFarm" --args /path/to/project` opens that folder.
#[tauri::command(async)]
fn start_folder() -> Option<String> {
    std::env::args().nth(1).filter(|a| std::path::Path::new(a).is_dir())
}

pub fn run() {
    tauri::Builder::default()
        .manage(update::Ready::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .menu(|app| {
            let sep = || PredefinedMenuItem::separator(app);
            // Quit and Open go through the page, which saves the open file first.
            let quit = MenuItem::with_id(app, "quit", "Quit TexFarm", true, if cfg!(windows) { None } else { Some("Cmd+Q") })?;
            let about = MenuItem::with_id(app, "about", "About TexFarm", true, None::<&str>)?;
            let guide = MenuItem::with_id(app, "guide", "Open the Guide", true, None::<&str>)?;
            let new = MenuItem::with_id(app, "new", "New Paper…", true, if cfg!(windows) { None } else { Some("Cmd+N") })?;
            let open = MenuItem::with_id(app, "open", "Open Folder…", true, if cfg!(windows) { None } else { Some("Cmd+O") })?;
            let update = MenuItem::with_id(app, "update", "Check for Updates…", true, None::<&str>)?;
            let licences = MenuItem::with_id(app, "licences", "Licences", true, None::<&str>)?;
            // On Windows the page handles all keys itself, and there is no app menu.
            #[cfg(windows)]
            return Menu::with_items(app, &[
                &Submenu::with_items(app, "File", true, &[&new, &open, &sep()?, &quit])?,
                &Submenu::with_items(app, "Help", true, &[&guide, &update, &licences, &about])?,
            ]);
            #[cfg(not(windows))]
            Menu::with_items(
                app,
                &[
                    &Submenu::with_items(app, "TexFarm", true, &[
                        &about,
                        &update,
                        &licences,
                        &sep()?,
                        &PredefinedMenuItem::hide(app, None)?,
                        &PredefinedMenuItem::hide_others(app, None)?,
                        &sep()?,
                        &quit,
                    ])?,
                    &Submenu::with_items(app, "File", true, &[&new, &open, &guide])?,
                    // No Undo or Redo here: the native items would bypass the editor's own history.
                    &Submenu::with_items(app, "Edit", true, &[
                        &PredefinedMenuItem::cut(app, None)?,
                        &PredefinedMenuItem::copy(app, None)?,
                        &PredefinedMenuItem::paste(app, None)?,
                        &PredefinedMenuItem::select_all(app, None)?,
                    ])?,
                    &Submenu::with_items(app, "Window", true, &[
                        &PredefinedMenuItem::minimize(app, None)?,
                        &PredefinedMenuItem::fullscreen(app, None)?,
                    ])?,
                ],
            )
        })
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            word_begin, word_figure, word_convert, word_render, word_save,
            term_open, term_write, term_resize, term_close, start_folder, open_url, list_files, read_text, read_sources, read_bytes, read_pdf, stat_files, write_text, rename_file,
            export_pdf, compile, build_progress, new_paper, open_guide, tool_status, install_tool, tool_progress, stop_compile, source_to_pdf, pdf_to_source,
            update::check_update, update::download_update, update::install_update, update::restart_app
        ])
        .run(tauri::generate_context!())
        .expect("could not start TexFarm");
}
