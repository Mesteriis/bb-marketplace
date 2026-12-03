use std::collections::BTreeMap;
use std::io;
use std::net::{TcpListener, TcpStream};
use std::num::{NonZeroU16, NonZeroU32};
use std::time::{Duration, Instant};

use crate::relay_tcp::{listen, Streams, MAX_STREAMS};
use crate::relay_wire::{encode, Frame};

const OPEN_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct Session(Option<Active>);

struct Active {
    listener: TcpListener,
    pending: BTreeMap<NonZeroU32, (Instant, TcpStream)>,
    streams: Streams,
    next_id: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SessionEvent {
    Continue,
    Stop,
}

impl Session {
    pub fn on_frame(
        &mut self,
        frame: Frame<'_>,
        out: &mut Vec<Vec<u8>>,
    ) -> io::Result<SessionEvent> {
        match frame {
            Frame::Enable if self.0.is_none() => {
                let listener = listen()?;
                let port = NonZeroU16::new(listener.local_addr()?.port())
                    .ok_or(io::ErrorKind::AddrNotAvailable)?;
                push(out, Frame::Listening(port));
                self.0 = Some(Active {
                    listener,
                    pending: BTreeMap::new(),
                    streams: Streams::default(),
                    next_id: 0,
                });
            }
            Frame::Stop => {
                self.0 = None;
                return Ok(SessionEvent::Stop);
            }
            Frame::Ping => push(out, Frame::Pong),
            Frame::Pong => {}
            _ => {
                let Some(active) = self.0.as_mut() else {
                    return Err(io::ErrorKind::InvalidData.into());
                };
                active.receive(frame, out)?;
            }
        }
        Ok(SessionEvent::Continue)
    }

    pub fn poll(&mut self, out: &mut Vec<Vec<u8>>) -> io::Result<()> {
        let Some(active) = self.0.as_mut() else {
            return Ok(());
        };
        let now = Instant::now();
        active.pending.retain(|&id, (deadline, _)| {
            if now < *deadline {
                return true;
            }
            push(out, Frame::Close(id));
            false
        });
        if active.pending.len() + active.streams.len() < MAX_STREAMS {
            match active.listener.accept() {
                Ok((socket, _)) => {
                    let id = active
                        .next_id
                        .checked_add(1)
                        .and_then(NonZeroU32::new)
                        .ok_or(io::ErrorKind::InvalidData)?;
                    active.next_id = id.get();
                    active.pending.insert(id, (now + OPEN_TIMEOUT, socket));
                    push(out, Frame::Open(id));
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {}
                Err(error) => return Err(error),
            }
        }
        out.extend(active.streams.poll());
        Ok(())
    }
}

impl Active {
    fn receive(&mut self, frame: Frame<'_>, out: &mut Vec<Vec<u8>>) -> io::Result<()> {
        match frame {
            Frame::Opened(id) => {
                if let Some((_, socket)) = self.pending.remove(&id) {
                    if !self.streams.attach(id, socket)? {
                        push(out, Frame::Close(id));
                    }
                }
            }
            Frame::OpenFailed(id) => {
                self.pending.remove(&id);
            }
            Frame::Close(id) => {
                self.pending.remove(&id);
                self.streams.receive(frame);
            }
            _ if self.streams.receive(frame) => {}
            _ => return Err(io::ErrorKind::InvalidData.into()),
        }
        Ok(())
    }
}

fn push(out: &mut Vec<Vec<u8>>, frame: Frame<'_>) {
    out.push(encode(frame).expect("session control frames have a fixed length"));
}

#[cfg(test)]
#[path = "session.test.rs"]
mod tests;
