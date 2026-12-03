use std::ffi::{c_char, c_void, CString};
use std::io;
use std::time::{Duration, Instant};

use crate::relay_wire::CHANNEL_NAME;

type Handle = *mut c_void;
type Open = unsafe extern "C" fn(u32, *const c_char, u32) -> Handle;
type Close = unsafe extern "C" fn(Handle) -> i32;
type Read = unsafe extern "C" fn(Handle, u32, *mut u8, u32, *mut u32) -> i32;
type Write = unsafe extern "C" fn(Handle, *const u8, u32, *mut u32) -> i32;

#[link(name = "dl")]
extern "C" {
    fn dlopen(name: *const c_char, flags: i32) -> Handle;
    fn dlsym(handle: Handle, name: *const c_char) -> Handle;
    fn dlclose(handle: Handle) -> i32;
}

struct Library(Handle);

impl Library {
    fn open() -> io::Result<Self> {
        let multiarch = format!(
            "/usr/lib/{}-linux-gnu/xrdp/libxrdpapi.so.0",
            std::env::consts::ARCH
        );
        for path in [
            "libxrdpapi.so.0",
            &multiarch,
            "/usr/lib64/xrdp/libxrdpapi.so.0",
            "/usr/lib/xrdp/libxrdpapi.so.0",
        ] {
            let path = CString::new(path).expect("fixed library path");
            let handle = unsafe { dlopen(path.as_ptr(), 2) };
            if !handle.is_null() {
                return Ok(Self(handle));
            }
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "libxrdpapi.so.0 could not be loaded from the xrdp installation",
        ))
    }

    fn symbol(&self, name: &'static std::ffi::CStr) -> io::Result<Handle> {
        let address = unsafe { dlsym(self.0, name.as_ptr()) };
        if address.is_null() {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("missing xrdp symbol {}", name.to_string_lossy()),
            ));
        }
        Ok(address)
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        unsafe { dlclose(self.0) };
    }
}

pub struct Channel {
    handle: Handle,
    close: Close,
    read: Read,
    write: Write,
    _library: Library,
}

impl Channel {
    pub fn open() -> io::Result<Self> {
        let library = Library::open()?;
        // These are the C ABI functions declared by xrdpapi.h. The library
        // is held until the channel has been closed.
        let (open, close, read, write) = unsafe {
            (
                std::mem::transmute::<Handle, Open>(library.symbol(c"WTSVirtualChannelOpenEx")?),
                std::mem::transmute::<Handle, Close>(library.symbol(c"WTSVirtualChannelClose")?),
                std::mem::transmute::<Handle, Read>(library.symbol(c"WTSVirtualChannelRead")?),
                std::mem::transmute::<Handle, Write>(library.symbol(c"WTSVirtualChannelWrite")?),
            )
        };
        let name = CString::new(CHANNEL_NAME).expect("fixed channel name");
        let handle = unsafe { open(u32::MAX, name.as_ptr(), 1) };
        if handle.is_null() {
            return Err(io::Error::other(
                "cannot open the dynamic channel in the current xrdp desktop session",
            ));
        }
        Ok(Self {
            handle,
            close,
            read,
            write,
            _library: library,
        })
    }

    pub fn read(&self, buffer: &mut [u8], wait_ms: u32) -> io::Result<usize> {
        let mut read = 0;
        let ok = unsafe {
            (self.read)(
                self.handle,
                wait_ms,
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                &mut read,
            )
        };
        if ok == 0 || read as usize > buffer.len() {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        Ok(read as usize)
    }

    pub fn write(&self, mut bytes: &[u8]) -> io::Result<()> {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !bytes.is_empty() {
            let mut written = 0;
            let ok = unsafe {
                (self.write)(
                    self.handle,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                    &mut written,
                )
            };
            if ok == 0 || written as usize > bytes.len() {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            bytes = &bytes[written as usize..];
            if written == 0 {
                if Instant::now() >= deadline {
                    return Err(io::ErrorKind::TimedOut.into());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        Ok(())
    }
}

impl Drop for Channel {
    fn drop(&mut self) {
        unsafe { (self.close)(self.handle) };
    }
}
