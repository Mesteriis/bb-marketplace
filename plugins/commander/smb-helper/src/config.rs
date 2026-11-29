//! The client configuration is fixed here (ADR 0003 §2): no DFS, SMB 3.0 or newer, NTLM only, no guest, no multichannel.
//! Signing is enforced by the crate for every non-guest session (a response without a signature or encryption is
//! rejected); guest access is off, so no session is exempt.
use smb::connection::{AuthMethodsConfig, EncryptionMode, MultiChannelConfig};
use smb::{ClientConfig, ConnectionConfig, Dialect};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encryption {
    Required,
    /// Data may travel in the clear; the profile carries the owner's explicit consent (checked by the adapter).
    Preferred,
}

impl Encryption {
    pub fn parse(text: &str) -> Option<Encryption> {
        match text {
            "required" => Some(Encryption::Required),
            "preferred" => Some(Encryption::Preferred),
            _ => None,
        }
    }
}

pub fn client_config(port: u16, encryption: Encryption, timeout: Duration) -> ClientConfig {
    let connection = ConnectionConfig {
        port: Some(port),
        timeout: Some(timeout),
        min_dialect: Some(Dialect::Smb030),
        max_dialect: None,
        encryption_mode: match encryption {
            Encryption::Required => EncryptionMode::Required,
            Encryption::Preferred => EncryptionMode::Allowed,
        },
        allow_unsigned_guest_access: false,
        compression_enabled: false,
        multichannel: MultiChannelConfig::Disabled,
        disable_notifications: true,
        auth_methods: AuthMethodsConfig { ntlm: true, kerberos: false },
        ..Default::default()
    };
    ClientConfig { dfs: false, connection, ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dfs_is_off_and_smb3_is_the_floor() {
        let config = client_config(445, Encryption::Required, Duration::from_secs(8));
        assert!(!config.dfs);
        assert_eq!(config.connection.min_dialect, Some(Dialect::Smb030));
        assert!(!config.connection.allow_unsigned_guest_access);
        assert!(!config.connection.auth_methods.kerberos);
        assert!(config.connection.auth_methods.ntlm);
        assert_eq!(config.connection.multichannel, MultiChannelConfig::Disabled);
        assert_eq!(config.connection.port, Some(445));
    }

    #[test]
    fn encryption_modes_map_exactly() {
        assert_eq!(client_config(445, Encryption::Required, Duration::from_secs(1)).connection.encryption_mode, EncryptionMode::Required);
        assert_eq!(client_config(445, Encryption::Preferred, Duration::from_secs(1)).connection.encryption_mode, EncryptionMode::Allowed);
        assert_eq!(Encryption::parse("required"), Some(Encryption::Required));
        assert_eq!(Encryption::parse("preferred"), Some(Encryption::Preferred));
        assert_eq!(Encryption::parse("disabled"), None);
        assert_eq!(Encryption::parse("Required"), None);
    }
}
