use std::{fs::File, io::Write, os::fd::FromRawFd, thread};

fn main() {
    // SAFETY: the test host passes fd 3 to this process, which owns it.
    let mut protocol = unsafe { File::from_raw_fd(3) };
    protocol.write_all(b"garbage").unwrap();
    // Only the host can end the process after it observes the bad frame.
    loop {
        thread::park();
    }
}
