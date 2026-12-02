use std::net::{Ipv4Addr, TcpListener};
use std::num::NonZeroU32;
use std::time::{Duration, Instant};

use super::super::relay_wire::{decode, Frame};
use super::{Relay, RelayState};

#[test]
fn remote_open_has_no_destination_until_the_owner_enables_the_relay() {
    let service = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    service.set_nonblocking(true).unwrap();
    let port = service.local_addr().unwrap().port().try_into().unwrap();
    let stream = NonZeroU32::new(1).unwrap();
    let mut relay = Relay::default();
    let now = Instant::now();

    assert!(relay.on_frame(Frame::Hello, now).is_empty());
    assert!(relay.on_frame(Frame::Open(stream), now).is_empty());
    assert_eq!(
        service.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert_eq!(decode(&relay.enable(port, now)[0]), Ok(Frame::Enable));
    assert!(relay.on_frame(Frame::Open(stream), now).is_empty());

    relay.on_frame(Frame::Listening(5150.try_into().unwrap()), now);
    assert_eq!(relay.state(), RelayState::Listening(5150));
    assert_eq!(
        decode(&relay.on_frame(Frame::Open(stream), now)[0]),
        Ok(Frame::Opened(stream))
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    while service.accept().is_err() {
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
}

#[test]
fn heartbeat_expiry_revokes_permission_and_closes_the_relay() {
    let mut relay = Relay::default();
    let now = Instant::now();
    relay.on_frame(Frame::Hello, now);
    relay.enable(8080.try_into().unwrap(), now);
    relay.on_frame(Frame::Listening(5150.try_into().unwrap()), now);
    let expired = relay.poll(now + Duration::from_secs(8));
    assert_eq!(decode(&expired[0]), Ok(Frame::Stop));
    assert_eq!(relay.state(), RelayState::TimedOut);
    assert!(relay.on_frame(Frame::Open(NonZeroU32::MIN), now).is_empty());
}
