#[path = "../helper/src/rdp/relay_tcp.rs"]
mod relay_tcp;
#[path = "../helper/src/rdp/relay_wire.rs"]
mod relay_wire;
mod session;

#[cfg(target_os = "windows")]
mod wts;

#[cfg(target_os = "windows")]
fn main() -> std::process::ExitCode {
    match wts::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Remote Hub relay ended: {error}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(any(test, target_os = "windows")))]
compile_error!("Remote Hub Relay is a Windows companion.");

#[cfg(test)]
#[path = "end-to-end.test.rs"]
mod end_to_end;
#[cfg(test)]
#[path = "../helper/src/rdp/relay_host.rs"]
mod relay_host;
