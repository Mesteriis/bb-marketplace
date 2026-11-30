use crate::{fields, hex, invalid, read_at, table, warning};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::io::{self, Read, Seek};

const MAX_RECORD: usize = 32 * 1024;
const MAX_SCHEMA: usize = 256 * 1024;

// SQLite file format (§1.3, 1.6, 1.7, 2.1):
// https://www.sqlite.org/fileformat.html
pub(crate) fn inspect(
    input: &mut (impl Read + Seek),
    size: u64,
    head: &[u8],
) -> io::Result<Vec<Value>> {
    if head.len() != 100 {
        return Err(invalid());
    }
    let page_size = match be16(head, 16)? {
        1 => 65536,
        n if n >= 512 && n.is_power_of_two() => n as usize,
        _ => return Err(invalid()),
    };
    let usable = page_size - usize::from(head[20]);
    if usable < 480 {
        return Err(invalid());
    }
    let encoding = be32(head, 56)?;
    let encoding_name = match encoding {
        0 | 1 => "UTF-8",
        2 => "UTF-16LE",
        3 => "UTF-16BE",
        _ => return Err(invalid()),
    };
    let mut schema = Schema {
        input,
        page_size,
        usable,
        encoding,
        pages: size / page_size as u64,
        visited: HashSet::new(),
    };
    let mut blocks = vec![fields(
        "SQLite",
        &[
            ("Размер страницы", page_size.to_string()),
            ("Кодировка", encoding_name.into()),
        ],
        0,
        100,
    )];
    blocks.extend(schema.tables()?);
    blocks.push(hex(0, head, "Заголовок SQLite"));
    Ok(blocks)
}

struct Schema<R> {
    input: R,
    page_size: usize,
    usable: usize,
    encoding: u32,
    pages: u64,
    visited: HashSet<u32>,
}

impl<R: Read + Seek> Schema<R> {
    fn page(&mut self, number: u32) -> io::Result<Vec<u8>> {
        if number == 0 || u64::from(number) > self.pages || !self.visited.insert(number) {
            return Err(invalid());
        }
        read_at(
            &mut self.input,
            u64::from(number - 1) * self.page_size as u64,
            self.usable,
        )
    }

    fn tables(&mut self) -> io::Result<Vec<Value>> {
        let mut pages = vec![1];
        let mut rows = Vec::new();
        let mut current_size = 0;
        let mut size = 0;
        let mut blocks = Vec::new();
        let mut limited = false;
        'schema: while let Some(number) = pages.pop() {
            let page = self.page(number)?;
            let header = if number == 1 { 100 } else { 0 };
            let interior = match page[header] {
                0x05 => true,
                0x0d => false,
                _ => return Err(invalid()),
            };
            let count = be16(&page, header + 3)? as usize;
            let pointers = header + if interior { 12 } else { 8 };
            let end = pointers + count * 2;
            let content = page.get(end..).ok_or_else(invalid)?;
            let cells = page[pointers..end].chunks_exact(2).map(|ptr| {
                let start = u16::from_be_bytes([ptr[0], ptr[1]]) as usize;
                start
                    .checked_sub(end)
                    .and_then(|start| content.get(start..))
                    .ok_or_else(invalid)
            });
            if interior {
                pages.push(be32(&page, header + 8)?);
                for cell in cells.rev() {
                    pages.push(be32(cell?, 0)?);
                }
                // Bound the stack independently from the byte budget on pages.
                if pages.len() > 32768 {
                    return Err(invalid());
                }
                continue;
            }
            for cell in cells {
                let record = self.record(cell?)?;
                let Some(row) = table_record(&record, self.encoding)? else {
                    continue;
                };
                let row = json!(row);
                let weight = row.to_string().len() + 1;
                if size + weight > MAX_SCHEMA {
                    limited = true;
                    break 'schema;
                }
                if current_size + weight > 192 * 1024 {
                    blocks.push(table(
                        "Таблицы SQLite",
                        &["Таблица", "Схема"],
                        std::mem::take(&mut rows),
                    ));
                    current_size = 0;
                }
                size += weight;
                current_size += weight;
                rows.push(row);
            }
        }
        blocks.push(table("Таблицы SQLite", &["Таблица", "Схема"], rows));
        if limited {
            blocks.push(warning("Достигнут предел объёма схемы SQLite"));
        }
        Ok(blocks)
    }

    fn record(&mut self, mut cell: &[u8]) -> io::Result<Vec<u8>> {
        let length = usize::try_from(varint(&mut cell)?).map_err(|_| invalid())?;
        if length > MAX_RECORD {
            return Err(invalid());
        }
        varint(&mut cell)?; // rowid
        let max_local = self.usable - 35;
        let min_local = (self.usable - 12) * 32 / 255 - 23;
        let local = if length <= max_local {
            length
        } else {
            let candidate = min_local + (length - min_local) % (self.usable - 4);
            if candidate <= max_local {
                candidate
            } else {
                min_local
            }
        };
        let mut bytes = cell.get(..local).ok_or_else(invalid)?.to_vec();
        if local == length {
            return Ok(bytes);
        }
        let mut next = be32(cell, local)?;
        while bytes.len() < length {
            let overflow = self.page(next)?;
            next = be32(&overflow, 0)?;
            let count = (length - bytes.len()).min(self.usable - 4);
            bytes.extend_from_slice(&overflow[4..4 + count]);
        }
        if next != 0 {
            return Err(invalid());
        }
        Ok(bytes)
    }
}

fn table_record(record: &[u8], encoding: u32) -> io::Result<Option<[String; 2]>> {
    let mut headers = record;
    let header_len = usize::try_from(varint(&mut headers)?).map_err(|_| invalid())?;
    let start = record.len() - headers.len();
    let mut headers = record.get(start..header_len).ok_or_else(invalid)?;
    let mut data = record.get(header_len..).ok_or_else(invalid)?;
    let mut column = || -> io::Result<(u64, &[u8])> {
        let serial = varint(&mut headers)?;
        let length = match serial {
            0 | 8 | 9 => 0,
            1..=4 => serial,
            5 => 6,
            6 | 7 => 8,
            10 | 11 => return Err(invalid()),
            _ => (serial - 12) / 2,
        };
        let (bytes, rest) = data
            .split_at_checked(usize::try_from(length).map_err(|_| invalid())?)
            .ok_or_else(invalid)?;
        data = rest;
        Ok((serial, bytes))
    };
    let kind = decode_text(column()?, encoding)?;
    if kind != "table" {
        return Ok(None);
    }
    let name = decode_text(column()?, encoding)?;
    column()?; // tbl_name
    column()?; // rootpage
    let sql = decode_text(column()?, encoding)?;
    if !headers.is_empty() || !data.is_empty() {
        return Err(invalid());
    }
    Ok(Some([name, sql]))
}

fn decode_text((serial, bytes): (u64, &[u8]), encoding: u32) -> io::Result<String> {
    if serial < 13 || serial % 2 == 0 {
        return Err(invalid());
    }
    if encoding <= 1 {
        return String::from_utf8(bytes.to_vec()).map_err(|_| invalid());
    }
    let (pairs, rest) = bytes.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(invalid());
    }
    let units: Vec<u16> = pairs
        .iter()
        .copied()
        .map(if encoding == 2 {
            u16::from_le_bytes
        } else {
            u16::from_be_bytes
        })
        .collect();
    String::from_utf16(&units).map_err(|_| invalid())
}

fn varint(bytes: &mut &[u8]) -> io::Result<u64> {
    let mut value = 0u64;
    for i in 0..9 {
        let (byte, rest) = bytes.split_first().ok_or_else(invalid)?;
        *bytes = rest;
        if i == 8 {
            return Ok((value << 8) | u64::from(*byte));
        }
        value = (value << 7) | u64::from(byte & 127);
        if byte & 128 == 0 {
            return Ok(value);
        }
    }
    unreachable!()
}

fn be16(bytes: &[u8], pos: usize) -> io::Result<u16> {
    Ok(u16::from_be_bytes(
        bytes
            .get(pos..pos + 2)
            .ok_or_else(invalid)?
            .try_into()
            .unwrap(),
    ))
}

fn be32(bytes: &[u8], pos: usize) -> io::Result<u32> {
    Ok(u32::from_be_bytes(
        bytes
            .get(pos..pos + 4)
            .ok_or_else(invalid)?
            .try_into()
            .unwrap(),
    ))
}
