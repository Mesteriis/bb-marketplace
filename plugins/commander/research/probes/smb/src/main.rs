// args: <port> <allowed|required|disabled> [dfs|nodfs] [min30]; env SMB_PASS. Creates, lists, reads and deletes probe.txt on share "data".
use futures_util::StreamExt;
use smb::connection::EncryptionMode;
use smb::{Client, ClientConfig, ConnectionConfig, Directory, FileCreateArgs, ReadAt, UncPath, WriteAt};
use smb_fscc::{DirAccessMask, FileAccessMask, FileAttributes, FileDirectoryInformation};
use smb_msg::{CreateOptions, Dialect};
use std::sync::Arc;
use std::time::Duration;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let port: u16 = args[1].parse().unwrap();
    let enc = match args[2].as_str() { "required" => EncryptionMode::Required, "disabled" => EncryptionMode::Disabled, _ => EncryptionMode::Allowed };
    let dfs = args.get(3).map(|s| s == "dfs").unwrap_or(false);
    let pass = std::env::var("SMB_PASS").unwrap();
    let mut conn = ConnectionConfig::default();
    conn.port = Some(port);
    conn.timeout = Some(Duration::from_secs(8));
    conn.encryption_mode = enc;
    if args.get(4).map(|s| s == "min30").unwrap_or(false) { conn.min_dialect = Some(Dialect::Smb030); }
    conn.auth_methods.kerberos = false;
    conn.auth_methods.ntlm = true;
    let client = Client::new(ClientConfig { dfs, connection: conn, ..Default::default() });
    let unc = UncPath::new("127.0.0.1").unwrap().with_share("data").unwrap();
    match client.share_connect(&unc, "s23", pass).await { Ok(()) => println!("connect: ok"), Err(e) => { println!("connect: ERR {e:?}"); return; } }
    let path = unc.clone().with_path("probe.txt");
    let file = client.create_file(&path, &FileCreateArgs::make_create_new(FileAttributes::new().with_archive(true), CreateOptions::new())).await.unwrap().unwrap_file();
    file.write_at(b"hello smb rust", 0).await.unwrap();
    file.close().await.unwrap();
    let dir = client.create_file(&unc, &FileCreateArgs::make_open_existing(DirAccessMask::new().with_list_directory(true).into())).await.unwrap().unwrap_dir();
    let dir = Arc::new(dir);
    let mut names = vec![];
    let mut s = Directory::query::<FileDirectoryInformation>(&dir, "*").await.unwrap();
    while let Some(e) = s.next().await { let e = e.unwrap(); names.push(format!("{}:{}:{:?}", e.file_name, e.end_of_file, e.last_write_time)); }
    println!("list: {names:?}");
    let f = client.create_file(&path, &FileCreateArgs::make_open_existing(FileAccessMask::new().with_file_read_data(true).with_delete(true).with_file_read_attributes(true))).await.unwrap().unwrap_file();
    let mut buf = [0u8; 64];
    let n = f.read_at(&mut buf, 0).await.unwrap();
    println!("read: {:?}", String::from_utf8_lossy(&buf[..n]));
    f.set_info(smb_fscc::FileDispositionInformation::default()).await.unwrap();
    f.close().await.unwrap();
    println!("removed ok");
    let _ = client.close().await;
}
