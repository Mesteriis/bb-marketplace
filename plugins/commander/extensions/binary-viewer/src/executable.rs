use crate::{fields, hex, invalid, range, table, warning};
use object::read::{
    elf::{ElfFile, FileHeader},
    macho::{MachHeader, MachOFile},
    pe::{ImageNtHeaders, PeFile},
};
use object::{FileKind, Object, ObjectSection, ObjectSymbol, ReadCache, ReadRef};
use serde_json::{Value, json};
use std::io::{self, Read, Seek};
use std::mem::size_of;
use std::ops::Range;

const MAX_SECTIONS: usize = 128;
const MAX_SYMBOLS: usize = 512;
const MAX_MAP_READ: u64 = 2 * 1024 * 1024;

// ReadCache retains stable borrows for object. Reject excessive ranges before
// ReadCache allocates, even if a forged table would fit inside a sparse file.
#[derive(Clone, Copy)]
struct Bounded<R>(R);

impl<'a, R: ReadRef<'a>> ReadRef<'a> for Bounded<R> {
    fn len(self) -> Result<u64, ()> {
        self.0.len()
    }

    fn read_bytes_at(self, offset: u64, size: u64) -> Result<&'a [u8], ()> {
        if size > MAX_MAP_READ {
            return Err(());
        }
        self.0.read_bytes_at(offset, size)
    }

    fn read_bytes_at_until(self, range: Range<u64>, delimiter: u8) -> Result<&'a [u8], ()> {
        self.0.read_bytes_at_until(range, delimiter)
    }
}

pub(crate) fn inspect(
    input: &mut (impl Read + Seek),
    head: &[u8],
) -> io::Result<Option<Vec<Value>>> {
    let Ok(kind) = FileKind::parse(head) else {
        // PE autodetection may need to look past the DOS stub for its signature.
        if !head.starts_with(b"MZ") {
            return Ok(None);
        }
        let cache = ReadCache::new(input);
        let data = Bounded(&cache);
        let kind = FileKind::parse(data).map_err(|_| invalid())?;
        return parse(kind, data);
    };
    let cache = ReadCache::new(input);
    parse(kind, Bounded(&cache))
}

fn parse<'a>(kind: FileKind, data: impl ReadRef<'a>) -> io::Result<Option<Vec<Value>>> {
    let doc = match kind {
        FileKind::Elf32 => elf::<object::elf::FileHeader32<object::Endianness>>(data)?,
        FileKind::Elf64 => elf::<object::elf::FileHeader64<object::Endianness>>(data)?,
        FileKind::MachO32 => {
            macho::<object::macho::MachHeader32<object::Endianness>>(data, 56, 68)?
        }
        FileKind::MachO64 => {
            macho::<object::macho::MachHeader64<object::Endianness>>(data, 72, 80)?
        }
        FileKind::Pe32 => pe::<object::pe::ImageNtHeaders32>(data)?,
        FileKind::Pe64 => pe::<object::pe::ImageNtHeaders64>(data)?,
        _ => return Ok(None),
    };
    Ok(Some(doc))
}

fn elf<'a, H: FileHeader>(data: impl ReadRef<'a>) -> io::Result<Vec<Value>> {
    let file = ElfFile::<H, _>::parse(data).map_err(|_| invalid())?;
    let header = file.elf_header();
    let start: u64 = header.e_shoff(file.endian()).into();
    let length = size_of::<H::SectionHeader>();
    let offsets = file
        .sections()
        .take(MAX_SECTIONS)
        .map(|s| start + s.index().0 as u64 * length as u64);
    document(&file, data, "ELF", (0, size_of::<H>()), offsets, length, [])
}

fn macho<'a, H: MachHeader>(
    data: impl ReadRef<'a>,
    segment_len: usize,
    section_len: usize,
) -> io::Result<Vec<Value>> {
    let file = MachOFile::<H, _>::parse(data).map_err(|_| invalid())?;
    let header_len = size_of::<H>();
    let mut command_offset = header_len as u64;
    let mut offsets = Vec::new();
    let mut commands = file.macho_load_commands().map_err(|_| invalid())?;
    while let Some(command) = commands.next().map_err(|_| invalid())? {
        let count = if let Some((segment, _)) = command.segment_32().map_err(|_| invalid())? {
            segment.nsects.get(file.endian())
        } else if let Some((segment, _)) = command.segment_64().map_err(|_| invalid())? {
            segment.nsects.get(file.endian())
        } else {
            0
        };
        for index in 0..(count as usize).min(MAX_SECTIONS - offsets.len()) {
            offsets.push(command_offset + (segment_len + index * section_len) as u64);
        }
        command_offset += u64::from(command.cmdsize());
        if offsets.len() == MAX_SECTIONS {
            break;
        }
    }
    document(
        &file,
        data,
        "Mach-O",
        (0, header_len),
        offsets,
        section_len,
        [],
    )
}

fn pe<'a, H: ImageNtHeaders>(data: impl ReadRef<'a>) -> io::Result<Vec<Value>> {
    let file = PeFile::<H, _>::parse(data).map_err(|_| invalid())?;
    let start = u64::from(file.dos_header().nt_headers_offset());
    let length = 24
        + file
            .nt_headers()
            .file_header()
            .size_of_optional_header
            .get(object::LittleEndian) as usize;
    let section_len = size_of::<object::pe::ImageSectionHeader>();
    let offsets = (0..MAX_SECTIONS).map(|index| start + (length + index * section_len) as u64);
    let exports = file.exports().unwrap_or_default();
    let imports = file.imports().unwrap_or_default();
    let extra = exports
        .iter()
        .take(MAX_SYMBOLS)
        .map(|symbol| {
            json!([
                name(symbol.name()),
                format!("{:#x}", symbol.address()),
                "Экспорт"
            ])
        })
        .chain(
            imports
                .iter()
                .take(MAX_SYMBOLS)
                .map(|symbol| json!([name(symbol.name()), "—", "Импорт"])),
        );
    document(
        &file,
        data,
        "PE",
        (start, length),
        offsets,
        section_len,
        extra,
    )
}

fn name(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).chars().take(160).collect()
}

fn document<'a>(
    file: &impl Object<'a>,
    data: impl ReadRef<'a>,
    format: &str,
    header: (u64, usize),
    offsets: impl IntoIterator<Item = u64>,
    section_len: usize,
    extra_symbols: impl IntoIterator<Item = Value>,
) -> io::Result<Vec<Value>> {
    let (offset, length) = header;
    let fields = fields(
        format,
        &[
            ("Архитектура", format!("{:?}", file.architecture())),
            ("Тип", format!("{:?}", file.kind())),
            ("Разрядность", if file.is_64() { "64" } else { "32" }.into()),
            (
                "Порядок байтов",
                if file.is_little_endian() { "LE" } else { "BE" }.into(),
            ),
            ("Точка входа", format!("{:#x}", file.entry())),
        ],
        offset,
        length,
    );
    let mut nodes = vec![json!({"depth": 0, "label": "Секции"})];
    let mut rows = Vec::new();
    let header_hex = hex(
        offset,
        data.read_bytes_at(offset, length as u64)
            .map_err(|_| invalid())?,
        format,
    );
    let mut hex_blocks = Vec::new();
    for (section, header_offset) in file.sections().zip(offsets).take(MAX_SECTIONS) {
        let label = name(section.name_bytes().unwrap_or_default());
        if label.is_empty() {
            continue;
        }
        nodes.push(json!({"depth": 1, "label": label, "range": range(header_offset, section_len)}));
        rows.push(json!([
            label,
            format!("{:#x}", section.address()),
            section.size().to_string(),
            section
                .file_range()
                .map(|(offset, _)| format!("{offset:#x}"))
                .unwrap_or_else(|| "—".into())
        ]));
        let bytes = data
            .read_bytes_at(header_offset, section_len as u64)
            .map_err(|_| invalid())?;
        hex_blocks.push(hex(header_offset, bytes, &label));
    }
    let mut symbols = file
        .symbols()
        .chain(file.dynamic_symbols())
        .filter_map(|symbol| {
            let label = name(symbol.name_bytes().ok()?);
            (!label.is_empty()).then(|| {
                json!([
                    label,
                    format!("{:#x}", symbol.address()),
                    format!("{:?}", symbol.kind())
                ])
            })
        })
        .chain(extra_symbols)
        .take(MAX_SYMBOLS + 1)
        .collect::<Vec<_>>();
    let sections_limited = file.sections().nth(MAX_SECTIONS).is_some();
    let symbols_limited = symbols.len() > MAX_SYMBOLS;
    symbols.truncate(MAX_SYMBOLS);
    let mut blocks = vec![
        json!({"kind": "tree", "title": "Секции", "nodes": nodes}),
        header_hex,
        fields,
        table(
            "Секции",
            &["Имя", "Адрес", "Размер", "Смещение данных"],
            rows,
        ),
    ];
    for rows in symbols.chunks(64) {
        blocks.push(table("Символы", &["Имя", "Адрес", "Тип"], rows.to_vec()));
    }
    blocks.extend(hex_blocks);
    if sections_limited || symbols_limited {
        blocks.push(warning("Показано до 128 секций и 512 символов"));
    }
    Ok(blocks)
}
