//! Детерминированный фаз кодека (ADR-0013 §3а (б)): 100 000 входов, зёрна 1…1000, без паники.
use imperium_bridge::codec::{decode, encode};
use imperium_bridge::dispatch::handle;

struct XorShift(u64);
impl XorShift {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

const SEEDS: &[&[u8]] = &[
    br#"{"abi":1,"schema":1,"op":"core_info","payload":{}}"#,
    br#"{"abi":1,"schema":1,"op":"echo","payload":{"id":"9007199254740993","ts":"-5","n":7,"s":"\u00e9\ud83d\ude00","a":[1,2,{"b":null}],"t":true}}"#,
    br#"[[[[[[[[1,2,3]]]]]]]]"#,
    br#"{"k":"\\\"\/\b\f\n\r\t","z":-9007199254740991}"#,
];
const TOKENS: &[&[u8]] = &[
    b"{",
    b"}",
    b"[",
    b"]",
    b",",
    b":",
    b"\"",
    b"\\",
    b"\\u",
    b"\\ud800",
    b"1e3",
    b"-0",
    b"01",
    b"null",
    b"tru",
    b"\xff",
    b"\xef\xbb\xbf",
    b"\x00",
    b" ",
];

fn mutate(rng: &mut XorShift, base: &[u8]) -> Vec<u8> {
    let mut v = base.to_vec();
    for _ in 0..1 + rng.below(4) {
        match rng.below(6) {
            0 if !v.is_empty() => {
                let cut = rng.below(v.len());
                v.truncate(cut);
            }
            1 => {
                let at = rng.below(v.len() + 1);
                v.insert(at, rng.next() as u8);
            }
            2 if !v.is_empty() => {
                let at = rng.below(v.len());
                v.remove(at);
            }
            3 if !v.is_empty() => {
                let at = rng.below(v.len());
                v[at] = TOKENS[rng.below(TOKENS.len())][0];
            }
            4 => {
                let at = rng.below(v.len() + 1);
                let tok = TOKENS[rng.below(TOKENS.len())];
                v.splice(at..at, tok.iter().copied());
            }
            _ if !v.is_empty() => {
                let at = rng.below(v.len());
                v[at] ^= 1 << rng.below(8);
            }
            _ => {}
        }
    }
    v
}

#[test]
fn hundred_thousand_mutated_inputs_never_panic() {
    let mut accepted = 0usize;
    let mut total = 0usize;
    for seed in 1..=1000u64 {
        let mut rng = XorShift(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        for i in 0..100 {
            let input = mutate(&mut rng, SEEDS[(seed as usize + i) % SEEDS.len()]);
            total += 1;
            if let Ok(value) = decode(&input, 1 << 20) {
                accepted += 1;
                // Принятое значение выводится канонически и разбирается обратно в то же значение.
                let out = encode(&value, 1 << 20).expect("принятое значение кодируется");
                assert_eq!(
                    encode(
                        &decode(&out, 1 << 20).expect("канонический вывод разбирается"),
                        1 << 20
                    )
                    .unwrap(),
                    out,
                    "seed {seed} i {i}"
                );
            }
            // Диспетчер тоже не паникует и всегда отвечает конвертом.
            let response = handle(&input, 1 << 20).expect("вход ниже лимита");
            assert!(
                decode(&response, 1 << 20).is_ok(),
                "ответ — всегда корректный JSON (seed {seed} i {i})"
            );
        }
    }
    assert_eq!(total, 100_000);
    assert!(
        accepted > 1_000 && accepted < total,
        "фаз должен давать и принятые, и отвергнутые входы: {accepted}"
    );
}

#[test]
fn random_bytes_never_panic() {
    let mut rng = XorShift(0xDEAD_BEEF);
    for _ in 0..20_000 {
        let len = rng.below(64);
        let bytes: Vec<u8> = (0..len).map(|_| rng.next() as u8).collect();
        let _ = decode(&bytes, 1 << 20);
        let _ = handle(&bytes, 1 << 20);
    }
}
