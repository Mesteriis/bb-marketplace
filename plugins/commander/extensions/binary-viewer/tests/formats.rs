use commander_binary_viewer::inspect;
use serde_json::{Value, json};
use std::io::Cursor;

fn blocks(bytes: &[u8]) -> Vec<Value> {
    inspect(&mut Cursor::new(bytes), bytes.len() as u64).unwrap()
}

fn check_executable(
    bytes: &[u8],
    format: &str,
    section: &str,
    offset: u64,
    length: u64,
    symbol: &str,
) {
    let blocks = blocks(bytes);
    assert_eq!(blocks[0]["kind"], "tree");
    assert_eq!(blocks[1]["kind"], "hex");
    assert_eq!(blocks[2]["kind"], "fields");
    let range = json!({"offset": offset, "length": length});
    assert!(
        blocks
            .iter()
            .any(|block| block["kind"] == "fields" && block["title"] == format)
    );
    assert!(
        blocks
            .iter()
            .filter_map(|block| block["nodes"].as_array())
            .flatten()
            .any(|node| node["label"] == section && node["range"] == range)
    );
    assert!(blocks.iter().any(|block| block["kind"] == "hex"
        && block["range"] == range
        && block["labels"] == json!([{"offset": 0, "length": length, "text": section}])));
    assert!(
        blocks
            .iter()
            .filter(|block| block["title"] == "Символы")
            .filter_map(|block| block["rows"].as_array())
            .flatten()
            .any(|row| row[0] == symbol)
    );
}

#[test]
fn elf64_section_header_and_symbol() {
    check_executable(
        include_bytes!("fixtures/tiny.elf"),
        "ELF",
        ".text",
        128,
        64,
        "entry",
    );
}

#[test]
fn macho64_section_header_and_symbol() {
    check_executable(
        include_bytes!("fixtures/tiny.macho"),
        "Mach-O",
        "__text",
        104,
        80,
        "_entry",
    );
}

#[test]
fn pe32_plus_section_header_and_coff_symbol() {
    check_executable(
        include_bytes!("fixtures/tiny.exe"),
        "PE",
        ".text",
        264,
        40,
        "entry",
    );
}

#[test]
fn sqlite_returns_table_names_and_sql() {
    let doc = blocks(include_bytes!("fixtures/tiny.sqlite"));
    let table = doc.iter().find(|block| block["kind"] == "table").unwrap();
    assert_eq!(
        table["rows"],
        json!([
            [
                "books",
                "CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT )"
            ],
            ["authors", "CREATE TABLE authors (id INTEGER PRIMARY KEY)"]
        ])
    );
}

#[test]
fn sqlite_walks_interior_pages_and_decodes_utf16_overflow_records() {
    let doc = blocks(include_bytes!("fixtures/paged.sqlite"));
    let rows = doc
        .iter()
        .filter_map(|block| block["rows"].as_array())
        .flatten()
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 14);
    assert_eq!(rows[0][0], "books");
    assert!(rows[0][1].as_str().unwrap().ends_with("xxxx */)"));
    assert_eq!(
        rows[13],
        &json!([
            "catalog_11",
            "CREATE TABLE catalog_11 (id INTEGER PRIMARY KEY, name TEXT)"
        ])
    );
}

#[test]
fn unrecognized_content_has_hex_and_a_message() {
    let doc = blocks(b"abc");
    assert!(doc.iter().any(|block| block["kind"] == "message"));
    assert!(
        doc.iter()
            .any(|block| block["kind"] == "hex" && block["bytes"] == "YWJj")
    );
}

#[test]
fn malformed_sqlite_page_is_rejected() {
    let mut bad = include_bytes!("fixtures/tiny.sqlite").to_vec();
    bad[103..105].copy_from_slice(&[255, 255]);
    let size = bad.len() as u64;
    assert_eq!(
        inspect(&mut Cursor::new(bad), size).unwrap_err().kind(),
        std::io::ErrorKind::InvalidData
    );
}
