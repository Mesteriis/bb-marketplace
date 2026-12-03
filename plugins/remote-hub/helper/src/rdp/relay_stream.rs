//! xrdp exposes a byte stream. An initial zero distinguishes its length
//! prefix from the version byte of the Windows, message-oriented transport.
use super::relay_wire::MAX_FRAME;
use std::io;

pub fn wrap(frame: Vec<u8>) -> Vec<u8> {
    let len = (frame.len() as u16).to_le_bytes();
    let mut buffer = Vec::with_capacity(3 + frame.len());
    buffer.extend_from_slice(&[0, len[0], len[1]]);
    buffer.extend(frame);
    buffer
}

#[derive(Default)]
pub struct Reader {
    pending: Vec<u8>,
}

impl Reader {
    pub fn push(&mut self, input: &[u8]) -> io::Result<Vec<Vec<u8>>> {
        if input.len() > 16 * MAX_FRAME {
            return Err(io::ErrorKind::InvalidData.into());
        }
        self.pending.extend_from_slice(input);
        let mut frames = Vec::new();
        let mut offset = 0;
        while let [tag, lo, hi, body @ ..] = &self.pending[offset..] {
            let size = u16::from_le_bytes([*lo, *hi]) as usize;
            if *tag != 0 || !(2..=MAX_FRAME).contains(&size) {
                self.pending.clear();
                return Err(io::ErrorKind::InvalidData.into());
            }
            if body.len() < size {
                break;
            }
            frames.push(body[..size].to_vec());
            offset += 3 + size;
        }
        self.pending.drain(..offset);
        Ok(frames)
    }
}

#[cfg(test)]
#[path = "relay_stream.test.rs"]
mod tests;
