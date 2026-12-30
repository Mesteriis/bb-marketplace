use super::{Estimate, Model};

pub fn rank(sorted: &[u64], percent: usize) -> Option<u64> {
    read_rank(sorted.len(), percent, |i| sorted.get(i).copied())
}
fn read_rank(len: usize, percent: usize, read: impl FnOnce(usize) -> Option<u64>) -> Option<u64> {
    if len == 0 {
        return None;
    }
    let n = len.checked_mul(percent)?.div_ceil(100);
    read(n.saturating_sub(1))
}

pub struct Sample<'a> {
    pub id: &'a str,
    pub work_type: Option<&'a str>,
    pub bucket: Option<u64>,
    pub active: Option<u64>,
    pub state: &'a str,
}
#[derive(Default)]
pub struct Group<'a> {
    pub source: &'static str,
    pub n: usize,
    pub censored: usize,
    pub approved: bool,
    pub points: Vec<(u64, &'a str, u64)>,
}
pub fn select<'a>(
    estimate: Option<Estimate<'a>>,
    samples: &[Sample<'a>],
    approved: impl Fn(Option<u64>, &str) -> bool,
) -> Group<'a> {
    let Some(e) = estimate else {
        return Group::default();
    };
    let Some(kind) = e.work_type else {
        return Group::default();
    };
    for (bucket, min, source) in [
        (Some(e.bucket()), 5, "history_exact"),
        (None, 8, "history_type"),
    ] {
        let mut points = vec![];
        let mut censored = 0;
        for s in samples
            .iter()
            .filter(|s| s.work_type == Some(kind) && (bucket.is_none() || s.bucket == bucket))
        {
            match (s.state, s.active) {
                ("complete", Some(ms)) => points.push((ms, s.id, 1)),
                ("censored", _) => censored += 1,
                _ => {}
            }
        }
        if points.len() >= min {
            return Group {
                source,
                n: points.len(),
                censored,
                approved: approved(bucket, kind),
                points,
            };
        }
    }
    Group::default()
}
impl<'a> Group<'a> {
    pub fn model(self) -> Model<'a> {
        Model::Discrete(self.points)
    }
}

/// SHA-256 (FIPS 180-4) окна JCS. В автономном wasm нет хостового digest.
pub fn window_hash(mut bytes: Vec<u8>) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bits = (bytes.len() as u64) * 8;
    bytes.push(128);
    while bytes.len() % 64 != 56 {
        bytes.push(0)
    }
    bytes.extend(bits.to_be_bytes());
    for block in bytes.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (i, p) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes([p[0], p[1], p[2], p[3]])
        }
        for i in 16..64 {
            let x = w[i - 15];
            let y = w[i - 2];
            let s0 = x.rotate_right(7) ^ x.rotate_right(18) ^ (x >> 3);
            let s1 = y.rotate_right(17) ^ y.rotate_right(19) ^ (y >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let t = h
                .wrapping_add(s1)
                .wrapping_add((e & f) ^ (!e & g))
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let u = s0.wrapping_add((a & b) ^ (a & c) ^ (b & c));
            [a, b, c, d, e, f, g, h] = [t.wrapping_add(u), a, b, c, d.wrapping_add(t), e, f, g];
        }
        for (s, x) in state.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *s = s.wrapping_add(x)
        }
    }
    state.map(|x| format!("{x:08x}")).join("")
}

#[cfg(test)]
mod tests {
    #[test]
    fn empty_rank_never_reads_an_element() {
        let mut reads = 0;
        let result = super::read_rank(0, 90, |_| {
            reads += 1;
            None
        });
        assert_eq!(reads, 0);
        assert_eq!(result, None);
    }
}
