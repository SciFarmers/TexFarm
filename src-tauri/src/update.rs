//! New versions of the app. The plugin accepts only what is signed with our key (`pubkey` in tauri.conf.json).
use crate::core::Res;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// A new version that is here and has the right signature, but is not installed yet.
#[derive(Default)]
pub struct Ready(Mutex<Option<(Update, Vec<u8>)>>);

async fn newer(app: &AppHandle) -> Res<Option<Update>> {
    let updater = app.updater_builder().timeout(Duration::from_secs(120)).build().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| e.to_string())
}

/// The version that is newer than this one, if there is one.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Res<Option<String>> {
    Ok(newer(&app).await?.map(|u| u.version))
}

#[tauri::command]
pub async fn download_update(app: AppHandle, ready: State<'_, Ready>) -> Res<()> {
    let update = newer(&app).await?.ok_or("There is no newer version.")?;
    let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    *ready.0.lock().unwrap() = Some((update, bytes));
    Ok(())
}

/// Put the new version in the place of this app. macOS keeps the old one running until `restart_app`.
/// Windows closes the app here, and the installer starts the new one. So the page saves before this.
#[tauri::command]
pub async fn install_update(ready: State<'_, Ready>) -> Res<()> {
    let (update, bytes) = ready.0.lock().unwrap().take().ok_or("The new version is not downloaded yet.")?;
    update.install(bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart()
}
