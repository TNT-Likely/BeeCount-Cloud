use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::State;

const SUPPORTED_EXTENSIONS: &[&str] = &["csv", "xls", "xlsx"];

#[derive(Clone, Default)]
pub struct LaunchState {
    files: Arc<Mutex<Vec<PathBuf>>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LaunchFile {
    pub path: String,
    pub extension: String,
}

impl LaunchState {
    pub fn from_process_args() -> Self {
        let state = Self::default();
        let files = std::env::args().skip(1).filter_map(|value| {
            let path = PathBuf::from(value);
            is_supported_file(&path).then_some(path)
        });
        state.add_files(files);
        state
    }

    pub fn add_files<I>(&self, files: I)
    where
        I: IntoIterator<Item = PathBuf>,
    {
        let Ok(mut pending) = self.files.lock() else {
            return;
        };
        for file in files {
            if is_supported_file(&file) && !pending.iter().any(|existing| existing == &file) {
                pending.push(file);
            }
        }
    }

    pub fn add_urls<I>(&self, urls: I)
    where
        I: IntoIterator<Item = url::Url>,
    {
        self.add_files(urls.into_iter().filter_map(|url| url.to_file_path().ok()));
    }

    pub fn take_files(&self) -> Vec<LaunchFile> {
        let Ok(mut pending) = self.files.lock() else {
            return Vec::new();
        };
        pending
            .drain(..)
            .filter_map(|path| launch_file(path).ok())
            .collect()
    }
}

fn is_supported_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| {
                SUPPORTED_EXTENSIONS
                    .iter()
                    .any(|supported| extension.eq_ignore_ascii_case(supported))
            })
            .unwrap_or(false)
}

fn launch_file(path: PathBuf) -> anyhow::Result<LaunchFile> {
    let path = path.canonicalize()?;
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    Ok(LaunchFile {
        path: path.to_string_lossy().into_owned(),
        extension,
    })
}

#[tauri::command]
pub fn desktop_launch_files(state: State<'_, LaunchState>) -> Vec<LaunchFile> {
    state.take_files()
}
