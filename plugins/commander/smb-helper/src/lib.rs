//! commander-smb-helper: an SMB 3 client behind the Commander frame protocol (ADR 0003 §2).
pub mod config;
pub mod errors;
pub mod frame;
pub mod names;
pub mod server;
pub mod time;

pub const PROTOCOL_VERSION: u32 = 1;
pub const HELPER_VERSION: &str = env!("CARGO_PKG_VERSION");
