use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Resource, ResourceId};
use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize)]
pub struct ExportDirectory {
    id: ResourceId,
    path: String,
}

// Only a native save dialog can grant a writable directory. Subsequent calls
// pass its resource ID and a single Markdown file name.
struct BatchDirectory(PathBuf);
impl Resource for BatchDirectory {}

fn create_unique<T>(
    parent: &Path,
    stem: &str,
    extension: &str,
    create: impl Fn(&Path) -> io::Result<T>,
) -> io::Result<(PathBuf, T)> {
    let mut number = 1;
    loop {
        let name = if number == 1 {
            format!("{stem}{extension}")
        } else {
            format!("{stem} ({number}){extension}")
        };
        let path = parent.join(name);
        match create(&path) {
            Ok(value) => return Ok((path, value)),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => number += 1,
            Err(error) => return Err(error),
        }
    }
}

impl BatchDirectory {
    fn create(path: &Path) -> io::Result<Self> {
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let (directory, ()) = create_unique(parent, name, "", |p| fs::create_dir(p))?;
        Ok(Self(directory))
    }

    fn write(&self, name: &str, content: &str) -> io::Result<()> {
        let stem = name
            .strip_suffix(".md")
            .filter(|stem| !stem.trim().is_empty() && !stem.contains(['/', '\\', ':', '\0']))
            .ok_or(io::ErrorKind::InvalidInput)?;
        if !self.0.symlink_metadata()?.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        let (path, mut file) = create_unique(&self.0, stem, ".md", |p| File::create_new(p))?;
        if let Err(error) = file
            .write_all(content.as_bytes())
            .and_then(|_| file.flush())
        {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(error);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn begin_session_export(
    app: AppHandle,
    default_name: String,
    title: String,
) -> Result<Option<ExportDirectory>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title(title)
            .set_file_name(default_name)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        let directory = BatchDirectory::create(&path).map_err(|e| e.to_string())?;
        let path = directory.0.to_string_lossy().into_owned();
        let id = app.resources_table().add(directory);
        Ok(Some(ExportDirectory { id, path }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_session_export(
    app: AppHandle,
    id: ResourceId,
    file_name: String,
    content: String,
) -> Result<(), String> {
    let directory = app
        .resources_table()
        .get::<BatchDirectory>(id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || directory.write(&file_name, &content))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn finish_session_export(app: AppHandle, id: ResourceId) -> Result<(), String> {
    app.resources_table()
        .take::<BatchDirectory>(id)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_new_directories_and_files_without_overwriting() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("项目");
        let first = BatchDirectory::create(&path).unwrap();
        let second = BatchDirectory::create(&path).unwrap();
        assert_eq!(second.0, root.path().join("项目 (2)"));
        first.write("记录.md", "first").unwrap();
        first.write("记录.md", "second").unwrap();
        assert_eq!(fs::read_to_string(path.join("记录.md")).unwrap(), "first");
        assert_eq!(
            fs::read_to_string(path.join("记录 (2).md")).unwrap(),
            "second"
        );
    }

    #[test]
    fn accepts_only_markdown_leaves_in_the_chosen_directory() {
        let root = tempfile::tempdir().unwrap();
        let batch = BatchDirectory::create(&root.path().join("export")).unwrap();
        for name in ["../a.md", "/a.md", r"..\a.md", "C:a.md", "a.txt", ".md"] {
            assert_eq!(
                batch.write(name, "").unwrap_err().kind(),
                io::ErrorKind::InvalidInput
            );
        }
        assert_eq!(batch.0.read_dir().unwrap().count(), 0);
    }
}
