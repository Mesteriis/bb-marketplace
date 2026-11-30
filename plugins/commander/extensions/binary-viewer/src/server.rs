use crate::{
    remote::Remote,
    wire::{self, Frame},
};
use commander_binary_viewer::inspect;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::thread;

const MAX_OPENS: usize = 8;
const MAX_DOCS: usize = 64;
const MAX_BLOCKS: usize = 500;
const WINDOW_BYTES: usize = 768 * 1024;

pub enum Event {
    Frame(Frame),
    Read {
        request: u32,
        offset: u64,
        length: usize,
        reply: SyncSender<io::Result<Vec<u8>>>,
    },
    Opened {
        request: u32,
        result: io::Result<Vec<Value>>,
    },
    End(io::Result<()>),
}

struct Callback {
    id: u32,
    length: usize,
    bytes: Vec<u8>,
    reply: SyncSender<io::Result<Vec<u8>>>,
}

struct Opening {
    handle: String,
    read: Option<Callback>,
}

struct Document {
    id: String,
    blocks: Vec<Value>,
}

impl Document {
    fn window(&self, from: usize, count: usize) -> Value {
        let mut remaining = WINDOW_BYTES;
        let blocks = self
            .blocks
            .iter()
            .skip(from)
            .take(count)
            .take_while(|block| {
                let length = block.to_string().len() + 1;
                if length > remaining {
                    return false;
                }
                remaining -= length;
                true
            })
            .collect::<Vec<_>>();
        json!({"docId": self.id, "total": self.blocks.len(), "blocks": blocks})
    }
}

struct Server<W> {
    output: W,
    events: SyncSender<Event>,
    opens: HashMap<u32, Opening>,
    documents: VecDeque<Document>,
    last_read: u32,
    last_doc: u64,
}

pub fn run() -> io::Result<()> {
    let output = wire::protocol_output()?;
    let (events, queue) = sync_channel(32);
    let input_events = events.clone();
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        let outcome = loop {
            match wire::read(&mut input) {
                Ok(Some(frame)) => {
                    if input_events.send(Event::Frame(frame)).is_err() {
                        return;
                    }
                }
                Ok(None) => break Ok(()),
                Err(error) => break Err(error),
            }
        };
        let _ = input_events.send(Event::End(outcome));
    });
    let mut server = Server {
        output,
        events,
        opens: HashMap::new(),
        documents: VecDeque::new(),
        last_read: 0,
        last_doc: 0,
    };
    let Ok(Event::Frame(Frame::Control(hello))) = queue.recv() else {
        return Err(wire::invalid());
    };
    if hello["type"] != "hello" {
        return Err(wire::invalid());
    }
    server.send(json!({"type": "hello", "api": "1", "kinds": ["viewer"]}))?;
    // API 1 Commander advertises the exact version. On a different host,
    // our hello lets the host report incompatibility before we exit.
    if hello["api"] != "1" {
        return Err(wire::invalid());
    }
    while let Ok(event) = queue.recv() {
        match event {
            Event::End(result) => return result,
            Event::Frame(frame) => server.receive(frame)?,
            Event::Read {
                request,
                offset,
                length,
                reply,
            } => server.read(request, offset, length, reply)?,
            Event::Opened { request, result } => server.opened(request, result)?,
        }
    }
    Ok(())
}

impl<W: Write> Server<W> {
    fn send(&mut self, value: Value) -> io::Result<()> {
        wire::send(&mut self.output, value)
    }

    fn receive(&mut self, frame: Frame) -> io::Result<()> {
        match frame {
            Frame::Control(value) => {
                let id = wire::id(&value["id"])?;
                match value["type"].as_str() {
                    Some("request") => self.request(id, &value),
                    Some("response") => self.read_response(id, &value),
                    Some("cancel") => self.cancel(id),
                    _ => Err(wire::invalid()),
                }
            }
            Frame::Data(id, bytes) => {
                if let Some(read) = self.callback(id)? {
                    if bytes.len() > read.length - read.bytes.len() {
                        return Err(wire::invalid());
                    }
                    read.bytes.extend(bytes);
                }
                Ok(())
            }
        }
    }

    fn request(&mut self, id: u32, value: &Value) -> io::Result<()> {
        let params = &value["params"];
        match value["method"].as_str() {
            Some("viewer.open") => self.open(id, params),
            Some("viewer.window") => {
                let doc = wire::text(&params["docId"])?;
                let from = params["from"].as_u64().ok_or_else(wire::invalid)? as usize;
                let count = params["count"]
                    .as_u64()
                    .filter(|n| (1..=MAX_BLOCKS as u64).contains(n))
                    .ok_or_else(wire::invalid)? as usize;
                let response = self
                    .documents
                    .iter()
                    .find(|item| item.id == doc)
                    .map(|item| wire::success(id, item.window(from, count)))
                    .unwrap_or_else(|| wire::error(id, "not_found", "Документ закрыт"));
                self.send(response)
            }
            Some("viewer.close") => {
                let doc = wire::text(&params["docId"])?;
                self.documents.retain(|item| item.id != doc);
                self.send(wire::success(id, json!({})))
            }
            _ => Err(wire::invalid()),
        }
    }

    fn open(&mut self, request: u32, params: &Value) -> io::Result<()> {
        self.open_with(request, params, inspect)
    }

    fn open_with(
        &mut self,
        request: u32,
        params: &Value,
        inspect: fn(&mut Remote, u64) -> io::Result<Vec<Value>>,
    ) -> io::Result<()> {
        if self.opens.contains_key(&request) {
            return Err(wire::invalid());
        }
        if params["viewerId"] != "binary" {
            return self.send(wire::error(request, "not_found", "Просмотрщик не найден"));
        }
        if self.opens.len() >= MAX_OPENS {
            return self.send(wire::error(
                request,
                "limit_exceeded",
                "Слишком много открытий одновременно",
            ));
        }
        let file = &params["file"];
        let handle = wire::text(&file["fileHandle"])?.to_owned();
        let size = wire::text(&file["size"])?
            .parse()
            .map_err(|_| wire::invalid())?;
        let events = self.events.clone();
        thread::Builder::new().spawn(move || {
            let mut remote = Remote::new(request, size, events.clone());
            let result = catch_unwind(AssertUnwindSafe(|| inspect(&mut remote, size)))
                .unwrap_or_else(|_| Err(io::Error::other("binary parser panicked")));
            let _ = events.send(Event::Opened { request, result });
        })?;
        self.opens.insert(request, Opening { handle, read: None });
        Ok(())
    }

    fn opened(&mut self, request: u32, result: io::Result<Vec<Value>>) -> io::Result<()> {
        if self.opens.remove(&request).is_none() {
            return Ok(()); // cancelled
        }
        let blocks = match result {
            Ok(blocks) => blocks,
            Err(_) => {
                return self.send(wire::error(
                    request,
                    "invalid_name",
                    "Не удалось прочитать структуру файла в пределах лимита",
                ));
            }
        };
        self.last_doc += 1;
        let doc = Document {
            id: self.last_doc.to_string(),
            blocks,
        };
        let response = doc.window(0, MAX_BLOCKS);
        if self.documents.len() == MAX_DOCS {
            self.documents.pop_front();
        }
        self.documents.push_back(doc);
        self.send(wire::success(request, response))
    }

    fn read(
        &mut self,
        request: u32,
        offset: u64,
        length: usize,
        reply: SyncSender<io::Result<Vec<u8>>>,
    ) -> io::Result<()> {
        let Some(opening) = self.opens.get_mut(&request) else {
            return Ok(()); // dropping reply wakes the cancelled worker
        };
        if opening.read.is_some() {
            return Err(wire::invalid());
        }
        let id = self.last_read.checked_add(1).ok_or_else(wire::invalid)?;
        self.last_read = id;
        opening.read = Some(Callback {
            id,
            length,
            bytes: Vec::new(),
            reply,
        });
        let handle = &opening.handle;
        let message = json!({"type": "request", "id": id, "method": "host.read",
            "params": {"fileHandle": handle, "offset": offset.to_string(), "length": length}});
        self.send(message)
    }

    fn callback(&mut self, id: u32) -> io::Result<Option<&mut Callback>> {
        if id == 0 || id > self.last_read {
            return Err(wire::invalid());
        }
        Ok(self
            .opens
            .values_mut()
            .filter_map(|open| open.read.as_mut())
            .find(|read| read.id == id))
    }

    fn read_response(&mut self, id: u32, value: &Value) -> io::Result<()> {
        if self.callback(id)?.is_none() {
            return Ok(()); // response already buffered before cancellation
        }
        let opening = self
            .opens
            .values_mut()
            .find(|open| open.read.as_ref().is_some_and(|read| read.id == id))
            .ok_or_else(wire::invalid)?;
        let read = opening.read.take().ok_or_else(wire::invalid)?;
        let result = if value["error"].is_object() {
            Err(io::ErrorKind::PermissionDenied.into())
        } else {
            if value["result"]["byteLength"].as_u64() != Some(read.bytes.len() as u64) {
                return Err(wire::invalid());
            }
            Ok(read.bytes)
        };
        let _ = read.reply.send(result);
        Ok(())
    }

    fn cancel(&mut self, id: u32) -> io::Result<()> {
        if let Some(opening) = self.opens.remove(&id) {
            if let Some(read) = opening.read {
                self.send(json!({"type": "cancel", "id": read.id}))?;
            }
            self.send(wire::error(id, "cancelled", "Запрос отменён"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn parser_panic_replies_before_request_deadline() {
        let (events, queue) = sync_channel(1);
        let mut server = Server {
            output: Vec::new(),
            events,
            opens: HashMap::new(),
            documents: VecDeque::new(),
            last_read: 0,
            last_doc: 0,
        };
        let params = json!({"viewerId": "binary", "file": {"fileHandle": "broken", "size": "64"}});
        server
            .open_with(1, &params, |_, _| panic!("fixture parser panic"))
            .unwrap();
        let Event::Opened { request, result } = queue.recv_timeout(Duration::from_secs(2)).unwrap()
        else {
            panic!("expected completion");
        };
        server.opened(request, result).unwrap();
        let Some(Frame::Control(response)) = wire::read(&mut server.output.as_slice()).unwrap()
        else {
            panic!("expected an error response");
        };
        assert_eq!(response["id"], 1);
        assert_eq!(response["error"]["code"], "invalid_name");
        assert!(server.opens.is_empty());
    }
}
