//! Bounded nonblocking TCP streams shared by the two ends of the RDP relay.
use std::collections::{BTreeMap, VecDeque};
use std::io::{self, Read, Write};
#[cfg(any(test, target_os = "windows", target_os = "linux"))]
use std::net::{Ipv4Addr, TcpListener};
use std::net::{Shutdown, TcpStream};
use std::num::NonZeroU32;

use super::relay_wire::{encode, Frame, MAX_DATA};

pub const MAX_STREAMS: usize = 8;
const MAX_PENDING: usize = 64 * 1024;

#[cfg(any(test, target_os = "windows", target_os = "linux"))]
pub fn listen() -> io::Result<TcpListener> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

#[derive(Default)]
pub struct Streams(BTreeMap<NonZeroU32, Stream>);

struct Stream {
    socket: TcpStream,
    pending: VecDeque<u8>,
    read_finished: bool,
    write_finished: bool,
    write_shutdown: bool,
    aborted: bool,
}

impl Streams {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn contains(&self, id: NonZeroU32) -> bool {
        self.0.contains_key(&id)
    }

    pub fn attach(&mut self, id: NonZeroU32, socket: TcpStream) -> io::Result<bool> {
        if self.len() >= MAX_STREAMS || self.contains(id) {
            return Ok(false);
        }
        socket.set_nonblocking(true)?;
        self.0.insert(
            id,
            Stream {
                socket,
                pending: VecDeque::new(),
                read_finished: false,
                write_finished: false,
                write_shutdown: false,
                aborted: false,
            },
        );
        Ok(true)
    }

    pub fn receive(&mut self, frame: Frame<'_>) -> bool {
        match frame {
            Frame::Close(id) => {
                self.0.remove(&id);
                true
            }
            Frame::Data(id, data) => {
                let Some(stream) = self.0.get_mut(&id) else {
                    return true;
                };
                if stream.aborted
                    || stream.write_finished
                    || stream.pending.len() + data.len() > MAX_PENDING
                {
                    stream.aborted = true;
                    stream.pending.clear();
                    return true;
                }
                stream.pending.extend(data);
                true
            }
            Frame::Fin(id) => {
                if let Some(stream) = self.0.get_mut(&id) {
                    stream.write_finished = true;
                }
                true
            }
            _ => false,
        }
    }

    pub fn poll(&mut self) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        self.0.retain(|&id, stream| match stream.poll(id) {
            Ok(frame) => {
                frames.extend(frame);
                !(stream.read_finished && stream.write_shutdown)
            }
            Err(_) => {
                frames.push(encode(Frame::Close(id)).expect("close frame has a fixed length"));
                false
            }
        });
        frames
    }
}

impl Stream {
    fn poll(&mut self, id: NonZeroU32) -> io::Result<Option<Vec<u8>>> {
        if self.aborted {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        if !self.pending.is_empty() {
            match self.socket.write(self.pending.as_slices().0) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(written) => {
                    self.pending.drain(..written);
                }
                Err(error) if would_wait(&error) => {}
                Err(error) => return Err(error),
            }
        }
        if self.write_finished && self.pending.is_empty() && !self.write_shutdown {
            self.socket.shutdown(Shutdown::Write)?;
            self.write_shutdown = true;
        }
        if self.read_finished {
            return Ok(None);
        }
        let mut bytes = [0; MAX_DATA];
        let frame = match self.socket.read(&mut bytes) {
            Ok(0) => {
                self.read_finished = true;
                Frame::Fin(id)
            }
            Ok(count) => Frame::Data(id, &bytes[..count]),
            Err(error) if would_wait(&error) => return Ok(None),
            Err(error) => return Err(error),
        };
        Ok(Some(
            encode(frame).expect("read size is bounded by the protocol"),
        ))
    }
}

fn would_wait(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

#[cfg(test)]
#[path = "relay_tcp.test.rs"]
mod tests;
