//! SMB FILETIME: 100 ns ticks since 1601-01-01 UTC. Wire form: unix nanoseconds as a decimal string (it exceeds 2^53).
const UNIX_EPOCH_TICKS: i128 = 116_444_736_000_000_000;

/// None for the zero FILETIME ("not set").
pub fn ticks_to_unix_ns(ticks: u64) -> Option<String> {
    if ticks == 0 {
        return None;
    }
    Some((((ticks as i128) - UNIX_EPOCH_TICKS) * 100).to_string())
}

/// Unix nanoseconds (rounded down to 100 ns) to FILETIME ticks; None when the time is before 1601 or past the range.
pub fn unix_ns_to_ticks(ns: i128) -> Option<u64> {
    let ticks = ns.div_euclid(100) + UNIX_EPOCH_TICKS;
    if ticks <= 0 || ticks > u64::MAX as i128 { None } else { Some(ticks as u64) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_epoch_is_116444736000000000_ticks() {
        assert_eq!(ticks_to_unix_ns(116_444_736_000_000_000).as_deref(), Some("0"));
        // 133818609802776324 ticks is 2025-01-20 15:36:20.277632400 UTC = 1737387380277632400 ns.
        assert_eq!(ticks_to_unix_ns(133_818_609_802_776_324).as_deref(), Some("1737387380277632400"));
    }

    #[test]
    fn zero_is_not_set_and_round_trip_keeps_100ns() {
        assert_eq!(ticks_to_unix_ns(0), None);
        assert_eq!(unix_ns_to_ticks(1_737_387_380_277_632_400), Some(133_818_609_802_776_324));
        assert_eq!(unix_ns_to_ticks(1_737_387_380_277_632_499), Some(133_818_609_802_776_324));
        assert_eq!(unix_ns_to_ticks(-12_000_000_000_000_000_000), None);
    }
}
