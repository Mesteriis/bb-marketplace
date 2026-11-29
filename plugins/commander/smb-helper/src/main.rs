use std::io::Write;

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("commander-smb-helper {}", smb_helper::HELPER_VERSION);
        return;
    }
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
    let code = runtime.block_on(smb_helper::server::run());
    let _ = std::io::stdout().flush();
    std::process::exit(code);
}
