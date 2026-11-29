//! Helper failures: a code from the closed Commander set, an optional reason, a fixed safe message. The text of the
//! crate's error is never copied out (it may carry a server name or a path).
use smb::Error;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelperError {
    pub code: &'static str,
    pub reason: Option<&'static str>,
    pub message: String,
}

impl HelperError {
    pub fn new(code: &'static str, reason: Option<&'static str>, message: &str) -> HelperError {
        HelperError { code, reason, message: message.to_string() }
    }
}

const NOT_FOUND: [u32; 3] = [0xC000_0034, 0xC000_003A, 0xC000_000F];

fn from_status(status: u32) -> HelperError {
    let e = HelperError::new;
    match status {
        s if NOT_FOUND.contains(&s) => e("not_found", None, "Not found"),
        0xC000_0035 => e("already_exists", None, "Already exists"),
        0xC000_0022 | 0xC000_0043 | 0xC000_00D5 => e("permission_denied", None, "Permission denied"),
        // STATUS_DIRECTORY_NOT_EMPTY: the one refusal that says a directory holds something (task 3c).
        0xC000_0101 => e("is_a_directory", Some("not_empty"), "The directory is not empty"),
        0xC000_0103 => e("not_a_directory", None, "Not a directory"),
        0xC000_00BA => e("is_a_directory", None, "Is a directory"),
        0xC000_007F | 0xC000_0044 => e("no_space", None, "No space left"),
        0xC000_006D | 0xC000_006A | 0xC000_0072 | 0xC000_0071 | 0xC000_0070 | 0xC000_015B | 0xC000_0234 => {
            e("auth_failed", None, "Sign-in failed")
        }
        0xC000_00CC => e("not_found", None, "The share was not found"),
        0xC000_0033 | 0xC000_0106 => e("invalid_name", None, "Invalid name"),
        0xC000_00BB => e("unsupported", None, "The server does not support SMB 3.0 or newer"),
        0xC000_0257 => e("unsupported", None, "DFS links are not followed"),
        0xC000_0120 => e("cancelled", None, "Cancelled"),
        // A properly signed "session expired / user session deleted" is the same lost connection as the unsigned one (patched channel).
        0xC000_035C | 0xC000_0203 => e("connection_failed", None, "The session is lost"),
        other => e("internal", None, &format!("The server refused the operation (status {other:#010x})")),
    }
}

pub fn from_smb(error: &Error) -> HelperError {
    let e = HelperError::new;
    match error {
        Error::UnexpectedMessageStatus(status) | Error::ReceivedErrorMessage(status, _) => from_status(*status),
        Error::SignatureVerificationFailed => e("connection_failed", Some("signature_required"), "The server response was not signed"),
        Error::InvalidMessage(text) if text.contains("not signed") || text.contains("not encrypted") => {
            e("connection_failed", Some("signature_required"), "The server response was not signed")
        }
        Error::BinRWError(inner) if format!("{inner:?}").contains("255, 83, 77, 66") => {
            e("unsupported", Some("smb1"), "The server does not support SMB 3")
        }
        // A response whose signature or encryption does not verify is refused like a missing one.
        Error::TranformFailed(_) | Error::CryptoError(_) => e("connection_failed", Some("signature_required"), "The server response could not be verified"),
        Error::NegotiationError(_) => e("unsupported", None, "The server does not support SMB 3.0 or newer"),
        Error::SspiError(_) => e("auth_failed", None, "Sign-in failed"),
        Error::OperationTimeout(..) => e("timeout", None, "The server did not answer in time"),
        Error::Cancelled(_) => e("cancelled", None, "Cancelled"),
        Error::UnsupportedOperation(_) => e("unsupported", None, "The operation is not supported"),
        Error::DfsError(_) => e("unsupported", None, "DFS links are not followed"),
        Error::NotFound(_) => e("not_found", None, "Not found"),
        Error::IoError(_) | Error::TransportError(_) | Error::ConnectionStopped => {
            HelperError { code: "connection_failed", reason: None, message: "The connection failed".to_string() }
        }
        other => {
            // The variant name only: it names no server, path or name.
            let debug = format!("{other:?}");
            let variant: String = debug.chars().take_while(|c| c.is_alphanumeric()).collect();
            e("internal", None, &format!("The operation failed ({variant})"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_map_to_the_closed_codes() {
        for (status, code) in [
            (0xC000_0034u32, "not_found"), (0xC000_0035, "already_exists"), (0xC000_0022, "permission_denied"),
            (0xC000_0101, "is_a_directory"), (0xC000_006D, "auth_failed"), (0xC000_007F, "no_space"),
            (0xC000_00BB, "unsupported"), (0xC000_0257, "unsupported"),
        ] {
            assert_eq!(from_smb(&Error::UnexpectedMessageStatus(status)).code, code, "{status:#x}");
        }
    }

    #[test]
    fn only_directory_not_empty_carries_the_reason_not_empty() {
        let e = from_smb(&Error::UnexpectedMessageStatus(0xC000_0101));
        assert_eq!((e.code, e.reason), ("is_a_directory", Some("not_empty")));
        let e = from_smb(&Error::UnexpectedMessageStatus(0xC000_0022));
        assert_eq!((e.code, e.reason), ("permission_denied", None));
        let e = from_smb(&Error::UnexpectedMessageStatus(0xC000_00BA));
        assert_eq!((e.code, e.reason), ("is_a_directory", None));
    }

    #[test]
    fn a_signed_session_expired_is_a_lost_connection_like_the_unsigned_one() {
        for status in [0xC000_035Cu32, 0xC000_0203] {
            let e = from_smb(&Error::UnexpectedMessageStatus(status));
            assert_eq!((e.code, e.reason), ("connection_failed", None), "{status:#x}");
        }
    }

    #[test]
    fn an_operation_the_crate_refuses_is_unsupported() {
        assert_eq!(from_smb(&Error::UnsupportedOperation("dfs".into())).code, "unsupported");
        assert_eq!(from_smb(&Error::DfsError(smb::UncPath::new("x").unwrap())).code, "unsupported");
    }

    #[test]
    fn a_plain_answer_in_an_encrypted_session_is_refused_like_a_missing_signature() {
        let e = from_smb(&Error::InvalidMessage("Message not encrypted, but encryption is required for the session!".into()));
        assert_eq!((e.code, e.reason), ("connection_failed", Some("signature_required")));
    }

    #[test]
    fn a_missing_signature_is_signature_required() {
        let e = from_smb(&Error::InvalidMessage("Message not signed or encrypted, but signing is required".into()));
        assert_eq!((e.code, e.reason), ("connection_failed", Some("signature_required")));
        let e = from_smb(&Error::SignatureVerificationFailed);
        assert_eq!((e.code, e.reason), ("connection_failed", Some("signature_required")));
    }
}
