//! One versioned message per RDP virtual-channel write. The wire carries no
//! destination address: Remote Hub chooses the local service when enabling it.
use std::num::{NonZeroU16, NonZeroU32};

pub const CHANNEL_NAME: &str = "Makosh.RemoteHub.Relay";
const VERSION: u8 = 1;
const STREAM_HEADER: usize = 6;
pub const MAX_FRAME: usize = 1024;
pub const MAX_DATA: usize = MAX_FRAME - STREAM_HEADER;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frame<'a> {
    Hello,
    Enable,
    Listening(NonZeroU16),
    Open(NonZeroU32),
    Opened(NonZeroU32),
    Data(NonZeroU32, &'a [u8]),
    Fin(NonZeroU32),
    Close(NonZeroU32),
    Ping,
    Pong,
    OpenFailed(NonZeroU32),
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidFrame;

pub fn decode(bytes: &[u8]) -> Result<Frame<'_>, InvalidFrame> {
    if bytes.len() > MAX_FRAME {
        return Err(InvalidFrame);
    }
    let [VERSION, kind, body @ ..] = bytes else {
        return Err(InvalidFrame);
    };
    match (*kind, body) {
        (1, []) => Ok(Frame::Hello),
        (2, []) => Ok(Frame::Enable),
        (3, [low, high]) => NonZeroU16::new(u16::from_le_bytes([*low, *high]))
            .map(Frame::Listening)
            .ok_or(InvalidFrame),
        (9, []) => Ok(Frame::Ping),
        (10, []) => Ok(Frame::Pong),
        (12, []) => Ok(Frame::Stop),
        (kind, [a, b, c, d, data @ ..]) => {
            let id = NonZeroU32::new(u32::from_le_bytes([*a, *b, *c, *d])).ok_or(InvalidFrame)?;
            match (kind, data) {
                (4, []) => Ok(Frame::Open(id)),
                (5, []) => Ok(Frame::Opened(id)),
                (6, [_, ..]) => Ok(Frame::Data(id, data)),
                (7, []) => Ok(Frame::Fin(id)),
                (8, []) => Ok(Frame::Close(id)),
                (11, []) => Ok(Frame::OpenFailed(id)),
                _ => Err(InvalidFrame),
            }
        }
        _ => Err(InvalidFrame),
    }
}

pub fn encode(frame: Frame<'_>) -> Result<Vec<u8>, InvalidFrame> {
    let (kind, stream) = match frame {
        Frame::Hello => (1, None),
        Frame::Enable => (2, None),
        Frame::Listening(port) => {
            return Ok([&[VERSION, 3], &port.get().to_le_bytes()[..]].concat())
        }
        Frame::Open(id) => (4, Some((id, &[][..]))),
        Frame::Opened(id) => (5, Some((id, &[][..]))),
        Frame::Data(id, data) if !data.is_empty() && data.len() <= MAX_DATA => {
            (6, Some((id, data)))
        }
        Frame::Data(..) => return Err(InvalidFrame),
        Frame::Fin(id) => (7, Some((id, &[][..]))),
        Frame::Close(id) => (8, Some((id, &[][..]))),
        Frame::Ping => (9, None),
        Frame::Pong => (10, None),
        Frame::OpenFailed(id) => (11, Some((id, &[][..]))),
        Frame::Stop => (12, None),
    };
    let Some((id, data)) = stream else {
        return Ok(vec![VERSION, kind]);
    };
    let mut bytes = Vec::with_capacity(STREAM_HEADER + data.len());
    bytes.extend_from_slice(&[VERSION, kind]);
    bytes.extend_from_slice(&id.get().to_le_bytes());
    bytes.extend_from_slice(data);
    Ok(bytes)
}

#[cfg(test)]
#[path = "relay_wire.test.rs"]
mod tests;
