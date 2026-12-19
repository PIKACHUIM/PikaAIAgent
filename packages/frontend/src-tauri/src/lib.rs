use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[derive(serde::Serialize)]
struct LocalEntry {
  name: String,
  path: String,
  is_dir: bool,
  size: u64,
}

#[derive(serde::Serialize)]
struct CommandResult {
  code: i32,
  stdout: String,
  stderr: String,
}

fn local_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
  let root = base.join("local-workspace");
  fs::create_dir_all(&root).map_err(|e| e.to_string())?;
  root.canonicalize().map_err(|e| e.to_string())
}

fn normalize_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
  if rel.contains(':') {
    return Err("不允许使用绝对路径".into());
  }
  let cleaned = rel.replace('\\', "/");
  if cleaned.split('/').any(|part| part == "..") {
    return Err("不允许使用 .. 路径".into());
  }
  Ok(root.join(cleaned.trim_start_matches('/')))
}

fn resolve_existing(root: &Path, rel: &str) -> Result<PathBuf, String> {
  let joined = normalize_join(root, rel)?;
  let canonical = joined
    .canonicalize()
    .map_err(|e| format!("路径不存在或不可访问：{e}"))?;
  if !canonical.starts_with(root) {
    return Err("路径超出本地工作区".into());
  }
  Ok(canonical)
}

fn relative_path(root: &Path, path: &Path) -> String {
  path.strip_prefix(root)
    .unwrap_or(path)
    .to_string_lossy()
    .replace('\\', "/")
}

fn truncate(bytes: Vec<u8>) -> String {
  let text = String::from_utf8_lossy(&bytes).to_string();
  if text.chars().count() > 100_000 {
    text.chars().take(100_000).collect::<String>() + "\n…（输出已截断）"
  } else {
    text
  }
}

#[tauri::command]
fn local_workspace_root(app: tauri::AppHandle) -> Result<String, String> {
  Ok(local_root(&app)?.display().to_string())
}

#[tauri::command]
fn local_list_dir(app: tauri::AppHandle, path: String) -> Result<Vec<LocalEntry>, String> {
  let root = local_root(&app)?;
  let dir = if path.trim().is_empty() {
    root.clone()
  } else {
    resolve_existing(&root, &path)?
  };
  if !dir.is_dir() {
    return Err("目标不是目录".into());
  }
  let mut entries = Vec::new();
  let iter = fs::read_dir(&dir).map_err(|e| e.to_string())?;
  for item in iter {
    let item = item.map_err(|e| e.to_string())?;
    let meta = item.metadata().map_err(|e| e.to_string())?;
    entries.push(LocalEntry {
      name: item.file_name().to_string_lossy().to_string(),
      path: relative_path(&root, &item.path()),
      is_dir: meta.is_dir(),
      size: meta.len(),
    });
  }
  entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
  Ok(entries)
}

#[tauri::command]
fn local_read_file(app: tauri::AppHandle, path: String) -> Result<String, String> {
  let root = local_root(&app)?;
  let file = resolve_existing(&root, &path)?;
  if !file.is_file() {
    return Err("目标不是文件".into());
  }
  let meta = fs::metadata(&file).map_err(|e| e.to_string())?;
  if meta.len() > 1_000_000 {
    return Err("文件超过 1MB，暂不支持在编辑器中打开".into());
  }
  fs::read_to_string(&file).map_err(|e| format!("读取失败：{e}"))
}

#[tauri::command]
fn local_write_file(
  app: tauri::AppHandle,
  path: String,
  content: String,
) -> Result<(), String> {
  if content.len() > 2_000_000 {
    return Err("内容超过 2MB".into());
  }
  let root = local_root(&app)?;
  let target = normalize_join(&root, &path)?;
  if target == root {
    return Err("不能写入工作区根目录".into());
  }
  let parent = target.parent().ok_or("无效路径")?;
  fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  let canonical_parent = parent.canonicalize().map_err(|e| e.to_string())?;
  if !canonical_parent.starts_with(&root) {
    return Err("路径超出本地工作区".into());
  }
  fs::write(&target, content).map_err(|e| format!("写入失败：{e}"))
}

#[tauri::command]
fn local_run_command(
  app: tauri::AppHandle,
  program: String,
  args: Vec<String>,
  cwd: String,
) -> Result<CommandResult, String> {
  let root = local_root(&app)?;
  let name = program.trim();
  if name.is_empty() {
    return Err("命令不能为空".into());
  }
  if name.contains('/') || name.contains('\\') || name.contains(':') {
    return Err("只允许执行 PATH 中的命令名".into());
  }
  if args.len() > 64 || args.iter().any(|arg| arg.len() > 4096) {
    return Err("参数过多或过长".into());
  }
  let workdir = if cwd.trim().is_empty() {
    root.clone()
  } else {
    resolve_existing(&root, &cwd)?
  };
  if !workdir.is_dir() {
    return Err("工作目录无效".into());
  }
  let output = std::process::Command::new(name)
    .args(&args)
    .current_dir(&workdir)
    .output()
    .map_err(|e| format!("启动命令失败：{e}"))?;
  Ok(CommandResult {
    code: output.status.code().unwrap_or(-1),
    stdout: truncate(output.stdout),
    stderr: truncate(output.stderr),
  })
}

fn sanitize_name(name: &str) -> Result<String, String> {
  let cleaned: String = name
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
    .collect();
  if cleaned.is_empty() {
    return Err("名称只能包含字母、数字、- 和 _".into());
  }
  Ok(cleaned.chars().take(48).collect())
}

#[tauri::command]
fn local_run_shell(
  app: tauri::AppHandle,
  command: String,
  cwd: String,
) -> Result<CommandResult, String> {
  if command.trim().is_empty() {
    return Err("命令不能为空".into());
  }
  if command.len() > 8192 {
    return Err("命令过长".into());
  }
  let root = local_root(&app)?;
  let workdir = if cwd.trim().is_empty() {
    root
  } else {
    resolve_existing(&root, &cwd)?
  };
  if !workdir.is_dir() {
    return Err("工作目录无效".into());
  }
  #[cfg(windows)]
  let output = std::process::Command::new("cmd")
    .args(["/C", &command])
    .current_dir(&workdir)
    .output();
  #[cfg(not(windows))]
  let output = std::process::Command::new("sh")
    .args(["-lc", &command])
    .current_dir(&workdir)
    .output();
  let output = output.map_err(|e| format!("执行失败：{e}"))?;
  Ok(CommandResult {
    code: output.status.code().unwrap_or(-1),
    stdout: truncate(output.stdout),
    stderr: truncate(output.stderr),
  })
}

/// 为一次任务创建隔离的 git worktree（根目录需先 git init）
#[tauri::command]
fn local_git_worktree(app: tauri::AppHandle, name: String) -> Result<String, String> {
  let root = local_root(&app)?;
  let safe = sanitize_name(&name)?;
  let worktrees = root.join(".worktrees");
  fs::create_dir_all(&worktrees).map_err(|e| e.to_string())?;
  let target = worktrees.join(&safe);
  if target.exists() {
    return Err("同名 worktree 已存在".into());
  }
  let branch = format!("sahayi/{safe}");
  let output = std::process::Command::new("git")
    .arg("-C")
    .arg(&root)
    .args([
      "worktree",
      "add",
      "-b",
      &branch,
      target.to_string_lossy().as_ref(),
    ])
    .output()
    .map_err(|e| format!("执行 git 失败：{e}"))?;
  if !output.status.success() {
    let err = String::from_utf8_lossy(&output.stderr).to_string();
    return Err(format!(
      "创建 worktree 失败（根目录需为 git 仓库，可先执行 git init）：{err}"
    ));
  }
  Ok(format!(".worktrees/{safe}"))
}

fn validate_external_url(url: &str) -> Result<&str, String> {
  let target = url.trim();
  if target.len() > 2048 {
    return Err("链接过长".into());
  }
  if !(target.starts_with("https://") || target.starts_with("http://")) {
    return Err("只允许打开 http/https 链接".into());
  }
  Ok(target)
}

/// 用系统默认浏览器打开链接（扫码登录的授权页）
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
  let target = validate_external_url(&url)?;
  #[cfg(any(target_os = "android", target_os = "ios"))]
  {
    let _ = target;
    return Err("移动端请直接在浏览器中打开".into());
  }
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  {
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("cmd")
      .args(["/C", "start", "", target])
      .status();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(target).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(target).status();
    let status = status.map_err(|e| format!("无法打开浏览器：{e}"))?;
    if !status.success() {
      return Err("浏览器返回非零状态".into());
    }
    Ok(())
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      local_workspace_root,
      local_list_dir,
      local_read_file,
      local_write_file,
      local_run_command,
      local_run_shell,
      local_git_worktree,
      open_external
    ])
    .setup(|app| {
      #[cfg(mobile)]
      app.handle().plugin(tauri_plugin_barcode_scanner::init())?;
      app.handle().plugin(tauri_plugin_os::init())?;
      app.handle().plugin(tauri_plugin_http::init())?;
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
  use super::normalize_join;

  #[test]
  fn joins_relative_paths() {
    let root = std::env::temp_dir();
    let joined = normalize_join(&root, "notes/todo.md").expect("join");
    assert!(joined.ends_with("notes/todo.md"));
  }

  #[test]
  fn rejects_parent_traversal() {
    let root = std::env::temp_dir();
    assert!(normalize_join(&root, "../escape.txt").is_err());
    assert!(normalize_join(&root, "notes/../../escape.txt").is_err());
  }

  #[test]
  fn sanitizes_worktree_names() {
    assert_eq!(super::sanitize_name("agent-1_task").unwrap(), "agent-1_task");
    assert_eq!(super::sanitize_name("../../etc").unwrap(), "etc");
    assert!(super::sanitize_name("..").is_err());
  }

  #[test]
  fn rejects_absolute_paths() {
    let root = std::env::temp_dir();
    assert!(normalize_join(&root, "C:/Windows/win.ini").is_err());
  }

  #[test]
  fn validates_external_urls() {
    assert_eq!(
      super::validate_external_url("https://example.com/qr?c=abc").unwrap(),
      "https://example.com/qr?c=abc"
    );
    assert!(super::validate_external_url("http://localhost:5173/qr").is_ok());
    assert!(super::validate_external_url("javascript:alert(1)").is_err());
    assert!(super::validate_external_url("file:///C:/Windows/win.ini").is_err());
    assert!(super::validate_external_url("   ").is_err());
  }
}
