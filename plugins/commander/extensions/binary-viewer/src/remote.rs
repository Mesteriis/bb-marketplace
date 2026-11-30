use crate::server::Event;
use commander_binary_viewer::READ_CHUNK;
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::mpsc::{SyncSender, sync_channel};

pub struct Remote {
    request: u32,
    size: u64,
    position: u64,
    events: SyncSender<Event>,
}

impl Remote {
    pub fn new(request: u32, size: u64, events: SyncSender<Event>) -> Self {
        Self {
            request,
            size,
            position: 0,
            events,
        }
    }
}

impl Read for Remote {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let length = (buffer.len().min(READ_CHUNK) as u64)
            .min(self.size.saturating_sub(self.position)) as usize;
        if length == 0 {
            return Ok(0);
        }
        let (reply, received) = sync_channel(1);
        self.events
            .send(Event::Read {
                request: self.request,
                offset: self.position,
                length,
                reply,
            })
            .map_err(|_| io::ErrorKind::BrokenPipe)?;
        let bytes = received.recv().map_err(|_| io::ErrorKind::BrokenPipe)??;
        // The dispatcher already checked the declared length.
        buffer[..bytes.len()].copy_from_slice(&bytes);
        self.position += bytes.len() as u64;
        Ok(bytes.len())
    }
}

impl Seek for Remote {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        let offset = match position {
            SeekFrom::Start(position) => Some(position),
            SeekFrom::Current(delta) => self.position.checked_add_signed(delta),
            SeekFrom::End(delta) => self.size.checked_add_signed(delta),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        self.position = offset;
        Ok(offset)
    }
}
