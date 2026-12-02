use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::num::{NonZeroU16, NonZeroU32};
use std::time::{Duration, Instant};

use super::relay_tcp::Streams;
use super::relay_wire::{encode, Frame};

const PING_EVERY: Duration = Duration::from_secs(2);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(8);
const CONNECT_TIMEOUT: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RelayState {
    #[default]
    Off,
    Negotiating,
    Listening(u16),
    ServiceUnavailable(u16),
    TimedOut,
    ProtocolError,
}

#[derive(Default)]
pub struct Relay {
    state: RelayState,
    hello: bool,
    retired: bool,
    active: Option<Active>,
}

struct Active {
    service_port: NonZeroU16,
    streams: Streams,
    last_id: u32,
    next_ping: Instant,
    last_pong: Instant,
    negotiation_deadline: Instant,
}

impl Relay {
    pub fn state(&self) -> RelayState {
        self.state
    }

    pub fn ready(&self) -> bool {
        self.hello
    }

    pub fn enable(&mut self, port: NonZeroU16, now: Instant) -> Vec<Vec<u8>> {
        if !self.hello || self.active.is_some() {
            return Vec::new();
        }
        self.state = RelayState::Negotiating;
        self.active = Some(Active {
            service_port: port,
            streams: Streams::default(),
            last_id: 0,
            next_ping: now,
            last_pong: now,
            negotiation_deadline: now + HEARTBEAT_TIMEOUT,
        });
        message(Frame::Enable)
    }

    pub fn stop(&mut self, state: RelayState) -> Vec<Vec<u8>> {
        self.state = state;
        self.hello = false;
        self.retired = true;
        self.active = None;
        message(Frame::Stop)
    }

    pub fn poll(&mut self, now: Instant) -> Vec<Vec<u8>> {
        let Some(active) = self.active.as_mut() else {
            return Vec::new();
        };
        if (self.state == RelayState::Negotiating && now >= active.negotiation_deadline)
            || now.duration_since(active.last_pong) >= HEARTBEAT_TIMEOUT
        {
            return self.stop(RelayState::TimedOut);
        }
        let mut out = active.streams.poll();
        if now >= active.next_ping {
            active.next_ping = now + PING_EVERY;
            out.extend(message(Frame::Ping));
        }
        out
    }

    pub fn on_frame(&mut self, frame: Frame<'_>, now: Instant) -> Vec<Vec<u8>> {
        if frame == Frame::Hello && !self.retired && self.state == RelayState::Off {
            self.hello = true;
            return Vec::new();
        }
        if frame == Frame::Ping && self.hello {
            return message(Frame::Pong);
        }
        let Some(active) = self.active.as_mut() else {
            return Vec::new();
        };
        match frame {
            Frame::Pong => active.last_pong = now,
            Frame::Listening(port) if self.state == RelayState::Negotiating => {
                self.state = RelayState::Listening(port.get());
            }
            Frame::Open(id) => {
                let port = match self.state {
                    RelayState::Listening(port) | RelayState::ServiceUnavailable(port) => port,
                    _ => return Vec::new(),
                };
                if id.get() <= active.last_id {
                    return Vec::new();
                }
                active.last_id = id.get();
                if active.streams.len() >= super::relay_tcp::MAX_STREAMS {
                    return message(Frame::OpenFailed(id));
                }
                let attached = open(active, id);
                self.state = if attached {
                    RelayState::Listening(port)
                } else {
                    RelayState::ServiceUnavailable(port)
                };
                return message(if attached {
                    Frame::Opened(id)
                } else {
                    Frame::OpenFailed(id)
                });
            }
            _ if active.streams.receive(frame) => {}
            _ => return self.stop(RelayState::ProtocolError),
        }
        Vec::new()
    }
}

fn open(active: &mut Active, id: NonZeroU32) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, active.service_port.get()));
    TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
        .and_then(|socket| active.streams.attach(id, socket))
        .unwrap_or(false)
}

fn message(frame: Frame<'_>) -> Vec<Vec<u8>> {
    vec![encode(frame).expect("relay control frames have a fixed length")]
}

#[cfg(test)]
#[path = "relay_host.test.rs"]
mod tests;
