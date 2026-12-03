use std::ffi::{c_void, CString};
use std::io;
use std::time::{Duration, Instant};

use crate::relay_wire::{decode, encode, Frame, CHANNEL_NAME};
use crate::session::{Session, SessionEvent};

const RDP_CHUNK: usize = 1600;
const HEADER: usize = 8;
const FIRST_AND_LAST: u32 = 3;
const CURRENT_SESSION: u32 = u32::MAX;
const DYNAMIC_CHANNEL: u32 = 1;
const WAIT_TIMEOUT: i32 = 258;
const ERROR_TIMEOUT: i32 = 1460;
const PING_EVERY: Duration = Duration::from_secs(2);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(8);
const ENABLE_TIMEOUT: Duration = Duration::from_secs(60);

type Handle = *mut c_void;

#[link(name = "wtsapi32")]
extern "system" {
    fn WTSVirtualChannelOpenEx(session: u32, name: *const u8, flags: u32) -> Handle;
    fn WTSVirtualChannelClose(channel: Handle) -> i32;
    fn WTSVirtualChannelRead(
        channel: Handle,
        timeout: u32,
        buffer: *mut u8,
        capacity: u32,
        read: *mut u32,
    ) -> i32;
    fn WTSVirtualChannelWrite(
        channel: Handle,
        buffer: *const u8,
        length: u32,
        written: *mut u32,
    ) -> i32;
}

struct Channel(Handle);

impl Channel {
    fn open() -> io::Result<Self> {
        let name = CString::new(CHANNEL_NAME).expect("fixed channel name contains no nul");
        let handle = unsafe {
            WTSVirtualChannelOpenEx(CURRENT_SESSION, name.as_ptr().cast(), DYNAMIC_CHANNEL)
        };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    fn read<'a>(
        &self,
        bytes: &'a mut [u8; RDP_CHUNK + HEADER],
        wait_ms: u32,
    ) -> io::Result<Option<&'a [u8]>> {
        let mut read = 0;
        let ok = unsafe {
            WTSVirtualChannelRead(
                self.0,
                wait_ms,
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                &mut read,
            )
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            return match error.raw_os_error() {
                Some(WAIT_TIMEOUT | ERROR_TIMEOUT) => Ok(None),
                _ => Err(error),
            };
        }
        if read == 0 {
            return Ok(None);
        }
        let Some(chunk) = bytes.get(..read as usize) else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        let [a, b, c, d, e, f, g, h, payload @ ..] = chunk else {
            return Err(io::ErrorKind::InvalidData.into());
        };
        let announced = u32::from_le_bytes([*a, *b, *c, *d]) as usize;
        let flags = u32::from_le_bytes([*e, *f, *g, *h]);
        if announced != payload.len() || flags & FIRST_AND_LAST != FIRST_AND_LAST {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Some(payload))
    }

    fn write(&self, bytes: &[u8]) -> io::Result<()> {
        let mut written = 0;
        let ok = unsafe {
            WTSVirtualChannelWrite(self.0, bytes.as_ptr(), bytes.len() as u32, &mut written)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        if written as usize != bytes.len() {
            return Err(io::ErrorKind::WriteZero.into());
        }
        Ok(())
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        unsafe { WTSVirtualChannelClose(self.0) };
    }
}

pub fn run() -> io::Result<()> {
    // WTS calls are synchronous. If a call stalls during a network failure,
    // a separate timer ends this user-started process and closes its sockets.
    let (alive, watch) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("rdp-channel-deadline".to_owned())
        .spawn(move || loop {
            match watch.recv_timeout(HEARTBEAT_TIMEOUT) {
                Ok(()) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    eprintln!("Remote Hub relay ended: RDP channel timed out");
                    std::process::exit(1);
                }
            }
        })?;
    let channel = Channel::open()?;
    channel.write(&encode(Frame::Hello).expect("fixed frame"))?;
    let mut session = Session::default();
    let mut bytes = [0; RDP_CHUNK + HEADER];
    let mut outgoing = Vec::new();
    let mut next_ping = Instant::now();
    let start = next_ping;
    let mut enabled = false;
    let mut had_outgoing = false;
    loop {
        if let Some(payload) = channel.read(&mut bytes, if had_outgoing { 0 } else { 10 })? {
            let frame = decode(payload).map_err(|_| io::ErrorKind::InvalidData)?;
            if frame == Frame::Pong {
                let _ = alive.try_send(());
            }
            if session.on_frame(frame, &mut outgoing)? == SessionEvent::Stop {
                return Ok(());
            }
            enabled |= frame == Frame::Enable;
        }
        let now = Instant::now();
        if !enabled && now.duration_since(start) >= ENABLE_TIMEOUT {
            return Err(io::ErrorKind::TimedOut.into());
        }
        if now >= next_ping {
            next_ping = now + PING_EVERY;
            outgoing.push(encode(Frame::Ping).expect("fixed frame"));
        }
        session.poll(&mut outgoing)?;
        had_outgoing = !outgoing.is_empty();
        for message in outgoing.drain(..) {
            channel.write(&message)?;
            if let Ok(Frame::Listening(port)) = decode(&message) {
                println!("Remote Hub relay listening on 127.0.0.1:{port}");
            }
        }
    }
}
