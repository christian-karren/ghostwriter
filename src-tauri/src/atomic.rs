use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::AppResult;

async fn create_unique_temp(dir: &Path) -> std::io::Result<(PathBuf, tokio::fs::File)> {
    for _ in 0..16 {
        let candidate = dir.join(format!(".ghostwriter-{}.tmp", Uuid::now_v7()));
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
            .await
        {
            Ok(file) => return Ok((candidate, file)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "failed to allocate unique temporary file",
    ))
}

async fn write_and_sync(file: &mut tokio::fs::File, bytes: &[u8]) -> std::io::Result<()> {
    file.write_all(bytes).await?;
    file.flush().await?;
    file.sync_all().await?;
    Ok(())
}

pub async fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty());
    if let Some(dir) = parent {
        tokio::fs::create_dir_all(dir).await?;
    }
    let dir = parent.unwrap_or_else(|| Path::new("."));
    let (tmp, mut file) = create_unique_temp(dir).await?;
    let write_result = write_and_sync(&mut file, bytes).await;
    drop(file);
    if let Err(err) = write_result {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(err.into());
    }
    if let Err(err) = tokio::fs::rename(&tmp, path).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(err.into());
    }
    Ok(())
}

pub async fn write_atomic_string(path: &Path, content: &str) -> AppResult<()> {
    write_atomic(path, content.as_bytes()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!("ghostwriter-{label}-{}", Uuid::now_v7()))
    }

    async fn list_entries(dir: &Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut rd = tokio::fs::read_dir(dir).await.unwrap();
        while let Some(entry) = rd.next_entry().await.unwrap() {
            out.push(entry.file_name().to_string_lossy().into_owned());
        }
        out.sort();
        out
    }

    #[tokio::test]
    async fn write_atomic_preserves_preexisting_tmp_siblings_on_replace() {
        let dir = test_dir("atomic-replace");
        tokio::fs::create_dir_all(&dir).await.unwrap();

        let dest = dir.join("draft.md");
        let md_tmp = dir.join("draft.md.tmp");
        let plain_tmp = dir.join("draft.tmp");
        let part_tmp = dir.join("draft.part.tmp");

        let md_tmp_bytes = b"unrelated draft.md.tmp sibling \x00\xff";
        let plain_tmp_bytes = b"unrelated draft.tmp sibling";
        let part_tmp_bytes = b"unrelated draft.part.tmp sibling";

        tokio::fs::write(&dest, b"original draft").await.unwrap();
        tokio::fs::write(&md_tmp, md_tmp_bytes).await.unwrap();
        tokio::fs::write(&plain_tmp, plain_tmp_bytes).await.unwrap();
        tokio::fs::write(&part_tmp, part_tmp_bytes).await.unwrap();

        let updated = "# Café — 日本語\n\nUpdated atomic payload ✍️";
        write_atomic_string(&dest, updated).await.unwrap();

        assert_eq!(tokio::fs::read_to_string(&dest).await.unwrap(), updated);
        assert_eq!(tokio::fs::read(&md_tmp).await.unwrap(), md_tmp_bytes);
        assert_eq!(tokio::fs::read(&plain_tmp).await.unwrap(), plain_tmp_bytes);
        assert_eq!(tokio::fs::read(&part_tmp).await.unwrap(), part_tmp_bytes);
        assert_eq!(
            list_entries(&dir).await,
            vec!["draft.md", "draft.md.tmp", "draft.part.tmp", "draft.tmp"]
        );

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn write_atomic_extensionless_preserves_part_tmp_sibling() {
        let dir = test_dir("atomic-noext");
        tokio::fs::create_dir_all(&dir).await.unwrap();

        let dest = dir.join("notes");
        let part_tmp = dir.join("notes.part.tmp");
        let sibling_bytes = b"keep me untouched";

        tokio::fs::write(&dest, b"old").await.unwrap();
        tokio::fs::write(&part_tmp, sibling_bytes).await.unwrap();

        write_atomic_string(&dest, "new notes").await.unwrap();

        assert_eq!(tokio::fs::read_to_string(&dest).await.unwrap(), "new notes");
        assert_eq!(tokio::fs::read(&part_tmp).await.unwrap(), sibling_bytes);
        assert_eq!(list_entries(&dir).await, vec!["notes", "notes.part.tmp"]);

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn write_atomic_cleans_up_temp_and_preserves_siblings_on_rename_failure() {
        let dir = test_dir("atomic-fail");
        let dest = dir.join("target.md");
        tokio::fs::create_dir_all(&dest).await.unwrap();
        tokio::fs::write(dest.join("nested"), b"non-empty dir")
            .await
            .unwrap();

        let sibling = dir.join("target.md.tmp");
        let sibling_bytes = b"preexisting sibling survives failure";
        tokio::fs::write(&sibling, sibling_bytes).await.unwrap();

        let err = write_atomic_string(&dest, "should fail rename").await;
        assert!(err.is_err());

        assert_eq!(tokio::fs::read(&sibling).await.unwrap(), sibling_bytes);
        assert_eq!(list_entries(&dir).await, vec!["target.md", "target.md.tmp"]);

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
