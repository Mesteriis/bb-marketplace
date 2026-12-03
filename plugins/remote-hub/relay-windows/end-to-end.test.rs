use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

use crate::relay_host::{Relay, RelayState};
use crate::relay_wire::{decode, Frame};
use crate::session::{Session, SessionEvent};

#[test]
fn both_sides_forward_tcp_and_close_it_when_the_session_is_revoked() {
    let service = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    service.set_nonblocking(true).unwrap();
    let service_port = service.local_addr().unwrap().port().try_into().unwrap();
    let now = Instant::now();
    let mut host = Relay::default();
    host.on_frame(Frame::Hello, now);
    assert!(host.ready());

    let mut windows = Session::default();
    let mut replies = Vec::new();
    for frame in host.enable(service_port, now) {
        windows
            .on_frame(decode(&frame).unwrap(), &mut replies)
            .unwrap();
    }
    let Ok(Frame::Listening(port)) = decode(&replies.pop().unwrap()) else {
        panic!("no port")
    };
    host.on_frame(Frame::Listening(port), now);
    let address = (Ipv4Addr::LOCALHOST, port.get());
    let mut windows_app = TcpStream::connect(address).unwrap();
    windows_app
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();

    let mut local_service = until(|| {
        pump(&mut host, &mut windows);
        service.accept().ok().map(|(socket, _)| socket)
    });
    local_service
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    local_service.set_nonblocking(true).unwrap();
    windows_app.write_all(b"request").unwrap();
    let mut request = Vec::new();
    until(|| {
        pump(&mut host, &mut windows);
        request.extend(read_available(&mut local_service));
        (request.len() == 7).then_some(())
    });
    assert_eq!(request, b"request");

    local_service.write_all(b"response").unwrap();
    windows_app.set_nonblocking(true).unwrap();
    let mut response = Vec::new();
    until(|| {
        pump(&mut host, &mut windows);
        response.extend(read_available(&mut windows_app));
        (response.len() == 8).then_some(())
    });
    assert_eq!(response, b"response");

    let stop = host.stop(RelayState::Off);
    assert_eq!(
        windows
            .on_frame(decode(&stop[0]).unwrap(), &mut replies)
            .unwrap(),
        SessionEvent::Stop
    );
    assert!(TcpStream::connect(address).is_err());
    until(|| matches!(windows_app.read(&mut [0]), Ok(0)).then_some(()));
    until(|| matches!(local_service.read(&mut [0]), Ok(0)).then_some(()));
}

fn pump(host: &mut Relay, windows: &mut Session) {
    let mut incoming = Vec::new();
    windows.poll(&mut incoming).unwrap();
    let now = Instant::now();
    let mut outgoing = Vec::new();
    for frame in incoming {
        outgoing.extend(host.on_frame(decode(&frame).unwrap(), now));
    }
    outgoing.extend(host.poll(now));
    for frame in outgoing {
        let mut reply = Vec::new();
        windows
            .on_frame(decode(&frame).unwrap(), &mut reply)
            .unwrap();
        for frame in reply {
            assert!(host.on_frame(decode(&frame).unwrap(), now).is_empty());
        }
    }
}

fn read_available(socket: &mut TcpStream) -> Vec<u8> {
    let mut bytes = [0; 32];
    match socket.read(&mut bytes) {
        Ok(n) => bytes[..n].to_vec(),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Vec::new(),
        Err(error) => panic!("{error}"),
    }
}

fn until<T>(mut state: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if let Some(value) = state() {
            return value;
        }
        assert!(Instant::now() < deadline);
        std::thread::yield_now();
    }
}
