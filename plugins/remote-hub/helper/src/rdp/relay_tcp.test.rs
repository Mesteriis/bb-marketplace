use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::num::NonZeroU32;
use std::time::{Duration, Instant};

use super::super::relay_wire::{decode, Frame};
use super::Streams;

fn stream_pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    (client, listener.accept().unwrap().0)
}

#[test]
fn forwarding_isolated_streams_and_shutdown_close_real_sockets() {
    let id = NonZeroU32::new(1).unwrap();
    let other = NonZeroU32::new(2).unwrap();
    let (mut client, socket) = stream_pair();
    let (mut second, peer) = stream_pair();
    let mut streams = Streams::default();
    assert!(streams.attach(id, socket).unwrap());
    assert!(streams.attach(other, peer).unwrap());
    assert!(streams.receive(Frame::Data(id, b"one")));
    assert!(streams.receive(Frame::Data(other, b"two")));
    streams.poll();
    let mut received = [0; 3];
    client.read_exact(&mut received).unwrap();
    assert_eq!(&received, b"one");
    second.read_exact(&mut received).unwrap();
    assert_eq!(&received, b"two");

    second.write_all(b"reply").unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if streams
            .poll()
            .iter()
            .any(|frame| decode(frame) == Ok(Frame::Data(other, b"reply")))
        {
            break;
        }
        assert!(Instant::now() < deadline);
    }
    drop(streams);
    assert_eq!(client.read(&mut received).unwrap(), 0);
    assert_eq!(second.read(&mut received).unwrap(), 0);
}

#[test]
fn loopback_listener_never_binds_an_external_interface() {
    let listener = super::listen().unwrap();
    assert!(
        matches!(listener.local_addr().unwrap(), SocketAddr::V4(addr)
        if *addr.ip() == Ipv4Addr::LOCALHOST && addr.port() != 0)
    );
}

#[test]
fn peer_half_close_flushes_data_and_preserves_return_path() {
    let id = NonZeroU32::new(1).unwrap();
    let (mut client, socket) = stream_pair();
    let mut streams = Streams::default();
    streams.attach(id, socket).unwrap();
    assert!(streams.receive(Frame::Data(id, b"request")));
    assert!(streams.receive(Frame::Fin(id)));
    streams.poll();
    let mut received = Vec::new();
    client.read_to_end(&mut received).unwrap();
    assert_eq!(received, b"request");
    client.write_all(b"response").unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while !streams
        .poll()
        .iter()
        .any(|frame| decode(frame) == Ok(Frame::Data(id, b"response")))
    {
        assert!(Instant::now() < deadline);
    }
}

#[test]
fn overflowing_one_stream_does_not_stop_another() {
    let bad = NonZeroU32::new(1).unwrap();
    let good = NonZeroU32::new(2).unwrap();
    let (_slow, socket) = stream_pair();
    let (mut second, peer) = stream_pair();
    let mut streams = Streams::default();
    streams.attach(bad, socket).unwrap();
    streams.attach(good, peer).unwrap();
    for _ in 0..65 {
        assert!(streams.receive(Frame::Data(bad, &[42; 1018])));
    }
    assert!(streams.receive(Frame::Data(good, b"ok")));
    assert!(streams
        .poll()
        .iter()
        .any(|frame| decode(frame) == Ok(Frame::Close(bad))));
    let mut received = [0; 2];
    second.read_exact(&mut received).unwrap();
    assert_eq!(&received, b"ok");
    assert!(!streams.contains(bad));
    assert!(streams.contains(good));
}
