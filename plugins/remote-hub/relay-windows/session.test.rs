use std::io::Read;
use std::net::{Ipv4Addr, TcpStream};
use std::time::{Duration, Instant};

use super::{Session, SessionEvent};
use crate::relay_wire::{decode, Frame};

#[test]
fn enable_reports_the_actual_port_and_stop_closes_the_listener() {
    let mut session = Session::default();
    let mut outgoing = Vec::new();
    assert_eq!(
        session.on_frame(Frame::Enable, &mut outgoing).unwrap(),
        SessionEvent::Continue
    );
    let Ok(Frame::Listening(port)) = decode(&outgoing[0]) else {
        panic!("missing listener port")
    };
    let address = (Ipv4Addr::LOCALHOST, port.get());
    let mut client = TcpStream::connect(address).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    outgoing.clear();
    let deadline = Instant::now() + Duration::from_secs(2);
    while outgoing.is_empty() {
        session.poll(&mut outgoing).unwrap();
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
    assert!(matches!(decode(&outgoing[0]), Ok(Frame::Open(_))));
    assert_eq!(
        session.on_frame(Frame::Stop, &mut outgoing).unwrap(),
        SessionEvent::Stop
    );
    assert!(TcpStream::connect(address).is_err());
    assert_eq!(client.read(&mut [0]).unwrap(), 0);
}

#[test]
fn opening_stream_is_closed_if_laptop_service_rejects_it() {
    let mut session = Session::default();
    let mut outgoing = Vec::new();
    session.on_frame(Frame::Enable, &mut outgoing).unwrap();
    let Ok(Frame::Listening(port)) = decode(&outgoing[0]) else {
        panic!("missing listener port")
    };
    let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port.get())).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    outgoing.clear();
    let deadline = Instant::now() + Duration::from_secs(2);
    while outgoing.is_empty() {
        session.poll(&mut outgoing).unwrap();
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
    let Ok(Frame::Open(id)) = decode(&outgoing[0]) else {
        panic!("missing open request")
    };
    session
        .on_frame(Frame::OpenFailed(id), &mut outgoing)
        .unwrap();
    assert_eq!(client.read(&mut [0]).unwrap(), 0);
}
