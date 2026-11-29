//! The request loop. One request at a time (like the archive helper); a `cancel` frame is the only thing read while a
//! request runs. Frames: see frame.rs. Requests (control JSON, every one carries `req`):
//!   connect{host,port,share,username,domain,encryption,timeoutMs} -> need_secret, then a 0x03 frame, then ok
//!   list{path,cursor,limit}, stat{path}, read{path,offset,length} (data frames, then ok), mkdir{path},
//!   open_write{path} -> ok{wid}, write{wid,offset} + one data frame, commit{wid,to,replace,mtimeNs}, abort_write{wid},
//!   rename{from,to,replace}, remove{path,kind}, close{}
//! The secret is read once, moved into the client and wiped; it is never logged or echoed.
use crate::config::{client_config, Encryption};
use crate::errors::{from_smb, HelperError};
use crate::frame::{read_frame, write_control, write_data, Frame, FrameError, DATA_MAX};
use crate::names::{path_from_json, rel_path, Segment};
use crate::time::{ticks_to_unix_ns, unix_ns_to_ticks};
use crate::{HELPER_VERSION, PROTOCOL_VERSION};
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use smb::{
    Client, CreateOptions, DirAccessMask, Directory, File, FileAccessMask, FileAttributes, FileBasicInformation,
    FileCreateArgs, FileDirectoryInformation, FileDispositionInformation, FileRenameInformation,
    FileStandardInformation, ReadAt, Resource, UncPath, WriteAt,
};
use smb::binrw_util::prelude::{FileTime, SizedWideString};
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use zeroize::Zeroizing;

const LIST_LIMIT_MAX: usize = 1000;
const SECRET_WAIT: Duration = Duration::from_secs(120);
const WRITE_HANDLES_MAX: usize = 8;

struct Reply {
    fields: Map<String, Value>,
    data: Vec<Vec<u8>>,
}

impl Reply {
    fn new() -> Reply {
        Reply { fields: Map::new(), data: Vec::new() }
    }
    fn with(mut self, key: &str, value: Value) -> Reply {
        self.fields.insert(key.to_string(), value);
        self
    }
}

struct Connected {
    client: Client,
    root: UncPath,
}

struct WriteHandle {
    file: File,
    mtime_ticks: Option<u64>,
}

#[derive(Default)]
struct State {
    conn: Option<Connected>,
    writes: HashMap<u64, WriteHandle>,
    next_wid: u64,
    /// Files opened by `claim` (read + delete on one handle): the owner's probe reads what it wrote and deletes it through the same handle.
    claims: HashMap<u64, File>,
}

fn stdout_control(value: &Value) -> bool {
    write_control(&mut std::io::stdout().lock(), value).is_ok()
}

fn send_reply(req: u64, result: Result<Reply, HelperError>) -> bool {
    match result {
        Ok(reply) => {
            for chunk in &reply.data {
                for piece in chunk.chunks(DATA_MAX) {
                    if write_data(&mut std::io::stdout().lock(), req as u32, piece).is_err() {
                        return false;
                    }
                }
            }
            let mut object = reply.fields;
            object.insert("t".into(), json!("ok"));
            object.insert("req".into(), json!(req));
            stdout_control(&Value::Object(object))
        }
        Err(error) => {
            let mut object = json!({ "t": "err", "req": req, "code": error.code, "message": error.message });
            if let Some(reason) = error.reason {
                object["reason"] = json!(reason);
            }
            stdout_control(&object)
        }
    }
}

fn reader(tx: mpsc::Sender<Result<Frame, FrameError>>) {
    let mut stdin = std::io::stdin().lock();
    loop {
        let frame = read_frame(&mut stdin);
        let stop = frame.is_err();
        if tx.blocking_send(frame).is_err() || stop {
            return;
        }
    }
}

fn protocol_exit(message: &str) -> i32 {
    let _ = writeln!(std::io::stderr(), "protocol error: {message}");
    stdout_control(&json!({ "t": "err", "req": 0, "code": "internal", "reason": "protocol_error", "message": "Protocol error" }));
    2
}

pub async fn run() -> i32 {
    let (tx, mut rx) = mpsc::channel(16);
    std::thread::spawn(move || reader(tx));
    if !stdout_control(&json!({ "t": "hello", "protocol": PROTOCOL_VERSION, "helper": HELPER_VERSION })) {
        return 1;
    }
    let mut state = State::default();
    loop {
        let frame = match rx.recv().await {
            Some(Ok(frame)) => frame,
            Some(Err(FrameError::Eof)) | None => return 0,
            Some(Err(_)) => return protocol_exit("bad frame"),
        };
        let Frame::Control(request) = frame else { return protocol_exit("a request must be a control frame") };
        let Some(req) = request.get("req").and_then(Value::as_u64).filter(|r| *r >= 1 && *r <= u32::MAX as u64) else {
            return protocol_exit("no req");
        };
        let Some(kind) = request.get("t").and_then(Value::as_str).map(str::to_string) else { return protocol_exit("no t") };
        if kind == "cancel" {
            // Nothing runs: the cancel is answered, as the adapter expects.
            if !send_reply(req, Ok(Reply::new())) {
                return 1;
            }
            continue;
        }
        // Frames that belong to this request and arrive right behind it.
        let mut secret: Option<Zeroizing<Vec<u8>>> = None;
        let mut payload: Option<Vec<u8>> = None;
        if kind == "connect" {
            if !stdout_control(&json!({ "t": "need_secret", "req": req })) {
                return 1;
            }
            match tokio::time::timeout(SECRET_WAIT, rx.recv()).await {
                Ok(Some(Ok(Frame::Secret { req: r, bytes }))) if r as u64 == req => secret = Some(bytes),
                _ => return protocol_exit("the secret frame did not arrive"),
            }
        } else if kind == "write" {
            match rx.recv().await {
                Some(Ok(Frame::Data { req: r, bytes })) if r as u64 == req => payload = Some(bytes),
                _ => return protocol_exit("the data frame did not arrive"),
            }
        }
        let work = handle(&mut state, &kind, &request, secret, payload);
        tokio::pin!(work);
        let result = loop {
            tokio::select! {
                result = &mut work => break Some(result),
                frame = rx.recv() => match frame {
                    Some(Ok(Frame::Control(cancel))) if cancel.get("t").and_then(Value::as_str) == Some("cancel") => {
                        let id = cancel.get("req").and_then(Value::as_u64).unwrap_or(0);
                        let hit = cancel.get("target").and_then(Value::as_u64) == Some(req);
                        if id >= 1 && !send_reply(id, Ok(Reply::new())) {
                            return 1;
                        }
                        if hit {
                            break None;
                        }
                    }
                    Some(Err(FrameError::Eof)) | None => return 0,
                    _ => return protocol_exit("unexpected frame during a request"),
                },
            }
        };
        let result = result.unwrap_or_else(|| Err(HelperError::new("cancelled", None, "Cancelled")));
        if !send_reply(req, result) {
            return 1;
        }
    }
}

fn str_field<'a>(request: &'a Value, key: &str) -> Result<&'a str, HelperError> {
    request.get(key).and_then(Value::as_str).ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad request"))
}

fn u64_field(request: &Value, key: &str) -> Result<u64, HelperError> {
    let value = request.get(key).ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad request"))?;
    value.as_u64().or_else(|| value.as_str().and_then(|s| s.parse().ok()))
        .ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad request"))
}

fn path_field(request: &Value, key: &str) -> Result<Vec<Segment>, HelperError> {
    path_from_json(request.get(key).ok_or_else(|| HelperError::new("invalid_path", None, "Invalid path"))?)
}

async fn handle(
    state: &mut State, kind: &str, request: &Value, secret: Option<Zeroizing<Vec<u8>>>, payload: Option<Vec<u8>>,
) -> Result<Reply, HelperError> {
    if kind == "connect" {
        return connect(state, request, secret).await;
    }
    if kind == "close" {
        for (_, handle) in state.writes.drain() {
            let _ = handle.file.close().await;
        }
        if let Some(conn) = state.conn.take() {
            let _ = conn.client.close().await;
        }
        return Ok(Reply::new());
    }
    let conn = state.conn.as_ref().ok_or_else(|| HelperError::new("connection_failed", None, "Not connected"))?;
    match kind {
        "list" => list(conn, request).await,
        "stat" => stat(conn, request).await,
        "read" => read(conn, request).await,
        "mkdir" => mkdir(conn, request).await,
        "rename" => rename(conn, request).await,
        "remove" => remove(conn, request).await,
        "open_write" => open_write(state, request).await,
        "write" => write(state, request, payload.unwrap_or_default()).await,
        "commit" => commit(state, request).await,
        "abort_write" => abort_write(state, request).await,
        "claim" => claim(state, request).await,
        "release" => release(state, request).await,
        _ => Err(HelperError::new("internal", Some("protocol_error"), "Unknown request")),
    }
}

async fn connect(state: &mut State, request: &Value, secret: Option<Zeroizing<Vec<u8>>>) -> Result<Reply, HelperError> {
    let host = str_field(request, "host")?;
    let share = str_field(request, "share")?;
    let username = str_field(request, "username")?;
    let port = u64_field(request, "port")?;
    let port = u16::try_from(port).map_err(|_| HelperError::new("invalid_path", None, "Invalid port"))?;
    let encryption = Encryption::parse(str_field(request, "encryption")?)
        .ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad request"))?;
    let timeout = Duration::from_millis(u64_field(request, "timeoutMs").unwrap_or(10_000).clamp(1_000, 120_000));
    let user = match request.get("domain").and_then(Value::as_str).filter(|d| !d.is_empty()) {
        Some(domain) => format!("{domain}\\{username}"),
        None => username.to_string(),
    };
    let secret = secret.ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "No secret"))?;
    let password = String::from_utf8(secret.to_vec()).map_err(|_| HelperError::new("auth_failed", None, "Sign-in failed"))?;
    drop(secret);
    let root = UncPath::new(host).and_then(|p| p.with_share(share)).map_err(|e| from_smb(&e))?;
    let client = Client::new(client_config(port, encryption, timeout));
    client.share_connect(&root, &user, password).await.map_err(|e| from_smb(&e))?;
    state.conn = Some(Connected { client, root });
    Ok(Reply::new())
}

impl Connected {
    fn unc(&self, segments: &[Segment]) -> Result<UncPath, HelperError> {
        let rel = rel_path(segments)?;
        Ok(if rel.is_empty() { self.root.clone() } else { self.root.clone().with_path(&rel) })
    }

    async fn open(&self, segments: &[Segment], args: &FileCreateArgs) -> Result<Resource, HelperError> {
        let unc = self.unc(segments)?;
        self.client.create_file(&unc, args).await.map_err(|e| from_smb(&e))
    }
}

fn attrs_args(access: FileAccessMask) -> FileCreateArgs {
    FileCreateArgs::make_open_existing(access)
}

async fn close_resource(resource: &Resource) {
    match resource {
        Resource::File(f) => { let _ = f.close().await; }
        Resource::Directory(d) => { let _ = d.close().await; }
        Resource::Pipe(p) => { let _ = p.close().await; }
    }
}

fn entry_json(info: &FileDirectoryInformation) -> (Vec<u16>, Value) {
    let units: Vec<u16> = (*info.file_name).clone();
    let attributes = info.file_attributes;
    let kind = if attributes.reparse_point() { "other" } else if attributes.directory() { "dir" } else { "file" };
    let value = json!({
        "name": Segment::from_units(&units).to_json(),
        "kind": kind,
        "size": info.end_of_file.to_string(),
        "mtimeNs": ticks_to_unix_ns(*info.last_write_time),
        "hidden": attributes.hidden(),
    });
    (units, value)
}

fn cursor_units(cursor: &str) -> Option<Vec<u16>> {
    if cursor.is_empty() { return Some(Vec::new()); }
    cursor.split(',').map(|n| n.parse::<u16>().ok()).collect()
}

fn units_cursor(units: &[u16]) -> String {
    units.iter().map(u16::to_string).collect::<Vec<_>>().join(",")
}

async fn list(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let path = path_field(request, "path")?;
    let limit = u64_field(request, "limit")?.clamp(1, LIST_LIMIT_MAX as u64) as usize;
    let after = match request.get("cursor").and_then(Value::as_str) {
        Some(text) => Some(cursor_units(text).ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad cursor"))?),
        None => None,
    };
    let resource = conn.open(&path, &attrs_args(DirAccessMask::new().with_list_directory(true).with_synchronize(true).into())).await?;
    let Resource::Directory(directory) = resource else {
        close_resource(&resource).await;
        return Err(HelperError::new("not_a_directory", None, "Not a directory"));
    };
    let directory = Arc::new(directory);
    let mut entries: Vec<(Vec<u16>, Value)> = Vec::new();
    {
        let mut stream = Directory::query::<FileDirectoryInformation>(&directory, "*").await.map_err(|e| from_smb(&e))?;
        while let Some(item) = stream.next().await {
            let info = item.map_err(|e| from_smb(&e))?;
            let units: &[u16] = &info.file_name;
            if units == [0x2E] || units == [0x2E, 0x2E] {
                continue;
            }
            entries.push(entry_json(&info));
        }
    }
    let _ = directory.close().await;
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let rest: Vec<&(Vec<u16>, Value)> = entries.iter().filter(|(name, _)| after.as_ref().map_or(true, |a| name > a)).collect();
    let page: Vec<&(Vec<u16>, Value)> = rest.iter().take(limit).copied().collect();
    let cursor = if rest.len() > limit { page.last().map(|(name, _)| units_cursor(name)) } else { None };
    Ok(Reply::new()
        .with("entries", Value::Array(page.iter().map(|(_, value)| value.clone()).collect()))
        .with("cursor", cursor.map_or(Value::Null, Value::String)))
}

fn handle_of(resource: &Resource) -> Option<&smb::resource::ResourceHandle> {
    match resource {
        Resource::File(f) => Some(f.handle()),
        Resource::Directory(d) => Some(d.handle()),
        Resource::Pipe(_) => None,
    }
}

async fn describe(resource: &Resource) -> Result<Value, HelperError> {
    let handle = handle_of(resource).ok_or_else(|| HelperError::new("internal", None, "Not a file"))?;
    let basic: FileBasicInformation = handle.query_info().await.map_err(|e| from_smb(&e))?;
    let standard: FileStandardInformation = handle.query_info().await.map_err(|e| from_smb(&e))?;
    let attributes = basic.file_attributes;
    let kind = if attributes.reparse_point() { "other" } else if standard.directory.into() { "dir" } else { "file" };
    Ok(json!({
        "kind": kind,
        "size": standard.end_of_file.to_string(),
        "mtimeNs": ticks_to_unix_ns(*basic.last_write_time),
        "hidden": attributes.hidden(),
    }))
}

async fn stat(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let path = path_field(request, "path")?;
    let opened = conn.open(&path, &attrs_args(FileAccessMask::new().with_file_read_attributes(true))).await;
    let resource = match opened {
        Ok(resource) => resource,
        Err(error) if error.code == "not_found" || error.code == "not_a_directory" => {
            return Ok(Reply::new().with("found", json!(false)));
        }
        Err(error) => return Err(error),
    };
    let info = describe(&resource).await;
    close_resource(&resource).await;
    Ok(Reply::new().with("found", json!(true)).with("entry", info?))
}

async fn read(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let path = path_field(request, "path")?;
    let offset = u64_field(request, "offset")?;
    let length = u64_field(request, "length")?.min(4 * 1024 * 1024) as usize;
    let resource = conn.open(&path, &attrs_args(FileAccessMask::new().with_file_read_data(true).with_file_read_attributes(true))).await?;
    let Resource::File(file) = &resource else {
        close_resource(&resource).await;
        return Err(HelperError::new("is_a_directory", None, "Is a directory"));
    };
    let outcome = async {
        let before = describe(&resource).await?;
        let mut buffer = vec![0u8; length];
        let mut filled = 0;
        while filled < length {
            let n = file.read_at(&mut buffer[filled..], offset + filled as u64).await.map_err(|e| from_smb(&e))?;
            if n == 0 { break; }
            filled += n;
        }
        buffer.truncate(filled);
        let after = describe(&resource).await?;
        Ok::<_, HelperError>((before, after, buffer))
    }.await;
    close_resource(&resource).await;
    let (before, after, buffer) = outcome?;
    let mut reply = Reply::new().with("before", before).with("after", after);
    reply.data.push(buffer);
    Ok(reply)
}

async fn mkdir(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let path = path_field(request, "path")?;
    let args = FileCreateArgs::make_create_new(FileAttributes::new().with_directory(true), CreateOptions::new().with_directory_file(true));
    let resource = conn.open(&path, &args).await?;
    close_resource(&resource).await;
    Ok(Reply::new())
}

fn rename_info(to: &[Segment], replace: bool) -> Result<FileRenameInformation, HelperError> {
    let name = rel_path(to)?;
    if name.is_empty() {
        return Err(HelperError::new("invalid_path", None, "Invalid path"));
    }
    Ok(FileRenameInformation { replace_if_exists: replace.into(), root_directory: 0, file_name: SizedWideString::from(name) })
}

async fn rename(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let from = path_field(request, "from")?;
    let to = path_field(request, "to")?;
    let replace = request.get("replace").and_then(Value::as_bool).unwrap_or(false);
    // Both names are checked before the first request: a name that cannot be sent never reaches the server.
    let info = rename_info(&to, replace)?;
    rel_path(&from)?;
    let resource = conn.open(&from, &attrs_args(FileAccessMask::new().with_delete(true).with_file_read_attributes(true))).await?;
    let result = match handle_of(&resource) {
        Some(handle) => handle.set_info(info).await.map_err(|e| from_smb(&e)),
        None => Err(HelperError::new("internal", None, "Not a file")),
    };
    close_resource(&resource).await;
    result.map(|_| Reply::new())
}

async fn remove(conn: &Connected, request: &Value) -> Result<Reply, HelperError> {
    let path = path_field(request, "path")?;
    let directory = str_field(request, "kind")? == "dir";
    let options = if directory { CreateOptions::new().with_directory_file(true) } else { CreateOptions::new().with_non_directory_file(true) };
    let args = FileCreateArgs {
        options,
        ..FileCreateArgs::make_open_existing(FileAccessMask::new().with_delete(true).with_file_read_attributes(true))
    };
    let resource = conn.open(&path, &args).await?;
    let marked = match handle_of(&resource) {
        Some(handle) => handle.set_info(FileDispositionInformation::default()).await.map_err(|e| from_smb(&e)),
        None => Err(HelperError::new("internal", None, "Not a file")),
    };
    let closed = close_checked(&resource).await.map_err(|e| from_smb(&e));
    remove_outcome(marked, closed)?;
    Ok(Reply::new())
}

/// The delete happens at CLOSE of the handle marked for deletion. A refused mark removed nothing, whatever the close said; a
/// mark whose close failed or got no answer is not confirmed removed (task 3c, as abort_write).
pub fn remove_outcome(marked: Result<(), HelperError>, closed: Result<(), HelperError>) -> Result<(), HelperError> {
    marked?;
    closed.map_err(|_| HelperError::new("outcome_unknown", None, "The removal was not confirmed"))
}

async fn close_checked(resource: &Resource) -> Result<(), smb::Error> {
    match resource {
        Resource::File(f) => f.close().await,
        Resource::Directory(d) => d.close().await,
        Resource::Pipe(p) => p.close().await,
    }
}

async fn open_write(state: &mut State, request: &Value) -> Result<Reply, HelperError> {
    if state.writes.len() >= WRITE_HANDLES_MAX {
        return Err(HelperError::new("limit_exceeded", None, "Too many open writes"));
    }
    let path = path_field(request, "path")?;
    let mtime_ticks = match request.get("mtimeNs") {
        Some(Value::String(text)) => Some(text.parse::<i128>().ok().and_then(unix_ns_to_ticks)
            .ok_or_else(|| HelperError::new("internal", Some("protocol_error"), "Bad time"))?),
        _ => None,
    };
    let conn = state.conn.as_ref().ok_or_else(|| HelperError::new("connection_failed", None, "Not connected"))?;
    let args = FileCreateArgs::make_create_new(FileAttributes::new().with_archive(true), CreateOptions::new().with_non_directory_file(true));
    let Resource::File(file) = conn.open(&path, &args).await? else {
        return Err(HelperError::new("internal", None, "Not a file"));
    };
    state.next_wid += 1;
    let wid = fresh_wid(state.next_wid);
    state.writes.insert(wid, WriteHandle { file, mtime_ticks });
    Ok(Reply::new().with("wid", json!(wid)))
}

async fn write(state: &mut State, request: &Value, bytes: Vec<u8>) -> Result<Reply, HelperError> {
    let wid = u64_field(request, "wid")?;
    let offset = u64_field(request, "offset")?;
    let handle = state.writes.get(&wid).ok_or_else(|| HelperError::new("not_found", None, "No such write"))?;
    let mut done = 0;
    while done < bytes.len() {
        let n = handle.file.write_at(&bytes[done..], offset + done as u64).await.map_err(|e| from_smb(&e))?;
        if n == 0 {
            return Err(HelperError::new("connection_failed", None, "The server accepted no data"));
        }
        done += n;
    }
    Ok(Reply::new())
}

async fn commit(state: &mut State, request: &Value) -> Result<Reply, HelperError> {
    let wid = u64_field(request, "wid")?;
    let to = path_field(request, "to")?;
    let replace = request.get("replace").and_then(Value::as_bool).unwrap_or(false);
    let info = rename_info(&to, replace)?;
    let handle = state.writes.get(&wid).ok_or_else(|| HelperError::new("not_found", None, "No such write"))?;
    // A flush that fails means the data may not be on the server: nothing is published (no rename), the temp stays.
    flush_gate(handle.file.flush().await)?;
    if let Some(ticks) = handle.mtime_ticks {
        // The source time goes on before the rename, so the published entry has it at once.
        let basic = FileBasicInformation {
            creation_time: FileTime::ZERO, last_access_time: FileTime::ZERO, last_write_time: FileTime::from(ticks),
            change_time: FileTime::ZERO, file_attributes: FileAttributes::new(),
        };
        handle.file.set_info(basic).await.map_err(|e| from_smb(&e))?;
    }
    handle.file.set_info(info).await.map_err(|e| from_smb(&e))?;
    let handle = state.writes.remove(&wid).expect("checked above");
    let resource = Resource::File(handle.file);
    let described = describe(&resource).await;
    close_resource(&resource).await;
    Ok(Reply::new().with("entry", described?))
}

/// The decision after a flush: any error stops the publication and leaves the outcome to be reconciled.
pub fn flush_gate(result: std::io::Result<()>) -> Result<(), HelperError> {
    result.map_err(|_| HelperError::new("outcome_unknown", None, "The data could not be flushed; nothing was published"))
}

/// A handle id that differs between helper processes (a stale id from an earlier process must not name a new session).
fn fresh_wid(counter: u64) -> u64 {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    ((nanos << 8) ^ counter) & ((1u64 << 53) - 1) | 1
}

async fn abort_write(state: &mut State, request: &Value) -> Result<Reply, HelperError> {
    let wid = u64_field(request, "wid")?;
    // An id this process does not know is not a success: nothing was cleaned up by this call.
    let handle = state.writes.remove(&wid).ok_or_else(not_cleaned)?;
    let deleted = handle.file.set_info(FileDispositionInformation::default()).await;
    let closed = handle.file.close().await;
    abort_outcome(deleted.map_err(|e| from_smb(&e)), closed.map_err(|e| from_smb(&e)))?;
    Ok(Reply::new())
}

fn not_cleaned() -> HelperError {
    HelperError::new("outcome_unknown", None, "The temporary file was not confirmed removed")
}

/// Removal is confirmed only when BOTH the delete mark and the close of the handle succeeded (the delete happens at close).
pub fn abort_outcome(deleted: Result<(), HelperError>, closed: Result<(), HelperError>) -> Result<(), HelperError> {
    deleted?;
    closed.map_err(|_| not_cleaned())
}

const CLAIM_MAX: usize = 4096;
const CLAIMS_MAX: usize = 4;

/// Opens a file for reading and deleting on one handle, with sharing that lets others only READ it (nobody can write or delete
/// between the check and the delete), and returns its exact bytes and size when it is small (the probe's own objects are).
async fn claim(state: &mut State, request: &Value) -> Result<Reply, HelperError> {
    if state.claims.len() >= CLAIMS_MAX {
        return Err(HelperError::new("limit_exceeded", None, "Too many open claims"));
    }
    let path = path_field(request, "path")?;
    let conn = state.conn.as_ref().ok_or_else(|| HelperError::new("connection_failed", None, "Not connected"))?;
    let args = FileCreateArgs {
        options: CreateOptions::new().with_non_directory_file(true),
        share_access: Some(smb::ShareAccessFlags::new().with_read(true)),
        ..FileCreateArgs::make_open_existing(FileAccessMask::new().with_file_read_data(true).with_delete(true).with_file_read_attributes(true))
    };
    let Resource::File(file) = conn.open(&path, &args).await? else {
        return Err(HelperError::new("internal", None, "Not a file"));
    };
    let outcome = read_whole(&file).await;
    let (content, size) = match outcome {
        Ok(pair) => pair,
        Err(e) => {
            let _ = file.close().await;
            return Err(e);
        }
    };
    state.next_wid += 1;
    let cid = fresh_wid(state.next_wid);
    state.claims.insert(cid, file);
    Ok(Reply::new().with("cid", json!(cid)).with("size", json!(size.to_string()))
        .with("contentHex", content.map_or(Value::Null, |bytes| Value::String(hex(&bytes)))))
}

/// The bytes of the file when it holds at most CLAIM_MAX, read until end of file is PROVEN (a zero-byte read and the size of the
/// handle agree); None for a larger file. The size comes from the same handle.
async fn read_whole(file: &File) -> Result<(Option<Vec<u8>>, u64), HelperError> {
    let standard: FileStandardInformation = file.handle().query_info().await.map_err(|e| from_smb(&e))?;
    let size = standard.end_of_file;
    if size > CLAIM_MAX as u64 {
        return Ok((None, size));
    }
    let mut bytes = Vec::with_capacity(size as usize);
    let mut buffer = vec![0u8; CLAIM_MAX + 1];
    loop {
        let n = file.read_at(&mut buffer, bytes.len() as u64).await.map_err(|e| from_smb(&e))?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buffer[..n]);
        if bytes.len() > CLAIM_MAX {
            return Ok((None, bytes.len() as u64));
        }
    }
    if bytes.len() as u64 != size {
        return Err(HelperError::new("outcome_unknown", None, "The file changed while it was read"));
    }
    Ok((Some(bytes), size))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Ends a claim: with `delete` the file is marked for deletion first; the close must succeed, or the removal is not confirmed.
async fn release(state: &mut State, request: &Value) -> Result<Reply, HelperError> {
    let cid = u64_field(request, "cid")?;
    let delete = request.get("delete").and_then(Value::as_bool).unwrap_or(false);
    let file = state.claims.remove(&cid).ok_or_else(not_cleaned)?;
    let deleted = if delete { file.set_info(FileDispositionInformation::default()).await.map_err(|e| from_smb(&e)) } else { Ok(()) };
    let closed = file.close().await.map_err(|e| from_smb(&e));
    abort_outcome(deleted, closed)?;
    Ok(Reply::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_removal_is_confirmed_only_when_the_mark_and_the_close_both_succeed() {
        let lost = || Err(HelperError::new("connection_failed", None, "The connection failed"));
        let refused = || Err(HelperError::new("is_a_directory", Some("not_empty"), "The directory is not empty"));
        assert_eq!(remove_outcome(Ok(()), Ok(())), Ok(()));
        let unknown = remove_outcome(Ok(()), lost()).unwrap_err();
        assert_eq!((unknown.code, unknown.reason), ("outcome_unknown", None));
        let kept = remove_outcome(refused(), lost()).unwrap_err();
        assert_eq!((kept.code, kept.reason), ("is_a_directory", Some("not_empty")));
    }

    #[test]
    fn a_failed_flush_publishes_nothing_and_is_outcome_unknown() {
        let refused = flush_gate(Err(std::io::Error::other("x"))).unwrap_err();
        assert_eq!((refused.code, refused.reason), ("outcome_unknown", None));
        assert!(flush_gate(Ok(())).is_ok());
    }

    #[test]
    fn a_removal_is_confirmed_only_when_the_mark_and_the_close_both_succeeded() {
        assert!(abort_outcome(Ok(()), Ok(())).is_ok());
        let close_failed = abort_outcome(Ok(()), Err(HelperError::new("connection_failed", None, "x"))).unwrap_err();
        assert_eq!(close_failed.code, "outcome_unknown");
        let mark_failed = abort_outcome(Err(HelperError::new("permission_denied", None, "x")), Ok(())).unwrap_err();
        assert_eq!(mark_failed.code, "permission_denied");
        assert_eq!(not_cleaned().code, "outcome_unknown");
    }

    #[tokio::test]
    async fn abort_and_release_of_an_unknown_handle_are_not_a_success() {
        let mut state = State::default();
        let abort = abort_write(&mut state, &json!({ "wid": 5 })).await.err().expect("an unknown wid must not succeed");
        assert_eq!(abort.code, "outcome_unknown");
        let release = release(&mut state, &json!({ "cid": 9, "delete": true })).await.err().expect("an unknown cid must not succeed");
        assert_eq!(release.code, "outcome_unknown");
    }

    #[test]
    fn hex_is_lowercase_pairs() {
        assert_eq!(hex(&[0, 15, 255, 65]), "000fff41");
    }

    #[test]
    fn handle_ids_are_nonzero_and_fit_a_json_number() {
        for counter in 1..50 {
            let wid = fresh_wid(counter);
            assert!(wid >= 1 && wid < (1u64 << 53));
        }
        assert_ne!(fresh_wid(1), fresh_wid(2));
    }
}
