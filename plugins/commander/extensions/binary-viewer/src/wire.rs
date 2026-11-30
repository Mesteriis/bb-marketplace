use commander_binary_viewer::READ_CHUNK;
use serde_json::{Value, json};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::FromRawFd;

const CONTROL_MAX: usize = 1024 * 1024;

pub enum Frame {
    Control(Value),
    Data(u32, Vec<u8>),
}

pub fn protocol_output() -> io::Result<File> {
    // Commander gives this process sole ownership of fd 3. Mark it before
    // starting the reader or opening any documents.
    let fd = 3;
    // SAFETY: fcntl receives an inherited descriptor and an integer flag.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fd is live, and nothing else owns or closes it in this process.
    Ok(unsafe { File::from_raw_fd(fd) })
}

pub fn read(input: &mut impl Read) -> io::Result<Option<Frame>> {
    let mut len = [0; 4];
    match input.read(&mut len[..1])? {
        0 => return Ok(None),
        _ => input.read_exact(&mut len[1..])?,
    }
    let len = u32::from_le_bytes(len) as usize;
    if !(2..=CONTROL_MAX).contains(&len) {
        return Err(invalid());
    }
    let mut kind = [0];
    input.read_exact(&mut kind)?;
    match kind[0] {
        1 => {
            let mut json = vec![0; len - 1];
            input.read_exact(&mut json)?;
            let value = serde_json::from_slice(&json).map_err(|_| invalid())?;
            Ok(Some(Frame::Control(value)))
        }
        2 if (5..=READ_CHUNK + 5).contains(&len) => {
            let mut id = [0; 4];
            input.read_exact(&mut id)?;
            let mut bytes = vec![0; len - 5];
            input.read_exact(&mut bytes)?;
            Ok(Some(Frame::Data(u32::from_le_bytes(id), bytes)))
        }
        _ => Err(invalid()),
    }
}

pub fn send(output: &mut impl Write, value: Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(&value)?;
    let len = bytes.len() + 1;
    if len > CONTROL_MAX {
        return Err(invalid());
    }
    output.write_all(&(len as u32).to_le_bytes())?;
    output.write_all(&[1])?;
    output.write_all(&bytes)?;
    output.flush()
}

pub fn id(value: &Value) -> io::Result<u32> {
    value
        .as_u64()
        .and_then(|id| u32::try_from(id).ok())
        .filter(|&id| id != 0)
        .ok_or_else(invalid)
}

pub fn text(value: &Value) -> io::Result<&str> {
    value
        .as_str()
        .filter(|text| !text.is_empty())
        .ok_or_else(invalid)
}

pub fn success(id: u32, result: Value) -> Value {
    json!({"type": "response", "id": id, "result": result})
}

pub fn error(id: u32, code: &str, message: &str) -> Value {
    json!({"type": "response", "id": id, "error": {"code": code, "message": message}})
}

pub fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}
