"""Original synthetic fixtures. Run with Python 3 from any directory."""
import sqlite3
import struct
from pathlib import Path

root = Path(__file__).resolve().parent
pack = struct.pack

# ELF64 LE, ET_REL. .text #1, section table at 64, one named symbol.
elf = bytearray(440)
elf[:64] = pack("<16sHHIQQQIHHHHHH", b"\x7fELF\x02\x01\x01", 1, 62, 1,
                0, 0, 64, 0, 64, 0, 0, 64, 5, 2)
names = b"\0.text\0.shstrtab\0.symtab\0.strtab\0"
for index, section in enumerate([
    (1, 1, 6, 0, 384, 1, 0, 0, 1, 0),
    (7, 3, 0, 0, 385, len(names), 0, 0, 1, 0),
    (17, 2, 0, 0, 424, 48, 4, 1, 8, 24),
    (25, 3, 0, 0, 417, 7, 0, 0, 1, 0),
], start=1):
    struct.pack_into("<IIQQQQIIQQ", elf, 64 + index * 64, *section)
elf[384] = 0xc3
elf[385:385 + len(names)] = names
elf[417:424] = b"\0entry\0"
elf[424:] = bytes(24) + pack("<IBBHQQ", 1, 0x12, 0, 1, 0, 1)
(root / "tiny.elf").write_bytes(elf)

# Mach-O 64 LE, MH_OBJECT, one segment section and LC_SYMTAB.
mach = pack("<8I", 0xfeedfacf, 0x100000c, 0, 1, 2, 176, 0, 0)
mach += pack("<II16s4Q4I", 0x19, 152, b"", 0, 4, 208, 4, 7, 7, 1, 0)
mach += pack("<16s16s2Q8I", b"__text", b"__TEXT", 0, 4, 208, 2, 0, 0, 0, 0, 0, 0)
mach += pack("<6I", 2, 24, 212, 1, 228, 8)
mach += bytes.fromhex("c0035fd6") + pack("<IBBHQ", 1, 0xf, 1, 0, 0) + b"\0_entry\0"
(root / "tiny.macho").write_bytes(mach)

# PE32+, one section and one inline COFF symbol name.
pe = bytearray(0x216)
pe[:2] = b"MZ"
struct.pack_into("<I", pe, 0x3c, 0x80)
pe[0x80:0x84] = b"PE\0\0"
struct.pack_into("<HHIIIHH", pe, 0x84, 0x8664, 1, 0, 0x200, 1, 112, 2)
struct.pack_into("<H", pe, 0x98, 0x20b)
struct.pack_into("<Q", pe, 0xb0, 0x140000000)
struct.pack_into("<II", pe, 0xb8, 0x1000, 0x200)
struct.pack_into("<II", pe, 0xd0, 0x2000, 0x200)
struct.pack_into("<8s6I2HI", pe, 0x108, b".text", 1, 0x1000, 1, 0x1ff,
                 0, 0, 0, 0, 0x60000020)
pe[0x1ff] = 0xc3
struct.pack_into("<8sIhHBBI", pe, 0x200, b"entry", 0, 1, 0x20, 2, 0, 4)
(root / "tiny.exe").write_bytes(pe)

# Small pages force both interior schema pages and overflow payloads. Include
# UTF-16LE to exercise the encoding from the database header.
for name, page_size, encoding, extra in [
    ("tiny.sqlite", 512, "UTF-8", ""),
    ("paged.sqlite", 512, "UTF-16le", "/* " + "x" * 700 + " */"),
]:
    db = sqlite3.connect(":memory:")
    db.executescript(f"PRAGMA page_size={page_size}; PRAGMA encoding='{encoding}';")
    db.executescript(f"CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT {extra});"
                     "CREATE TABLE authors (id INTEGER PRIMARY KEY);"
                     "CREATE VIEW book_ids AS SELECT id FROM books;")
    if extra:
        for index in range(12):
            db.execute(f"CREATE TABLE catalog_{index} (id INTEGER PRIMARY KEY, name TEXT)")
    (root / name).write_bytes(db.serialize())
    db.close()
