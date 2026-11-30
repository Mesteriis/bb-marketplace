mod executable;
mod sqlite;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::io::{self, Read, Seek, SeekFrom};

pub const READ_CHUNK: usize = 64 * 1024;
const METADATA_BYTES: usize = 8 * 1024 * 1024;
const MAX_READS: usize = 4096;

pub fn inspect(input: &mut (impl Read + Seek), size: u64) -> io::Result<Vec<Value>> {
    let mut input = Budget {
        input,
        bytes: METADATA_BYTES,
        reads: MAX_READS,
    };
    let head = read_at(&mut input, 0, size.min(100) as usize)?;
    if head.starts_with(b"SQLite format 3\0") {
        return sqlite::inspect(&mut input, size, &head);
    }
    if let Some(doc) = executable::inspect(&mut input, &head)? {
        return Ok(doc);
    }
    let mut blocks = vec![json!({
        "kind": "message", "tone": "info", "text": "Формат не распознан"
    })];
    if !head.is_empty() {
        blocks.push(hex(0, &head, "Начало файла"));
    }
    Ok(blocks)
}

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn read_at(input: &mut (impl Read + Seek), offset: u64, length: usize) -> io::Result<Vec<u8>> {
    input.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn range(offset: u64, length: usize) -> Value {
    json!({"offset": offset, "length": length})
}

fn hex(offset: u64, bytes: &[u8], label: &str) -> Value {
    json!({
        "kind": "hex", "title": "Байты заголовка", "offset": offset,
        "bytes": STANDARD.encode(bytes), "range": range(offset, bytes.len()),
        "labels": [{"offset": 0, "length": bytes.len(), "text": label}]
    })
}

fn fields(title: &str, pairs: &[(&str, String)], offset: u64, length: usize) -> Value {
    let pairs = pairs
        .iter()
        .map(|(name, value)| json!({"name": name, "value": value}))
        .collect::<Vec<_>>();
    json!({"kind": "fields", "title": title, "pairs": pairs, "range": range(offset, length)})
}

fn table(title: &str, columns: &[&str], rows: Vec<Value>) -> Value {
    json!({"kind": "table", "title": title, "columns": columns, "rows": rows})
}

fn warning(text: &str) -> Value {
    json!({"kind": "message", "tone": "warning", "text": text})
}

struct Budget<R> {
    input: R,
    bytes: usize,
    reads: usize,
}

impl<R: Read> Read for Budget<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let length = buf.len().min(READ_CHUNK);
        if self.reads == 0 || length > self.bytes {
            return Err(invalid());
        }
        self.reads -= 1;
        self.bytes -= length;
        self.input.read(&mut buf[..length])
    }
}

impl<R: Seek> Seek for Budget<R> {
    fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
        self.input.seek(position)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn budget_splits_reads_and_charges_each_chunk() {
        let mut reader = Budget {
            input: Cursor::new(vec![0x42; 196_608]),
            bytes: 131_072,
            reads: 3,
        };
        let mut buf = vec![0; 131_072];
        assert_eq!(reader.read(&mut buf).unwrap(), 65_536);
        assert_eq!(reader.read(&mut buf).unwrap(), 65_536);
        assert_eq!(
            reader.read(&mut buf).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
}
