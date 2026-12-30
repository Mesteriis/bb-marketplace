//! Собственный минимальный кодек JSON для ABI v1 (ADR-0013 §3а). Без внешних crates.
//!
//! Грамматика закрытая: объект, массив, строка (UTF-8), целое в ±(2^53−1), `true`, `false`, `null`.
//! Отказ: дубли ключей, дробь/порядок/`+`/ведущий ноль/`-0`, одиночный суррогат, неэкранированный
//! управляющий знак, BOM, текст после значения, не-UTF-8, глубина больше 64, размер больше лимита.
//! Вывод — канонический JCS (RFC 8785): ключи по кодовым единицам UTF-16, без пробелов; строки
//! экранируются как `JSON.stringify` (так же, как TypeScript `canonicalize`).

use std::collections::HashSet;
use std::fmt;

/// Предел вложенности контейнеров: корневой контейнер — уровень 1 (как `MAX_JSON_DEPTH` в TypeScript).
pub const MAX_DEPTH: usize = 64;
/// Число пар, после которого проверка дублей переходит с линейного поиска на множество.
const SEEN_THRESHOLD: usize = 8;
/// Наибольшее по модулю целое: 2^53 − 1.
pub const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Null,
    Bool(bool),
    Int(i64),
    Str(String),
    Array(Vec<Value>),
    /// Пары «ключ — значение»; после `decode` ключи уникальны; порядок для вывода задаёт `encode`.
    Object(Vec<(String, Value)>),
}

/// Закрытый перечень причин отказа (ADR-0013 §3а, решение Q5): ровно 16, других нет.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodecErrorKind {
    Empty,
    Bom,
    InvalidUtf8,
    Syntax,
    Literal,
    Comment,
    TrailingComma,
    TrailingData,
    DuplicateKey,
    NumberFormat,
    NumberRange,
    BadEscape,
    LoneSurrogate,
    ControlChar,
    Depth,
    SizeLimit,
}

impl CodecErrorKind {
    /// Устойчивый код причины (идёт в `message_key = core.codec.<код>`).
    pub const fn code(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Bom => "bom",
            Self::InvalidUtf8 => "invalid_utf8",
            Self::Syntax => "syntax",
            Self::Literal => "literal",
            Self::Comment => "comment",
            Self::TrailingComma => "trailing_comma",
            Self::TrailingData => "trailing_data",
            Self::DuplicateKey => "duplicate_key",
            Self::NumberFormat => "number_format",
            Self::NumberRange => "number_range",
            Self::BadEscape => "bad_escape",
            Self::LoneSurrogate => "lone_surrogate",
            Self::ControlChar => "control_char",
            Self::Depth => "depth",
            Self::SizeLimit => "size_limit",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodecError {
    pub kind: CodecErrorKind,
    /// Смещение в байтах от начала входа, где замечена ошибка.
    pub offset: usize,
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at byte {}", self.kind.code(), self.offset)
    }
}

impl std::error::Error for CodecError {}

/// Разбор значения. `max_len` — лимит размера входа в байтах.
///
/// Порядок проверок (ADR-0013 §3а, Q6): размер → пустой вход → UTF-8 всего входа → BOM → один проход слева направо,
/// побеждает первая по позиции ошибка.
pub fn decode(input: &[u8], max_len: usize) -> Result<Value, CodecError> {
    let err = |kind, offset| CodecError { kind, offset };
    if input.len() > max_len {
        return Err(err(CodecErrorKind::SizeLimit, 0));
    }
    if input
        .iter()
        .all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'))
    {
        return Err(err(CodecErrorKind::Empty, 0));
    }
    let text = match std::str::from_utf8(input) {
        Ok(text) => text,
        Err(e) => return Err(err(CodecErrorKind::InvalidUtf8, e.valid_up_to())),
    };
    if input.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(err(CodecErrorKind::Bom, 0));
    }
    let mut parser = Parser {
        bytes: text.as_bytes(),
        text,
        pos: 0,
        tokens: 0,
    };
    parser.skip_ws();
    let value = parser.value(0)?;
    parser.skip_ws();
    if parser.bytes.get(parser.pos) == Some(&b'/') {
        return parser.fail(CodecErrorKind::Comment);
    }
    if parser.pos != parser.bytes.len() {
        return Err(err(CodecErrorKind::TrailingData, parser.pos));
    }
    Ok(value)
}

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    pos: usize,
    tokens: usize,
}

impl Parser<'_> {
    fn fail<T>(&self, kind: CodecErrorKind) -> Result<T, CodecError> {
        Err(CodecError {
            kind,
            offset: self.pos,
        })
    }

    fn skip_ws(&mut self) {
        while matches!(self.bytes.get(self.pos), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    /// Недопустимый байт на месте токена: `/` — комментарий, остальное — синтаксис; конец входа — синтаксис.
    fn unexpected<T>(&self) -> Result<T, CodecError> {
        match self.bytes.get(self.pos) {
            Some(b'/') => self.fail(CodecErrorKind::Comment),
            _ => self.fail(CodecErrorKind::Syntax),
        }
    }

    fn token(&mut self) -> Result<(), CodecError> {
        self.tokens += 1;
        if self.tokens > 1_000_000 {
            return self.fail(CodecErrorKind::SizeLimit);
        }
        Ok(())
    }

    fn value(&mut self, depth: usize) -> Result<Value, CodecError> {
        let Some(&first) = self.bytes.get(self.pos) else {
            return self.fail(CodecErrorKind::Syntax);
        };
        match first {
            b'{' | b'[' if depth >= MAX_DEPTH => return self.fail(CodecErrorKind::Depth),
            b',' => return self.fail(CodecErrorKind::TrailingComma),
            b'{' | b'[' | b'"' | b'-' | b'+' | b'.' => (),
            c if c.is_ascii_alphanumeric() => (),
            _ => return self.unexpected(),
        }
        self.token()?;
        match first {
            b'{' => self.object(depth + 1),
            b'[' => self.array(depth + 1),
            b'"' => Ok(Value::Str(self.string()?)),
            b'-' | b'0'..=b'9' => self.number(),
            b't' => self.literal(b"true", Value::Bool(true)),
            b'f' => self.literal(b"false", Value::Bool(false)),
            b'n' => self.literal(b"null", Value::Null),
            b'+' | b'.' => self.fail(CodecErrorKind::NumberFormat),
            _ => self.fail(CodecErrorKind::Literal),
        }
    }

    fn literal(&mut self, word: &[u8], value: Value) -> Result<Value, CodecError> {
        if self.bytes[self.pos..].starts_with(word)
            && !self
                .bytes
                .get(self.pos + word.len())
                .is_some_and(u8::is_ascii_alphabetic)
        {
            self.pos += word.len();
            Ok(value)
        } else {
            self.fail(CodecErrorKind::Literal)
        }
    }

    fn number(&mut self) -> Result<Value, CodecError> {
        let start = self.pos;
        let error = |kind| CodecError {
            kind,
            offset: start,
        };
        let negative = self.bytes[self.pos] == b'-';
        if negative {
            self.pos += 1;
        }
        let digits = self.pos;
        match self.bytes.get(self.pos) {
            Some(b'0') => {
                self.pos += 1;
                if matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                    return Err(error(CodecErrorKind::NumberFormat)); // ведущий ноль
                }
            }
            Some(b'1'..=b'9') => {
                while matches!(self.bytes.get(self.pos), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            Some(c) if c.is_ascii_alphabetic() => return Err(error(CodecErrorKind::Literal)),
            _ => return Err(error(CodecErrorKind::NumberFormat)),
        }
        if matches!(self.bytes.get(self.pos), Some(b'.' | b'e' | b'E')) {
            return Err(error(CodecErrorKind::NumberFormat)); // дробь и порядок вне грамматики
        }
        let mut magnitude: i64 = 0;
        for &b in &self.bytes[digits..self.pos] {
            magnitude = magnitude
                .saturating_mul(10)
                .saturating_add(i64::from(b - b'0'));
            if magnitude > MAX_SAFE_INT {
                return Err(error(CodecErrorKind::NumberRange));
            }
        }
        if negative && magnitude == 0 {
            return Err(error(CodecErrorKind::NumberFormat)); // «-0»
        }
        Ok(Value::Int(if negative { -magnitude } else { magnitude }))
    }

    fn hex4(&mut self, error: CodecError) -> Result<u32, CodecError> {
        let mut unit = 0u32;
        for _ in 0..4 {
            let digit = match self.bytes.get(self.pos) {
                Some(&b @ b'0'..=b'9') => u32::from(b - b'0'),
                Some(&b @ b'a'..=b'f') => u32::from(b - b'a') + 10,
                Some(&b @ b'A'..=b'F') => u32::from(b - b'A') + 10,
                _ => return Err(error),
            };
            unit = unit * 16 + digit;
            self.pos += 1;
        }
        Ok(unit)
    }

    /// `\uXXXX` после `\u`: одиночный суррогат — ошибка, пара собирается в один скаляр.
    fn unicode_escape(&mut self, esc_at: usize) -> Result<char, CodecError> {
        let lone = CodecError {
            kind: CodecErrorKind::LoneSurrogate,
            offset: esc_at,
        };
        let unit = self.hex4(CodecError {
            kind: CodecErrorKind::BadEscape,
            offset: esc_at,
        })?;
        let scalar = if (0xD800..0xDC00).contains(&unit) {
            if !self.bytes[self.pos..].starts_with(b"\\u") {
                return Err(lone);
            }
            self.pos += 2;
            let low = self.hex4(lone)?;
            if !(0xDC00..0xE000).contains(&low) {
                return Err(lone);
            }
            0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)
        } else if (0xDC00..0xE000).contains(&unit) {
            return Err(lone);
        } else {
            unit
        };
        // Скаляр заведомо допустим: суррогаты отсеяны выше.
        Ok(char::from_u32(scalar).unwrap_or('\u{fffd}'))
    }

    fn string(&mut self) -> Result<String, CodecError> {
        self.pos += 1; // открывающая кавычка
        let mut out = String::new();
        loop {
            let run = self.pos;
            // Прямой участок без экранирования копируется целиком (границы — ASCII, UTF-8 не режется).
            while let Some(&b) = self.bytes.get(self.pos) {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.pos += 1;
            }
            out.push_str(&self.text[run..self.pos]);
            match self.bytes.get(self.pos) {
                None => return self.fail(CodecErrorKind::Syntax),
                Some(b'"') => {
                    self.pos += 1;
                    return Ok(out);
                }
                Some(&b) if b < 0x20 => return self.fail(CodecErrorKind::ControlChar),
                Some(_) => {
                    self.pos += 1; // обратная косая
                    let esc_at = self.pos - 1;
                    let Some(&e) = self.bytes.get(self.pos) else {
                        return Err(CodecError {
                            kind: CodecErrorKind::BadEscape,
                            offset: esc_at,
                        });
                    };
                    self.pos += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => out.push(self.unicode_escape(esc_at)?),
                        _ => {
                            return Err(CodecError {
                                kind: CodecErrorKind::BadEscape,
                                offset: esc_at,
                            });
                        }
                    }
                }
            }
        }
    }

    /// Запятая или закрывающая скобка после элемента. `Ok(true)` — контейнер закончен.
    fn after_item(&mut self, close: u8) -> Result<bool, CodecError> {
        self.skip_ws();
        match self.bytes.get(self.pos) {
            Some(b',') => {
                let comma = self.pos;
                self.pos += 1;
                self.skip_ws();
                if self.bytes.get(self.pos) == Some(&close) {
                    return Err(CodecError {
                        kind: CodecErrorKind::TrailingComma,
                        offset: comma,
                    });
                }
                Ok(false)
            }
            Some(&c) if c == close => {
                self.pos += 1;
                Ok(true)
            }
            _ => self.unexpected(),
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, CodecError> {
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b']') {
            self.pos += 1;
            return Ok(Value::Array(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value(depth)?);
            if self.after_item(b']')? {
                return Ok(Value::Array(items));
            }
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, CodecError> {
        self.pos += 1;
        let mut pairs: Vec<(String, Value)> = Vec::new();
        let mut seen: Option<HashSet<String>> = None;
        self.skip_ws();
        if self.bytes.get(self.pos) == Some(&b'}') {
            self.pos += 1;
            return Ok(Value::Object(pairs));
        }
        loop {
            self.skip_ws();
            if self.bytes.get(self.pos) == Some(&b',') {
                return self.fail(CodecErrorKind::TrailingComma);
            }
            if self.bytes.get(self.pos) != Some(&b'"') {
                return self.unexpected();
            }
            self.token()?;
            let key_at = self.pos;
            let key = self.string()?;
            // Повторный ключ замечается в момент чтения ключа (Q6), до значения.
            // Малые объекты — линейный поиск, большие — множество: разбор остаётся O(n).
            let duplicate = match seen.as_mut() {
                Some(set) => !set.insert(key.clone()),
                None => pairs.iter().any(|(k, _)| *k == key),
            };
            if duplicate {
                return Err(CodecError {
                    kind: CodecErrorKind::DuplicateKey,
                    offset: key_at,
                });
            }
            self.skip_ws();
            if self.bytes.get(self.pos) != Some(&b':') {
                return self.unexpected();
            }
            self.pos += 1;
            self.skip_ws();
            let value = self.value(depth)?;
            pairs.push((key, value));
            if seen.is_none() && pairs.len() > SEEN_THRESHOLD {
                seen = Some(pairs.iter().map(|(k, _)| k.clone()).collect());
            }
            if self.after_item(b'}')? {
                return Ok(Value::Object(pairs));
            }
        }
    }
}

/// Канонический вывод (JCS) с проверкой грамматики (ADR-0013 §3а, Q9): целое вне ±(2^53−1) → `number_range`,
/// вложенность больше 64 → `depth`, итог больше `max_len` → `size_limit`. Вывод невозможен — буфера нет.
pub fn encode(value: &Value, max_len: usize) -> Result<Vec<u8>, CodecError> {
    let mut out = Vec::new();
    write(value, 1, &mut out, max_len)?;
    Ok(out)
}

fn out_error(kind: CodecErrorKind, out: &[u8]) -> CodecError {
    CodecError {
        kind,
        offset: if kind == CodecErrorKind::SizeLimit {
            0
        } else {
            out.len()
        },
    }
}

fn write(value: &Value, depth: usize, out: &mut Vec<u8>, max_len: usize) -> Result<(), CodecError> {
    if out.len() > max_len {
        return Err(out_error(CodecErrorKind::SizeLimit, out));
    }
    match value {
        Value::Null => out.extend_from_slice(b"null"),
        Value::Bool(true) => out.extend_from_slice(b"true"),
        Value::Bool(false) => out.extend_from_slice(b"false"),
        Value::Int(n) if n.unsigned_abs() > MAX_SAFE_INT.unsigned_abs() => {
            return Err(out_error(CodecErrorKind::NumberRange, out));
        }
        Value::Int(n) => out.extend_from_slice(n.to_string().as_bytes()),
        Value::Str(s) => write_string(s, out),
        Value::Array(items) => {
            if depth > MAX_DEPTH {
                return Err(out_error(CodecErrorKind::Depth, out));
            }
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                write(item, depth + 1, out, max_len)?;
            }
            out.push(b']');
        }
        Value::Object(pairs) => {
            if depth > MAX_DEPTH {
                return Err(out_error(CodecErrorKind::Depth, out));
            }
            let mut order: Vec<&(String, Value)> = pairs.iter().collect();
            // Порядок ключей — по кодовым единицам UTF-16 (RFC 8785 §3.2.3), не по байтам UTF-8.
            order.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            out.push(b'{');
            for (i, (key, item)) in order.into_iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                write_string(key, out);
                out.push(b':');
                write(item, depth + 1, out, max_len)?;
            }
            out.push(b'}');
        }
    }
    if out.len() > max_len {
        return Err(out_error(CodecErrorKind::SizeLimit, out));
    }
    Ok(())
}

fn write_string(s: &str, out: &mut Vec<u8>) {
    out.push(b'"');
    let mut buf = [0u8; 4];
    for c in s.chars() {
        match c {
            '"' => out.extend_from_slice(b"\\\""),
            '\\' => out.extend_from_slice(b"\\\\"),
            '\u{8}' => out.extend_from_slice(b"\\b"),
            '\u{c}' => out.extend_from_slice(b"\\f"),
            '\n' => out.extend_from_slice(b"\\n"),
            '\r' => out.extend_from_slice(b"\\r"),
            '\t' => out.extend_from_slice(b"\\t"),
            c if (c as u32) < 0x20 => {
                out.extend_from_slice(format!("\\u{:04x}", c as u32).as_bytes())
            }
            c => out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes()),
        }
    }
    out.push(b'"');
}
