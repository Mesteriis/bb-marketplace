//! Strict validation of the ssh spawn shape a production helper accepts for
//! session.open_ssh. This mirrors src/core/ssh-args.ts so the helper cannot be
//! driven to run an arbitrary program or emit an option the TS builder would
//! never produce. Order of the allowed options is intentionally not enforced,
//! because the integration drivers build the same argv in a different (still
//! allowed) order; every option is validated on its own.
use std::collections::{HashMap, HashSet};

pub fn ssh_option_rejected() -> String {
    "ssh_option_rejected".to_string()
}

fn has_shell_metachar(s: &str) -> bool {
    s.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(
                c,
                '=' | ';' | '&' | '|' | '\u{60}' | '$' | '<' | '>' | '*' | '?' | '!' | '\\'
                    | '"' | '\'' | '(' | ')' | '[' | ']' | '{' | '}' | '~'
            )
    })
}

fn token_ok(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && !has_shell_metachar(s)
}

fn has_dot_segment(s: &str) -> bool {
    s.split('/').any(|seg| seg == "." || seg == "..")
}

fn absolute_path_ok(s: &str) -> bool {
    s.starts_with('/') && !s.chars().any(|c| c.is_control()) && !has_dot_segment(s)
}

fn env_key_ok(key: &str) -> bool {
    key == "TERM"
        || key == "LANG"
        || key.starts_with("LC_")
        || key == "HOME"
        || key == "USER"
        || key == "PATH"
        || key == "SSH_AUTH_SOCK"
}

fn opt_value<'a>(argv: &'a [String], i: usize, last: usize) -> Result<&'a str, String> {
    if i + 1 >= last {
        return Err(ssh_option_rejected());
    }
    Ok(argv[i + 1].as_str())
}

/// /dev/null with any run of slashes or a trailing slash still names the null
/// device; ssh would silently accept any host there.
fn is_dev_null(path: &str) -> bool {
    let normalized: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    normalized == ["dev", "null"]
}

/// The longest remote command line a run may carry.
pub const EXEC_COMMAND_MAX: usize = 8192;

/// An exec argv is `ssh -T <options> -- <host> <command>`: ONE command word after the host. Returns the shape the
/// session validators already know (`-tt`, no command) and the command, which is passed to ssh as a single argument
/// (the remote shell parses it; no local shell is involved).
pub fn split_exec_argv(argv: &[String]) -> Result<(Vec<String>, String), String> {
    if argv.len() < 5 || argv[0] != "ssh" || argv[1] != "-T" || argv[argv.len() - 3] != "--" {
        return Err(ssh_option_rejected());
    }
    let command = &argv[argv.len() - 1];
    if command.is_empty() || command.len() > EXEC_COMMAND_MAX || command.contains('\0') {
        return Err(ssh_option_rejected());
    }
    let mut plain = argv[..argv.len() - 1].to_vec();
    plain[1] = "-tt".to_string();
    Ok((plain, command.clone()))
}

/// A session WITHOUT a saved secret follows the user's own ssh configuration, with one exception: a host key nobody
/// confirmed is asked about, in the terminal, whatever that configuration says. On the command line the option wins over
/// `StrictHostKeyChecking no` or `accept-new` in a file, so no session opened here accepts a new key on its own.
pub const PLAIN_SESSION_OPTIONS: [&str; 1] = ["StrictHostKeyChecking=ask"];

/// The argv of such a session with those options put before the "--" that precedes the destination.
pub fn with_plain_session_options(argv: &[String]) -> Vec<String> {
    let at = argv.len().saturating_sub(2);
    let mut out = argv[..at].to_vec();
    for o in PLAIN_SESSION_OPTIONS {
        out.push("-o".to_string());
        out.push(o.to_string());
    }
    out.extend(argv[at..].iter().cloned());
    out
}

/// Add one fixed-address remote forward to an already validated terminal argv.
pub fn with_reverse_relay(argv: &[String], local_port: u16, remote_port: u16) -> Result<Vec<String>, String> {
    if local_port == 0 || remote_port < 1024 || argv.len() < 4 {
        return Err(ssh_option_rejected());
    }
    let at = argv.len() - 2;
    if argv[at + 1].contains(['@', '/']) || !argv[..at].windows(2).any(|args| args[0] == "-l") {
        return Err(ssh_option_rejected());
    }
    let config = argv[..at].windows(2).find(|args| args[0] == "-F").map(|args| args[1].as_str());
    if config.is_some_and(|value| value != "none") {
        return Err("ssh_relay_external_config".to_owned());
    }
    let mut result = argv[..at].to_vec();
    if config.is_none() {
        result.extend(["-F", "none"].map(str::to_owned));
    }
    result.extend([
        "-S", "none", "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2", "-R",
    ].map(str::to_owned));
    result.push(format!("127.0.0.1:{remote_port}:127.0.0.1:{local_port}"));
    result.extend_from_slice(&argv[at..]);
    Ok(result)
}

/// An SFTP channel's argv as the client sends it: `ssh -T <session options> -- <host>`, with no command (the helper adds
/// the subsystem itself, so a channel can never run anything else). Returns the `-tt` form `validate_ssh_spawn` checks.
pub fn split_sftp_argv(argv: &[String]) -> Result<Vec<String>, String> {
    if argv.len() < 4 || argv[0] != "ssh" || argv[1] != "-T" || argv[argv.len() - 2] != "--" {
        return Err(ssh_option_rejected());
    }
    let mut plain = argv.to_vec();
    plain[1] = "-tt".to_string();
    Ok(plain)
}

/// A channel WITHOUT a saved secret (an agent, or a key that needs no passphrase) reads the user's own ssh
/// configuration and host-key files, so the caller may choose neither a host-key file nor an authentication method:
/// the only `-o` is the IdentitiesOnly=yes that goes with `-i`.
pub fn sftp_agent_argv_ok(plain: &[String]) -> bool {
    let last = plain.len().saturating_sub(2);
    let mut i = 2;
    while i < last {
        if plain[i] == "-o" && plain.get(i + 1).map(String::as_str) != Some("IdentitiesOnly=yes") {
            return false;
        }
        if plain[i] == "-F" && plain.get(i + 1).map(String::as_str) == Some("none") {
            return false;
        }
        i += 2;
    }
    true
}

/// What the helper adds to a channel without a saved secret. Nobody can answer a question, so ssh asks none
/// (BatchMode); a host key is accepted only if the user's files already hold it, whatever the configuration says
/// (StrictHostKeyChecking=yes on the command line wins over it), and those files are never changed. The channel is its
/// own connection (no shared master that was checked by someone else, no forwarding, no local command).
pub const SFTP_AGENT_OPTIONS: [&str; 8] =
    ["BatchMode=yes", "StrictHostKeyChecking=yes", "UpdateHostKeys=no", "ControlPath=none", "ClearAllForwardings=yes", "ForwardAgent=no", "ForwardX11=no", "PermitLocalCommand=no"];
/// What every channel gets: a bounded connect and a dead connection noticed.
pub const SFTP_COMMON_OPTIONS: [&str; 3] = ["ConnectTimeout=20", "ServerAliveInterval=15", "ServerAliveCountMax=3"];

/// The argv ssh is started with: the client's options, the helper's own, then `-s -- <host> sftp`.
pub fn sftp_final_argv(argv: &[String], options: &[String]) -> Vec<String> {
    let at = argv.len() - 2;
    let mut out = argv[..at].to_vec();
    out.extend(options.iter().cloned());
    out.push("-s".to_string());
    out.extend(argv[at..].iter().cloned());
    out.push("sftp".to_string());
    out
}

pub fn validate_ssh_spawn(
    program: &str,
    argv: &[String],
    env: &HashMap<String, String>,
) -> Result<(), String> {
    if program != "/usr/bin/ssh" {
        return Err(ssh_option_rejected());
    }
    if argv.len() < 4 || argv[0] != "ssh" || argv[1] != "-tt" {
        return Err(ssh_option_rejected());
    }
    let last = argv.len() - 2; // index of the "--" that precedes the destination
    if argv[last] != "--" {
        return Err(ssh_option_rejected());
    }
    let host = argv[last + 1].as_str();
    if !token_ok(host) {
        return Err(ssh_option_rejected());
    }

    let mut seen = HashSet::new();
    let mut seen_user_known_hosts = false;
    let mut i = 2;
    while i < last {
        let key = argv[i].as_str();
        if !seen.insert(key.to_string()) && key != "-o" {
            return Err(ssh_option_rejected());
        }
        match key {
            "-l" => {
                let v = opt_value(argv, i, last)?;
                if !token_ok(v) {
                    return Err(ssh_option_rejected());
                }
                i += 2;
            }
            "-p" => {
                let v = opt_value(argv, i, last)?;
                let ok = v
                    .parse::<u32>()
                    .map(|n| (1..=65535).contains(&n))
                    .unwrap_or(false);
                if !ok {
                    return Err(ssh_option_rejected());
                }
                i += 2;
            }
            "-F" => {
                let v = opt_value(argv, i, last)?;
                // "none": OpenSSH reads no configuration file at all (a saved secret's session).
                if v != "none" && !absolute_path_ok(v) {
                    return Err(ssh_option_rejected());
                }
                i += 2;
            }
            "-i" => {
                let v = opt_value(argv, i, last)?;
                if !absolute_path_ok(v) {
                    return Err(ssh_option_rejected());
                }
                // The builder always pairs -i with IdentitiesOnly=yes.
                if i + 3 >= last || argv[i + 2] != "-o" || argv[i + 3] != "IdentitiesOnly=yes" {
                    return Err(ssh_option_rejected());
                }
                seen.insert("-o".to_string());
                seen.insert("IdentitiesOnly=yes".to_string());
                i += 4;
            }
            "-o" => {
                let v = opt_value(argv, i, last)?;
                if let Some(path) = v.strip_prefix("UserKnownHostsFile=") {
                    if is_dev_null(path)
                        || !absolute_path_ok(path)
                        || path.chars().any(|c| c.is_whitespace())
                    {
                        return Err(ssh_option_rejected());
                    }
                    if seen_user_known_hosts {
                        return Err(ssh_option_rejected());
                    }
                    seen_user_known_hosts = true;
                } else if v == "IdentitiesOnly=yes" {
                    if !seen.insert("IdentitiesOnly=yes".to_string()) {
                        return Err(ssh_option_rejected());
                    }
                } else if v == "PreferredAuthentications=password" || v == "PreferredAuthentications=publickey" {
                    // Fixes the session's one secret prompt (stage 3b-2); at most once.
                    if !seen.insert("PreferredAuthentications".to_string()) {
                        return Err(ssh_option_rejected());
                    }
                } else if v == "IdentityAgent=none" {
                    // A key passphrase session must not offer agent identities; at most once.
                    if !seen.insert("IdentityAgent".to_string()) {
                        return Err(ssh_option_rejected());
                    }
                } else if v == "NumberOfPasswordPrompts=2" {
                    // Two prompts for a saved secret: the second one is how a refusal is noticed, and it is never answered (stage 3b-2); at most once.
                    if !seen.insert("NumberOfPasswordPrompts".to_string()) {
                        return Err(ssh_option_rejected());
                    }
                } else {
                    return Err(ssh_option_rejected());
                }
                i += 2;
            }
            _ => return Err(ssh_option_rejected()),
        }
    }

    for (key, value) in env {
        if !env_key_ok(key) {
            return Err(ssh_option_rejected());
        }
        if key == "TERM" && value != "xterm-256color" {
            return Err(ssh_option_rejected());
        }
    }
    Ok(())
}

/// How a session that uses a saved secret authenticates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthMethod {
    Password,
    PublicKey,
}

/// What a session that uses a saved secret is going to do, read from its own argv (never from a
/// field the client could set separately from it).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SshFacts {
    pub host: String,
    pub port: u16,
    pub user: Option<String>,
    pub identity: Option<String>,
    pub method: AuthMethod,
}

impl SshFacts {
    /// The exact one-line prompt OpenSSH writes for this session's secret.
    pub fn expected_prompt(&self) -> String {
        match self.method {
            AuthMethod::Password => format!("{}@{}'s password: ", self.user.as_deref().unwrap_or(""), self.host),
            AuthMethod::PublicKey => format!("Enter passphrase for key '{}': ", self.identity.as_deref().unwrap_or("")),
        }
    }
}

/// The rules for a session that may use a saved secret, on top of `validate_ssh_spawn`: no
/// configuration files, one fixed method, two password prompts (the second one is how a refusal
/// is noticed), and everything that decides where the secret may go present in the argv:
///   password: -l user, PreferredAuthentications=password
///   key:      -i key + IdentitiesOnly=yes, IdentityAgent=none, PreferredAuthentications=publickey
pub fn askpass_facts(argv: &[String]) -> Result<SshFacts, String> {
    let bad = ssh_option_rejected;
    let last = argv.len().checked_sub(2).ok_or_else(bad)?;
    // The destination is a bare host name or address: no user (it comes from -l), no URI form, no path.
    // Lower case, which is how OpenSSH writes it in its prompts.
    let host = argv.get(last + 1).ok_or_else(bad)?.to_ascii_lowercase();
    if host.is_empty() || host.contains('@') || host.contains('/') || host.contains("://") {
        return Err(bad());
    }
    let (mut user, mut port, mut identity, mut no_config) = (None, 22u16, None, false);
    let (mut method, mut prompts, mut agent_none, mut identities_only) = (None, false, false, false);
    // Strict on its own, not only on top of validate_ssh_spawn: every option once, only these values.
    let mut seen: HashSet<String> = HashSet::new();
    let mut i = 2;
    while i < last {
        let (key, value) = (argv[i].as_str(), argv.get(i + 1).ok_or_else(bad)?.as_str());
        let unique = if key == "-o" { value.split('=').next().unwrap_or("").to_string() } else { key.to_string() };
        if !seen.insert(unique) {
            return Err(bad());
        }
        match key {
            "-l" => user = Some(value.to_string()),
            "-p" => port = value.parse().map_err(|_| bad())?,
            "-F" if value == "none" => no_config = true,
            "-i" => identity = Some(value.to_string()),
            "-o" => match value {
                "PreferredAuthentications=password" => method = Some(AuthMethod::Password),
                "PreferredAuthentications=publickey" => method = Some(AuthMethod::PublicKey),
                "NumberOfPasswordPrompts=2" => prompts = true,
                "IdentityAgent=none" => agent_none = true,
                "IdentitiesOnly=yes" => identities_only = true,
                // The host-key file is OpenSSH's own default, with its normal strict checking: a caller-chosen
                // file could make an unknown server look known. (Test-hooks builds may allow one on request.)
                #[cfg(feature = "test-hooks")]
                v if v.starts_with("UserKnownHostsFile=") && std::env::var_os("REMOTE_HUB_TEST_ALLOW_KNOWN_HOSTS").is_some() => {}
                _ => return Err(bad()),
            },
            _ => return Err(bad()),
        }
        i += 2;
    }
    let method = method.ok_or_else(bad)?;
    if !no_config || !prompts {
        return Err(bad());
    }
    match method {
        // A password session names no key at all.
        AuthMethod::Password if user.is_none() || identity.is_some() => return Err(bad()),
        AuthMethod::PublicKey if identity.is_none() || !agent_none || !identities_only => return Err(bad()),
        _ => {}
    }
    Ok(SshFacts { host, port, user, identity, method })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_saved_secret_session_must_carry_everything_that_decides_where_the_secret_goes() {
        let password = ["ssh", "-tt", "-l", "root", "-p", "2222", "-F", "none", "-o", "PreferredAuthentications=password", "-o", "NumberOfPasswordPrompts=2", "--", "box.test"];
        let facts = askpass_facts(&argv(&password)).unwrap();
        assert_eq!(facts, SshFacts { host: "box.test".into(), port: 2222, user: Some("root".into()), identity: None, method: AuthMethod::Password });
        assert_eq!(facts.expected_prompt(), "root@box.test's password: ");
        let key = ["ssh", "-tt", "-F", "none", "-i", "/k/id", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "PreferredAuthentications=publickey", "-o", "NumberOfPasswordPrompts=2", "--", "box.test"];
        let facts = askpass_facts(&argv(&key)).unwrap();
        assert_eq!(facts.port, 22);
        assert_eq!(facts.expected_prompt(), "Enter passphrase for key '/k/id': ");
        // Each piece is required: removing any one is refused.
        for missing in ["-l root", "-F none", "-o PreferredAuthentications=password", "-o NumberOfPasswordPrompts=2"] {
            let pair: Vec<&str> = missing.split(' ').collect();
            let mut v = password.to_vec();
            let pos = v.windows(2).position(|w| w == pair.as_slice()).unwrap();
            v.drain(pos..pos + 2);
            assert!(askpass_facts(&argv(&v)).is_err(), "{missing} must be required");
        }
        for missing in ["-i /k/id", "-F none", "-o IdentitiesOnly=yes", "-o IdentityAgent=none", "-o PreferredAuthentications=publickey", "-o NumberOfPasswordPrompts=2"] {
            let pair: Vec<&str> = missing.split(' ').collect();
            let mut v = key.to_vec();
            let pos = v.windows(2).position(|w| w == pair.as_slice()).unwrap();
            v.drain(pos..pos + 2);
            assert!(askpass_facts(&argv(&v)).is_err(), "{missing} must be required");
        }
        // A destination carrying a user is refused (the user must come from -l).
        let mut v = password.to_vec();
        *v.last_mut().unwrap() = "root@box.test";
        assert!(askpass_facts(&argv(&v)).is_err());
    }

    #[test]
    fn dash_f_none_and_identity_agent_none_are_allowed_once_and_nothing_else_like_them() {
        let ok = |opts: &[&str]| {
            let mut a: Vec<String> = vec!["ssh".into(), "-tt".into()];
            for o in opts {
                a.push((*o).into());
            }
            a.push("--".into());
            a.push("h".into());
            validate_ssh_spawn("/usr/bin/ssh", &a, &HashMap::new()).is_ok()
        };
        assert!(ok(&["-F", "none"]));
        assert!(!ok(&["-F", "None"]));
        assert!(!ok(&["-F", "relative.conf"]));
        assert!(ok(&["-o", "IdentityAgent=none"]));
        assert!(!ok(&["-o", "IdentityAgent=/tmp/agent.sock"]));
        assert!(!ok(&["-o", "IdentityAgent=none", "-o", "IdentityAgent=none"]));
    }

    fn env(map: &[(&str, &str)]) -> HashMap<String, String> {
        map.iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn accepts_builder_and_driver_order() {
        let builder = vec![
            "ssh", "-tt", "-l", "alice", "-p", "22", "-F", "/tmp/cfg", "-o",
            "UserKnownHostsFile=/tmp/kh", "-i", "/tmp/id", "-o", "IdentitiesOnly=yes", "--",
            "example.com",
        ];
        let driver = vec![
            "ssh", "-tt", "-F", "/tmp/cfg", "-o", "UserKnownHostsFile=/tmp/kh", "-i", "/tmp/id",
            "-o", "IdentitiesOnly=yes", "-p", "2222", "--", "root@127.0.0.1",
        ];
        for argv in [builder, driver] {
            let a: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
            assert!(validate_ssh_spawn("/usr/bin/ssh", &a, &env(&[("TERM", "xterm-256color")])).is_ok());
        }
    }

    #[test]
    fn preferred_authentications_is_allowed_for_password_and_publickey_once_and_nothing_else() {
        let ok = |auth: &str| {
            let a: Vec<String> = ["ssh", "-tt", "-l", "u", "-o", auth, "--", "example.com"].iter().map(|s| s.to_string()).collect();
            validate_ssh_spawn("/usr/bin/ssh", &a, &env(&[("TERM", "xterm-256color")])).is_ok()
        };
        assert!(ok("PreferredAuthentications=password"));
        assert!(ok("PreferredAuthentications=publickey"));
        assert!(!ok("PreferredAuthentications=keyboard-interactive"));
        assert!(!ok("PreferredAuthentications=password,publickey"));
        assert!(!ok("PubkeyAuthentication=no"));
        let twice: Vec<String> = ["ssh", "-tt", "-o", "PreferredAuthentications=password", "-o", "PreferredAuthentications=publickey", "--", "h"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(validate_ssh_spawn("/usr/bin/ssh", &twice, &HashMap::new()).is_err());
    }

    #[test]
    fn number_of_password_prompts_is_allowed_only_as_two_and_only_once() {
        let check = |opts: &[&str]| {
            let mut a: Vec<String> = vec!["ssh".into(), "-tt".into()];
            for o in opts {
                a.push("-o".into());
                a.push((*o).into());
            }
            a.push("--".into());
            a.push("h".into());
            validate_ssh_spawn("/usr/bin/ssh", &a, &HashMap::new()).is_ok()
        };
        assert!(check(&["NumberOfPasswordPrompts=2"]));
        assert!(!check(&["NumberOfPasswordPrompts=3"]));
        assert!(!check(&["NumberOfPasswordPrompts=1"]));
        assert!(!check(&["NumberOfPasswordPrompts=2", "NumberOfPasswordPrompts=2"]));
    }

    #[test]
    fn rejects_forbidden_programs_and_options() {
        assert!(validate_ssh_spawn("/bin/sh", &vec![], &HashMap::new()).is_err());

        for bad in [
            vec!["ssh", "-tt", "-A", "--", "example.com"],
            vec!["ssh", "-tt", "-L", "8080:localhost:80", "--", "example.com"],
            vec!["ssh", "-tt", "-oProxyCommand=evil", "--", "example.com"],
            vec!["ssh", "-tt", "-o", "StrictHostKeyChecking=no", "--", "example.com"],
            vec!["ssh", "-tt", "-o", "UserKnownHostsFile=/dev/null", "--", "example.com"],
            vec!["ssh", "-tt", "--"],
        ] {
            let a: Vec<String> = bad.iter().map(|s| s.to_string()).collect();
            assert_eq!(
                validate_ssh_spawn("/usr/bin/ssh", &a, &HashMap::new()),
                Err(ssh_option_rejected()),
                "should reject {a:?}"
            );
        }
        let base = vec!["ssh", "-tt", "--", "example.com"];
        let a: Vec<String> = base.iter().map(|s| s.to_string()).collect();
        assert!(validate_ssh_spawn("/usr/bin/ssh", &a, &HashMap::new()).is_ok());
    }

    // The same fixture as src/core/ssh-args.test.ts, so the TS builder and the
    // Rust validator cannot drift.
    #[test]
    fn matches_shared_fixture() {
        #[derive(serde::Deserialize)]
        struct Case {
            argv: Vec<String>,
            error: Option<String>,
        }
        #[derive(serde::Deserialize)]
        struct Fixture {
            cases: Vec<Case>,
        }
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../tests/fixtures/ssh-args.json")).unwrap();
        for case in fixture.cases {
            let result = validate_ssh_spawn("/usr/bin/ssh", &case.argv, &HashMap::new());
            match case.error {
                None => assert!(result.is_ok(), "expected accept for {:?}", case.argv),
                Some(_) => assert!(result.is_err(), "expected reject for {:?}", case.argv),
            }
        }
    }

    #[test]
    fn a_caller_can_never_name_local_command_options_the_helper_adds_its_own() {
        for option in ["PermitLocalCommand=yes", "LocalCommand=/tmp/x", "LocalCommand=remote-hub-connected"] {
            let a: Vec<String> = ["ssh", "-tt", "-o", option, "--", "example.com"].iter().map(|s| s.to_string()).collect();
            assert!(validate_ssh_spawn("/usr/bin/ssh", &a, &env(&[("TERM", "xterm-256color")])).is_err(), "{option}");
        }
    }

    #[test]
    fn an_sftp_argv_is_the_session_argv_with_capital_t_and_no_command_and_the_helper_adds_the_subsystem() {
        let sent = argv(&["ssh", "-T", "-l", "root", "-F", "none", "-o", "PreferredAuthentications=password", "-o", "NumberOfPasswordPrompts=2", "--", "box.test"]);
        let plain = split_sftp_argv(&sent).unwrap();
        assert_eq!(plain[1], "-tt");
        assert!(validate_ssh_spawn("/usr/bin/ssh", &plain, &HashMap::new()).is_ok());
        let fin = sftp_final_argv(&sent, &argv(&["-o", "ConnectTimeout=20"]));
        assert_eq!(fin, argv(&["ssh", "-T", "-l", "root", "-F", "none", "-o", "PreferredAuthentications=password", "-o", "NumberOfPasswordPrompts=2", "-o", "ConnectTimeout=20", "-s", "--", "box.test", "sftp"]));
        // A command word, a missing "--", a pty or another program shape is refused.
        for bad in [
            vec!["ssh", "-T", "-l", "root", "--", "box.test", "sftp"],
            vec!["ssh", "-T", "-l", "root", "--", "box.test", "rm -rf /"],
            vec!["ssh", "-tt", "-l", "root", "--", "box.test"],
            vec!["ssh", "-T", "-l", "root", "box.test"],
            vec!["ssh", "-T", "--"],
            vec!["sftp", "-T", "--", "box.test"],
        ] {
            let ok = split_sftp_argv(&argv(&bad)).and_then(|plain| validate_ssh_spawn("/usr/bin/ssh", &plain, &HashMap::new()));
            assert!(ok.is_err(), "{bad:?}");
        }
        // Options that would weaken the host-key check or run something locally never pass validation.
        for option in ["StrictHostKeyChecking=no", "StrictHostKeyChecking=accept-new", "ProxyCommand=sh", "UserKnownHostsFile=/dev/null", "LocalCommand=id", "BatchMode=yes"] {
            let plain = split_sftp_argv(&argv(&["ssh", "-T", "-o", option, "--", "box.test"])).unwrap();
            assert!(validate_ssh_spawn("/usr/bin/ssh", &plain, &HashMap::new()).is_err(), "{option}");
        }
    }

    #[test]
    fn a_session_without_a_saved_secret_always_asks_about_a_new_host_key() {
        let sent = argv(&["ssh", "-tt", "-l", "root", "-p", "2222", "-F", "/home/u/.ssh/config", "--", "box.test"]);
        assert_eq!(with_plain_session_options(&sent), argv(&["ssh", "-tt", "-l", "root", "-p", "2222", "-F", "/home/u/.ssh/config", "-o", "StrictHostKeyChecking=ask", "--", "box.test"]));
        assert_eq!(with_plain_session_options(&argv(&["ssh", "-tt", "--", "box.test"])), argv(&["ssh", "-tt", "-o", "StrictHostKeyChecking=ask", "--", "box.test"]));
        // The client itself can never send that option, or a weaker one.
        for option in ["StrictHostKeyChecking=ask", "StrictHostKeyChecking=no", "StrictHostKeyChecking=accept-new"] {
            assert!(validate_ssh_spawn("/usr/bin/ssh", &argv(&["ssh", "-tt", "-o", option, "--", "box.test"]), &HashMap::new()).is_err(), "{option}");
        }
    }

    #[test]
    fn a_channel_without_a_saved_secret_chooses_no_host_key_file_and_no_method() {
        let ok = |parts: &[&str]| sftp_agent_argv_ok(&split_sftp_argv(&argv(parts)).unwrap());
        assert!(ok(&["ssh", "-T", "-l", "root", "-p", "2222", "--", "box.test"]));
        assert!(ok(&["ssh", "-T", "-i", "/keys/id", "-o", "IdentitiesOnly=yes", "--", "box.test"]));
        assert!(ok(&["ssh", "-T", "-F", "/home/u/.ssh/config", "--", "box.test"]));
        assert!(!ok(&["ssh", "-T", "-o", "UserKnownHostsFile=/tmp/k", "--", "box.test"]));
        assert!(!ok(&["ssh", "-T", "-o", "PreferredAuthentications=password", "--", "box.test"]));
        assert!(!ok(&["ssh", "-T", "-F", "none", "--", "box.test"]), "-F none belongs to a saved secret");
        assert!(SFTP_AGENT_OPTIONS.contains(&"StrictHostKeyChecking=yes") && SFTP_AGENT_OPTIONS.contains(&"BatchMode=yes"));
    }

    #[test]
    fn an_exec_argv_is_ssh_dash_capital_t_the_session_options_and_exactly_one_command_word() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<String>>();
        let (plain, command) = split_exec_argv(&a(&["ssh", "-T", "-l", "u", "--", "h", "ls -la /tmp; echo $HOME"])).unwrap();
        assert_eq!(plain, a(&["ssh", "-tt", "-l", "u", "--", "h"]));
        assert_eq!(command, "ls -la /tmp; echo $HOME", "the command is one word, untouched: the remote shell parses it");
        for bad in [
            &["ssh", "-tt", "--", "h", "id"][..],
            &["ssh", "-T", "--", "h"][..],
            &["ssh", "-T", "h", "id"][..],
            &["ssh", "-T", "--", "h", ""][..],
            &["ssh", "-T", "--", "h", "a\0b"][..],
            &["sh", "-T", "--", "h", "id"][..],
        ] {
            assert!(split_exec_argv(&a(bad)).is_err(), "{bad:?}");
        }
        let long = "x".repeat(EXEC_COMMAND_MAX + 1);
        assert!(split_exec_argv(&["ssh".to_string(), "-T".to_string(), "--".to_string(), "h".to_string(), long]).is_err());
        let exact = "x".repeat(EXEC_COMMAND_MAX);
        assert!(split_exec_argv(&["ssh".to_string(), "-T".to_string(), "--".to_string(), "h".to_string(), exact]).is_ok());
    }
}

#[cfg(test)]
mod reverse_relay_tests {
    use super::*;

    #[test]
    fn one_forward_is_pinned_to_loopback_on_both_sides() {
        let argv = ["ssh", "-tt", "-l", "user", "--", "linux.test"].map(str::to_owned);
        let result = with_reverse_relay(&argv, 8080, 18080).unwrap();
        assert_eq!(result, [
            "ssh", "-tt", "-l", "user", "-F", "none", "-S", "none", "-o", "ExitOnForwardFailure=yes",
            "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2",
            "-R", "127.0.0.1:18080:127.0.0.1:8080", "--", "linux.test"
        ]);
    }

    #[test]
    fn relay_rejects_bad_ports_and_an_external_configuration() {
        let argv = ["ssh", "-tt", "-l", "user", "--", "linux.test"].map(str::to_owned);
        let config = ["ssh", "-tt", "-l", "user", "-F", "/tmp/ssh.conf", "--", "linux.test"].map(str::to_owned);
        assert!(with_reverse_relay(&argv, 0, 18080).is_err());
        assert!(with_reverse_relay(&argv, 8080, 1023).is_err());
        assert!(with_reverse_relay(&config, 8080, 18080).is_err());
        let mut uri = argv;
        *uri.last_mut().unwrap() = "ssh://other@linux.test:2222".to_owned();
        assert!(with_reverse_relay(&uri, 8080, 18080).is_err());
    }
}
