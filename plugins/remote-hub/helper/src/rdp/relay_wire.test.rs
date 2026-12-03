use std::num::{NonZeroU16, NonZeroU32};

use super::{decode, encode, Frame};

#[test]
fn data_carries_the_stream_id_and_bytes() {
    let wire = b"\x01\x06\x04\x03\x02\x01abc";
    let frame = Frame::Data(NonZeroU32::new(0x0102_0304).unwrap(), b"abc");
    assert_eq!(decode(wire), Ok(frame));
    assert_eq!(encode(frame).unwrap(), wire);
}

#[test]
fn listening_reports_a_nonzero_windows_loopback_port() {
    let wire = b"\x01\x03\x90\x1f";
    let frame = Frame::Listening(NonZeroU16::new(8080).unwrap());
    assert_eq!(decode(wire), Ok(frame));
    assert_eq!(encode(frame).unwrap(), wire);
    assert!(decode(b"\x01\x03\x00\x00").is_err());
}

#[test]
fn malformed_frames_cannot_select_a_destination_or_stream_zero() {
    for wire in [
        &b""[..],
        b"\x02\x01",
        b"\x01\xff",
        b"\x01\x02\x7f\x00\x00\x01",
        b"\x01\x04\x00\x00\x00\x00",
        b"\x01\x04\x01\x00\x00",
        b"\x01\x06\x01\x00\x00\x00",
    ] {
        assert!(decode(wire).is_err(), "{wire:?}");
    }
}

#[test]
fn data_frame_stays_within_a_windows_channel_chunk() {
    let mut wire = vec![1, 6, 1, 0, 0, 0];
    wire.extend_from_slice(&[42; 1018]);
    assert!(decode(&wire).is_ok());
    wire.push(42);
    assert!(decode(&wire).is_err());
    let frame = Frame::Data(NonZeroU32::MIN, &[42; 1019]);
    assert!(encode(frame).is_err());
}

#[test]
fn control_frames_have_an_exact_length() {
    assert_eq!(decode(b"\x01\x01"), Ok(Frame::Hello));
    assert_eq!(decode(b"\x01\x02"), Ok(Frame::Enable));
    assert_eq!(decode(b"\x01\x09"), Ok(Frame::Ping));
    assert_eq!(decode(b"\x01\x0a"), Ok(Frame::Pong));
    assert!(decode(b"\x01\x09\x00").is_err());
}
