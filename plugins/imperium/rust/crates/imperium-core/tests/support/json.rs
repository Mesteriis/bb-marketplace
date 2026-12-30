//! Минимальный разбор JSON для фикстур (в ядре нет внешних зависимостей).
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Num(i64),
    Str(String),
    Arr(Vec<Json>),
    Obj(BTreeMap<String, Json>),
}

impl Json {
    pub fn get(&self, key: &str) -> &Json {
        match self {
            Json::Obj(m) => m.get(key).unwrap_or_else(|| panic!("нет ключа {key}")),
            other => panic!("не объект: {other:?}"),
        }
    }
    pub fn str(&self) -> &str {
        match self {
            Json::Str(s) => s,
            other => panic!("не строка: {other:?}"),
        }
    }
    pub fn num(&self) -> i64 {
        match self {
            Json::Num(n) => *n,
            other => panic!("не число: {other:?}"),
        }
    }
    pub fn opt(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(m) => m.get(key),
            other => panic!("не объект: {other:?}"),
        }
    }
    pub fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }
    pub fn arr(&self) -> &[Json] {
        match self {
            Json::Arr(a) => a,
            other => panic!("не массив: {other:?}"),
        }
    }
}

pub fn parse(text: &str) -> Json {
    let chars: Vec<char> = text.chars().collect();
    let mut p = Parser { c: &chars, i: 0 };
    let v = p.value();
    p.ws();
    assert_eq!(p.i, chars.len(), "хвост после JSON");
    v
}

struct Parser<'a> {
    c: &'a [char],
    i: usize,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.c.len() && self.c[self.i].is_whitespace() {
            self.i += 1;
        }
    }
    fn eat(&mut self, ch: char) {
        self.ws();
        assert_eq!(
            self.c.get(self.i),
            Some(&ch),
            "ожидалось {ch} на {}",
            self.i
        );
        self.i += 1;
    }
    fn lit(&mut self, word: &str) {
        for ch in word.chars() {
            assert_eq!(self.c.get(self.i), Some(&ch), "литерал {word}");
            self.i += 1;
        }
    }
    fn value(&mut self) -> Json {
        self.ws();
        match self.c.get(self.i).copied() {
            Some('{') => {
                self.i += 1;
                let mut m = BTreeMap::new();
                self.ws();
                if self.c[self.i] == '}' {
                    self.i += 1;
                    return Json::Obj(m);
                }
                loop {
                    self.ws();
                    let k = self.string();
                    self.eat(':');
                    let v = self.value();
                    assert!(m.insert(k, v).is_none(), "повтор ключа");
                    self.ws();
                    match self.c[self.i] {
                        ',' => self.i += 1,
                        '}' => {
                            self.i += 1;
                            return Json::Obj(m);
                        }
                        other => panic!("неожиданный {other}"),
                    }
                }
            }
            Some('[') => {
                self.i += 1;
                let mut a = Vec::new();
                self.ws();
                if self.c[self.i] == ']' {
                    self.i += 1;
                    return Json::Arr(a);
                }
                loop {
                    a.push(self.value());
                    self.ws();
                    match self.c[self.i] {
                        ',' => self.i += 1,
                        ']' => {
                            self.i += 1;
                            return Json::Arr(a);
                        }
                        other => panic!("неожиданный {other}"),
                    }
                }
            }
            Some('"') => Json::Str(self.string()),
            Some('t') => {
                self.lit("true");
                Json::Bool(true)
            }
            Some('f') => {
                self.lit("false");
                Json::Bool(false)
            }
            Some('n') => {
                self.lit("null");
                Json::Null
            }
            Some(c) if c == '-' || c.is_ascii_digit() => {
                let start = self.i;
                self.i += 1;
                while self.i < self.c.len() && self.c[self.i].is_ascii_digit() {
                    self.i += 1;
                }
                let text: String = self.c[start..self.i].iter().collect();
                Json::Num(
                    text.parse()
                        .expect("целое число (дробные не поддерживаются)"),
                )
            }
            other => panic!("неподдерживаемое значение {other:?}"),
        }
    }
    fn hex4(&mut self) -> u32 {
        let s: String = self.c[self.i..self.i + 4].iter().collect();
        self.i += 4;
        u32::from_str_radix(&s, 16).expect("hex")
    }
    fn string(&mut self) -> String {
        assert_eq!(self.c.get(self.i), Some(&'"'));
        self.i += 1;
        let mut out = String::new();
        loop {
            let ch = self.c[self.i];
            self.i += 1;
            match ch {
                '"' => return out,
                '\\' => {
                    let e = self.c[self.i];
                    self.i += 1;
                    match e {
                        '"' => out.push('"'),
                        '\\' => out.push('\\'),
                        '/' => out.push('/'),
                        'n' => out.push('\n'),
                        't' => out.push('\t'),
                        'r' => out.push('\r'),
                        'b' => out.push('\u{8}'),
                        'f' => out.push('\u{c}'),
                        'u' => {
                            let mut u = self.hex4();
                            if (0xD800..0xDC00).contains(&u) {
                                assert_eq!(&self.c[self.i..self.i + 2], &['\\', 'u']);
                                self.i += 2;
                                let lo = self.hex4();
                                u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00);
                            }
                            out.push(char::from_u32(u).expect("scalar"));
                        }
                        other => panic!("escape {other}"),
                    }
                }
                c => out.push(c),
            }
        }
    }
}
