use std::num::NonZeroU16;
use std::time::{Duration, Instant};

use ironrdp_core::{impl_as_any, Encode, EncodeResult, WriteCursor};
use ironrdp_dvc::{
    encode_dvc_messages, DrdynvcClient, DvcClientProcessor, DvcEncode, DvcMessage, DvcProcessor,
};
use ironrdp_pdu::PduResult;
use ironrdp_session::ActiveStage;
use ironrdp_svc::ChannelFlags;

use super::relay_host::{Relay, RelayState};
use super::relay_stream::{self, Reader};
use super::relay_wire::{decode, CHANNEL_NAME};

pub const POLL_INTERVAL: Duration = Duration::from_millis(10);
const COMPANION_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Default)]
enum Encoding {
    #[default]
    Initial,
    Messages,
    Stream(Reader),
}

#[derive(Default)]
struct Channel(Relay, Encoding);
impl_as_any!(Channel);
impl DvcClientProcessor for Channel {}

impl DvcProcessor for Channel {
    fn channel_name(&self) -> &str {
        CHANNEL_NAME
    }

    fn start(&mut self, _: u32) -> PduResult<Vec<DvcMessage>> {
        Ok(Vec::new())
    }

    fn process(&mut self, _: u32, payload: &[u8]) -> PduResult<Vec<DvcMessage>> {
        if matches!(self.1, Encoding::Initial) {
            self.1 = if payload.first() == Some(&0) {
                Encoding::Stream(Reader::default())
            } else {
                Encoding::Messages
            };
        }
        let messages = if let Encoding::Stream(reader) = &mut self.1 {
            match reader.push(payload) {
                Ok(frames) => frames
                    .iter()
                    .flat_map(|frame| receive(&mut self.0, frame))
                    .collect(),
                Err(_) => self.0.stop(RelayState::ProtocolError),
            }
        } else {
            receive(&mut self.0, payload)
        };
        Ok(dvc_messages(
            messages,
            matches!(self.1, Encoding::Stream(_)),
        ))
    }
}

fn receive(relay: &mut Relay, payload: &[u8]) -> Vec<Vec<u8>> {
    match decode(payload) {
        Ok(frame) => relay.on_frame(frame, Instant::now()),
        Err(_) => relay.stop(RelayState::ProtocolError),
    }
}

pub fn client() -> DrdynvcClient {
    DrdynvcClient::new().with_dynamic_channel(Channel::default())
}

fn refresh_listener(client: &mut DrdynvcClient) {
    // A once-listener refuses duplicate creates before IronRDP can replace
    // its type-to-channel mapping. Only restore it after the first DVC closes.
    if client.get_dvc::<Channel>().is_none() && !client.has_registered_dvc::<Channel>() {
        client.attach_dynamic_channel(Channel::default());
    }
}

struct Payload(Vec<u8>);

impl DvcEncode for Payload {}

impl Encode for Payload {
    fn encode(&self, dst: &mut WriteCursor<'_>) -> EncodeResult<()> {
        self.0.encode(dst)
    }

    fn name(&self) -> &'static str {
        CHANNEL_NAME
    }

    fn size(&self) -> usize {
        self.0.len()
    }
}

fn dvc_messages(frames: Vec<Vec<u8>>, stream: bool) -> Vec<DvcMessage> {
    frames
        .into_iter()
        .map(|frame| {
            Box::new(Payload(if stream {
                relay_stream::wrap(frame)
            } else {
                frame
            })) as DvcMessage
        })
        .collect()
}

#[derive(Default)]
enum Access {
    #[default]
    Off,
    Waiting(NonZeroU16, Instant),
    Active(u32),
}

#[derive(Default)]
pub struct Session {
    access: Access,
    reported: Option<(&'static str, Option<u16>)>,
}

pub struct Turn {
    pub frame: Option<Vec<u8>>,
    pub state: Option<(&'static str, Option<u16>)>,
}

impl Session {
    pub fn is_active(&self) -> bool {
        !matches!(self.access, Access::Off)
    }

    pub fn set_port(&mut self, stage: &mut ActiveStage, port: Option<NonZeroU16>) -> Turn {
        if let Some(port) = port {
            if self.is_active() {
                return Turn {
                    frame: None,
                    state: None,
                };
            }
            self.access = Access::Waiting(port, Instant::now() + COMPANION_TIMEOUT);
            return self.poll(stage);
        }
        let frames = stage.get_dvc_mut::<Channel>().map(|mut channel| {
            (
                channel.channel_id(),
                channel.processor_mut().0.stop(RelayState::Off),
            )
        });
        self.access = Access::Off;
        self.turn(stage, frames, ("off", None))
    }

    pub fn poll(&mut self, stage: &mut ActiveStage) -> Turn {
        if let Some(client) = stage.get_svc_processor_mut::<DrdynvcClient>() {
            refresh_listener(client);
        }
        let now = Instant::now();
        match self.access {
            Access::Waiting(port, deadline) => {
                if let Some(mut channel) = stage.get_dvc_mut::<Channel>() {
                    let id = channel.channel_id();
                    let relay = &mut channel.processor_mut().0;
                    if relay.ready() {
                        self.access = Access::Active(id);
                        let frames = relay.enable(port, now);
                        return self.turn(stage, Some((id, frames)), ("negotiating", None));
                    }
                }
                if now >= deadline {
                    self.access = Access::Off;
                    return self.turn(stage, None, ("unavailable", None));
                }
                self.turn(stage, None, ("waiting", None))
            }
            Access::Active(id) => {
                let Some(mut channel) = stage
                    .get_dvc_mut::<Channel>()
                    .filter(|channel| channel.channel_id() == id)
                else {
                    self.access = Access::Off;
                    return self.turn(stage, None, ("disconnected", None));
                };
                let relay = &mut channel.processor_mut().0;
                let frames = relay.poll(now);
                let state = match relay.state() {
                    RelayState::Off => ("disconnected", None),
                    RelayState::Negotiating => ("negotiating", None),
                    RelayState::Listening(port) => ("listening", Some(port)),
                    RelayState::ServiceUnavailable(port) => ("service_unavailable", Some(port)),
                    RelayState::TimedOut => ("timeout", None),
                    RelayState::ProtocolError => ("protocol_error", None),
                };
                if !matches!(
                    relay.state(),
                    RelayState::Negotiating
                        | RelayState::Listening(_)
                        | RelayState::ServiceUnavailable(_)
                ) {
                    self.access = Access::Off;
                }
                self.turn(stage, Some((id, frames)), state)
            }
            Access::Off => Turn {
                frame: None,
                state: None,
            },
        }
    }

    fn turn(
        &mut self,
        stage: &mut ActiveStage,
        frames: Option<(u32, Vec<Vec<u8>>)>,
        mut state: (&'static str, Option<u16>),
    ) -> Turn {
        let frame = match frames {
            Some((id, frames)) if !frames.is_empty() => {
                let stream = stage
                    .get_dvc::<Channel>()
                    .is_some_and(|channel| matches!(channel.processor().1, Encoding::Stream(_)));
                let encoded =
                    encode_dvc_messages(id, dvc_messages(frames, stream), ChannelFlags::empty())
                        .ok()
                        .and_then(|messages| stage.encode_dvc_messages(messages).ok());
                if encoded.is_none() {
                    // Revocation is local even when the channel can no longer carry Stop.
                    if let Some(mut channel) = stage.get_dvc_mut::<Channel>() {
                        channel.processor_mut().0.stop(RelayState::ProtocolError);
                    }
                    self.access = Access::Off;
                    state = ("protocol_error", None);
                }
                encoded
            }
            _ => None,
        };
        let report = (self.reported != Some(state)).then_some(state);
        self.reported = Some(state);
        Turn {
            frame,
            state: report,
        }
    }
}

#[cfg(test)]
mod tests {
    use ironrdp_core::encode_vec;
    use ironrdp_dvc::pdu::{CreateRequestPdu, DrdynvcServerPdu};
    use ironrdp_svc::SvcProcessor;

    use super::{client, Channel, CHANNEL_NAME};

    #[test]
    fn another_windows_process_cannot_replace_the_active_relay_channel() {
        let mut dvc = client();
        for id in [21, 22] {
            let frame = DrdynvcServerPdu::Create(CreateRequestPdu::new(id, CHANNEL_NAME.into()));
            dvc.process(&encode_vec(&frame).unwrap()).unwrap();
        }
        assert_eq!(dvc.get_dvc::<Channel>().unwrap().channel_id(), 21);
    }
}
