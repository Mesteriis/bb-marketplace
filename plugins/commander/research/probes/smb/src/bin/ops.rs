// arg: <port>; env SMB_PASS. rename without/with replace, set mtime (100 ns), server-side copy (srv_copy) on share "data".
use smb::{Client, ClientConfig, ConnectionConfig, FileCreateArgs, ReadAt, UncPath, WriteAt};
use smb_fscc::{FileAccessMask, FileAttributes, FileBasicInformation, FileRenameInformation};
use smb_msg::CreateOptions;
use std::time::Duration;

#[tokio::main]
async fn main() {
    let port: u16 = std::env::args().nth(1).unwrap().parse().unwrap();
    let pass = std::env::var("SMB_PASS").unwrap();
    let mut conn = ConnectionConfig::default();
    conn.port = Some(port); conn.timeout = Some(Duration::from_secs(8));
    conn.auth_methods.kerberos = false; conn.auth_methods.ntlm = true;
    let client = std::sync::Arc::new(Client::new(ClientConfig { dfs: false, connection: conn, ..Default::default() }));
    let unc = UncPath::new("127.0.0.1").unwrap().with_share("data").unwrap();
    client.share_connect(&unc, "s23", pass).await.unwrap();
    let mk = |n: &str, body: &'static [u8]| { let client = client.clone(); let p = unc.clone().with_path(n); async move {
        let f = client.create_file(&p, &FileCreateArgs::make_overwrite(FileAttributes::new().with_archive(true), CreateOptions::new())).await.unwrap().unwrap_file();
        f.write_at(body, 0).await.unwrap(); f.close().await.unwrap(); } };
    mk("a.txt", b"AAAA").await; mk("b.txt", b"BB").await;
    let open_rw = |n: &str| { let client = client.clone(); let p = unc.clone().with_path(n); async move {
        client.create_file(&p, &FileCreateArgs::make_open_existing(FileAccessMask::new().with_file_read_data(true).with_file_write_data(true).with_delete(true).with_file_read_attributes(true).with_file_write_attributes(true))).await.unwrap().unwrap_file() } };
    let a = open_rw("a.txt").await;
    let r1 = a.set_info(FileRenameInformation { replace_if_exists: false.into(), root_directory: 0, file_name: "b.txt".to_string().into() }).await;
    println!("rename a->b replace=false: {:?}", r1.as_ref().map(|_| "ok").map_err(|e| format!("{e:?}")));
    let r2 = a.set_info(FileRenameInformation { replace_if_exists: true.into(), root_directory: 0, file_name: "b.txt".to_string().into() }).await;
    println!("rename a->b replace=true: {:?}", r2.as_ref().map(|_| "ok").map_err(|e| format!("{e:?}")));
    a.close().await.unwrap();
    let ft: u64 = (1_700_000_000u64 + 11_644_473_600) * 10_000_000 + 1_234_567;
    let b = open_rw("b.txt").await;
    let r3 = b.set_info(FileBasicInformation { creation_time: 0u64.into(), last_access_time: 0u64.into(), last_write_time: ft.into(), change_time: 0u64.into(), file_attributes: FileAttributes::new() }).await;
    println!("set mtime: {:?}", r3.as_ref().map(|_| "ok").map_err(|e| format!("{e:?}")));
    let info: FileBasicInformation = b.query_info().await.unwrap();
    println!("mtime readback ticks equal: {} ({:?})", u64::from(*info.last_write_time) == ft, info.last_write_time);
    mk("c.txt", b"").await; let c = open_rw("c.txt").await;
    let r4 = c.srv_copy(&b).await; println!("srv_copy: {:?}", r4.as_ref().map(|_| "ok").map_err(|e| format!("{e:?}")));
    let mut buf = [0u8; 8]; let n = c.read_at(&mut buf, 0).await.unwrap(); println!("copy content: {:?}", String::from_utf8_lossy(&buf[..n]));
    for f in [&b, &c] { f.set_info(smb_fscc::FileDispositionInformation::default()).await.unwrap(); }
    b.close().await.unwrap(); c.close().await.unwrap();
    let _ = client.close().await;
}
