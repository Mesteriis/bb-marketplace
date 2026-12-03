#[path = "../helper/src/rdp/relay_stream.rs"]
mod relay_stream;
#[path = "../helper/src/rdp/relay_tcp.rs"]
mod relay_tcp;
#[path = "../helper/src/rdp/relay_wire.rs"]
mod relay_wire;
#[path = "../relay-windows/session.rs"]
mod session;
mod xrdp;

use std::io;
use std::time::{Duration, Instant};

use relay_wire::{decode, encode, Frame};
use session::{Session, SessionEvent};

const HEARTBEAT: Duration = Duration::from_secs(8);
const PING_EVERY: Duration = Duration::from_secs(2);
const WAIT_FOR_ENABLE: Duration = Duration::from_secs(60);

fn main() -> std::process::ExitCode {
    if let Err(error) = run() {
        eprintln!("Remote Hub relay: {error}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

fn run() -> io::Result<()> {
    // The local channel calls can stall if xrdp stops responding. Exit closes
    // all sockets even when the thread driving that channel cannot advance.
    let (alive, watch) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("rdp-channel-deadline".into())
        .spawn(move || loop {
            match watch.recv_timeout(HEARTBEAT) {
                Ok(()) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    eprintln!("Remote Hub relay: RDP channel timed out");
                    std::process::exit(1);
                }
            }
        })?;
    let channel = xrdp::Channel::open()?;
    channel.write(&relay_stream::wrap(
        encode(Frame::Hello).expect("fixed frame"),
    ))?;
    let mut session = Session::default();
    let mut reader = relay_stream::Reader::default();
    let mut input = [0; 8192];
    let mut outgoing = Vec::new();
    let started = Instant::now();
    let mut next_ping = started;
    let mut enabled = false;
    let mut had_outgoing = false;
    loop {
        let count = channel.read(&mut input, if had_outgoing { 0 } else { 10 })?;
        for bytes in reader.push(&input[..count])? {
            let frame = decode(&bytes).map_err(|_| io::ErrorKind::InvalidData)?;
            if frame == Frame::Pong {
                let _ = alive.try_send(());
            }
            if session.on_frame(frame, &mut outgoing)? == SessionEvent::Stop {
                return Ok(());
            }
            enabled |= frame == Frame::Enable;
        }
        let now = Instant::now();
        if !enabled && now.duration_since(started) >= WAIT_FOR_ENABLE {
            return Err(io::ErrorKind::TimedOut.into());
        }
        if now >= next_ping {
            next_ping = now + PING_EVERY;
            outgoing.push(encode(Frame::Ping).expect("fixed frame"));
        }
        session.poll(&mut outgoing)?;
        had_outgoing = !outgoing.is_empty();
        for message in outgoing.drain(..) {
            if let Ok(Frame::Listening(port)) = decode(&message) {
                println!("127.0.0.1:{port}");
            }
            channel.write(&relay_stream::wrap(message))?;
        }
    }
}
