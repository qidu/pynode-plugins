//! pynode_mail: a standalone MCP server for the user's mail, contacts and
//! calendar, built on flectar-mail-core. No GUI: an agent's app starts it on
//! stdio, and it serves the tool surface Flectar Mail's agent access defines,
//! against a mail profile it owns itself.
//!
//! Usage:
//!   pynode_mail [--profile DIR | --flectar-profile]
//!       Serve MCP on stdio. The profile is DIR, Flectar Mail's own profile
//!       (don't run both against it at once), or a profile of the server's
//!       own in the platform's data directory.
//!   pynode_mail agent-access [on|off|status] [--allow WHAT] [--deny WHAT] [profile flags]
//!       Read or change what agents may do. WHAT is one of: drafts, attach,
//!       save, mark, move, label.
//!   pynode_mail account list [profile flags]
//!       The accounts of the profile, as JSON.
//!   pynode_mail account add --email ADDR [--protocol imap|pop3|jmap]
//!       [--imap HOST[:PORT]] [--smtp HOST[:PORT] | --no-smtp]
//!       [--jmap-url URL] [--username NAME] [--name NAME] [--starttls]
//!       [--password PASS] [profile flags]
//!       Add an account, discovering its servers when they're not given.
//!       The password comes from --password or PYNODE_MAIL_PASSWORD, is
//!       checked against the servers, and lives in the operating system's
//!       keychain.
//!   pynode_mail account import FILE... [profile flags]
//!       Import mbox files, maildirs, .eml files and ZIP archives of them
//!       into the profile's local mail — mail that lives only on this
//!       device, such as a Unix mail spool (/var/mail/$USER). No server
//!       and no keychain are involved.

mod mcp;
mod protocol;
mod recipient_field;
mod sandbox;
mod server;
mod tools;
mod util;

use flectar_mail_core::{
    Core,
    accounts::{autoconfig, credentials::SystemCredentialStore},
    config::Paths,
    error::CoreError,
    mail_import::{
        self, ChosenFile, Destination, MailImportProgress, MailImportRequest,
    },
    models::{AddPasswordAccountArgs, ConnectionSecurity, MailConnectionSettings, MailProtocol},
    oauth::redirect::LoopbackRedirectBroker,
};
use rmcp::ServiceExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

const USAGE: &str = "pynode_mail — MCP server for the user's mail, contacts and calendar

Usage:
  pynode_mail [--profile DIR | --flectar-profile]
  pynode_mail agent-access [on|off|status] [--allow WHAT] [--deny WHAT] [profile flags]
  pynode_mail account list [profile flags]
  pynode_mail account add --email ADDR [options] [profile flags]
  pynode_mail account import FILE... [profile flags]

Profile:
  --profile DIR       Use DIR as the profile (mail store) directory.
  --flectar-profile   Use Flectar Mail's own profile. Do not run while Flectar
                      Mail is running: one profile has one sync engine.
  Without either, the server keeps a profile of its own in the platform's
  data directory. PYNODE_MAIL_PROFILE also names a profile directory.

agent-access:
  on|off              Enable or disable agent access. Reading is the only
                      right access itself gives.
  status              Print the current agent access as JSON (the default).
  --allow WHAT        Also grant: drafts (write drafts), attach (attach the
                      user's files), save (save attachments), mark (mark
                      read/flagged), move (move messages), label (edit labels).
  --deny WHAT         Take a grant back.

account add:
  --email ADDR        The account's address (required).
  --protocol P        imap (the default), pop3 or jmap.
  --imap HOST[:PORT]  The incoming server. Discovered from the address when
                      not given (ports 993, or 143 with --starttls).
  --smtp HOST[:PORT]  The outgoing server (ports 465, or 587 with --starttls),
                      discovered like the incoming one.
  --no-smtp           The account only receives mail.
  --jmap-url URL      The JMAP session URL (protocol jmap; discovered when
                      not given).
  --username NAME     The sign-in name (default: the address, or the one the
                      discovered configuration names).
  --name NAME         The owner's name, shown to people the account writes to.
  --starttls          STARTTLS instead of TLS from the first byte.
  --plain             No encryption (ports 143 and 25), for a server on this
                      machine, such as a test Dovecot. Password sign-in only.
  --password PASS     The account's password. PYNODE_MAIL_PASSWORD works too,
                      and keeps it out of the command line. The password is
                      checked against the servers and stored in the operating
                      system's keychain.

account import:
  FILE...             mbox files (with or without an extension), maildirs,
                      .eml files, .msg files, and ZIP archives of them.
                      Each mbox file becomes a folder in the profile's
                      local mail — mail kept only on this device, such as a
                      Unix mail spool (/var/mail/$USER). Messages the local
                      mail already has are skipped, so an import can be run
                      again. No server and no keychain are involved.
";

/// The permissions `agent-access --allow` and `--deny` name.
const GRANTS: [&str; 6] = ["drafts", "attach", "save", "mark", "move", "label"];

struct Args {
    profile: Option<PathBuf>,
    flectar_profile: bool,
    command: Command,
}

enum Command {
    Serve,
    AgentAccess {
        switch: Option<bool>,
        allow: Vec<String>,
        deny: Vec<String>,
    },
    AccountList,
    AccountAdd(AccountAdd),
    AccountImport { files: Vec<PathBuf> },
}

/// What `account add` gathered; servers not given are discovered from the
/// address.
struct AccountAdd {
    email: String,
    password: Option<String>,
    username: Option<String>,
    display_name: Option<String>,
    protocol: MailProtocol,
    imap: Option<String>,
    smtp: Option<String>,
    no_smtp: bool,
    starttls: bool,
    plain: bool,
    jmap_url: Option<String>,
}

fn parse_args() -> Result<Args, String> {
    let mut profile = None;
    let mut flectar_profile = false;
    let mut command = Command::Serve;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut at = 0;
    while at < args.len() {
        match args[at].as_str() {
            "--profile" => {
                at += 1;
                let dir = args.get(at).ok_or("--profile takes a directory")?;
                profile = Some(PathBuf::from(dir));
            }
            "--flectar-profile" => flectar_profile = true,
            "agent-access" => {
                let mut switch = None;
                let mut allow = Vec::new();
                let mut deny = Vec::new();
                at += 1;
                while at < args.len() {
                    match args[at].as_str() {
                        "on" => switch = Some(true),
                        "off" => switch = Some(false),
                        "status" => {}
                        flag @ ("--allow" | "--deny") => {
                            at += 1;
                            let what = args.get(at).ok_or("{flag} takes a name")?.clone();
                            if !GRANTS.contains(&what.as_str()) {
                                return Err(format!(
                                    "unknown permission {what:?}; one of: {}",
                                    GRANTS.join(", ")
                                ));
                            }
                            if flag == "--allow" {
                                allow.push(what);
                            } else {
                                deny.push(what);
                            }
                        }
                        "--profile" => {
                            at += 1;
                            let dir = args.get(at).ok_or("--profile takes a directory")?;
                            profile = Some(PathBuf::from(dir));
                        }
                        "--flectar-profile" => flectar_profile = true,
                        other => return Err(format!("unknown argument {other:?}")),
                    }
                    at += 1;
                }
                command = Command::AgentAccess { switch, allow, deny };
            }
            "account" => {
                at += 1;
                let Some(action) = args.get(at).map(String::as_str) else {
                    return Err("account takes list, add or import".into());
                };
                match action {
                    "list" => command = Command::AccountList,
                    "add" => {
                        let mut add = AccountAdd {
                            email: String::new(),
                            password: None,
                            username: None,
                            display_name: None,
                            protocol: MailProtocol::Imap,
                            imap: None,
                            smtp: None,
                            no_smtp: false,
                            starttls: false,
                            plain: false,
                            jmap_url: None,
                        };
                        at += 1;
                        while at < args.len() {
                            macro_rules! value {
                                ($flag:literal) => {{
                                    at += 1;
                                    args.get(at)
                                        .cloned()
                                        .ok_or_else(|| format!("{} takes a value", $flag))?
                                }};
                            }
                            match args[at].as_str() {
                                "--email" => add.email = value!("--email"),
                                "--password" => add.password = Some(value!("--password")),
                                "--username" => add.username = Some(value!("--username")),
                                "--name" => add.display_name = Some(value!("--name")),
                                "--imap" => add.imap = Some(value!("--imap")),
                                "--smtp" => add.smtp = Some(value!("--smtp")),
                                "--jmap-url" => add.jmap_url = Some(value!("--jmap-url")),
                                "--no-smtp" => add.no_smtp = true,
                                "--starttls" => add.starttls = true,
                                "--plain" => add.plain = true,
                                "--protocol" => {
                                    add.protocol = match value!("--protocol").as_str() {
                                        "imap" => MailProtocol::Imap,
                                        "pop3" => MailProtocol::Pop3,
                                        "jmap" => MailProtocol::Jmap,
                                        other => {
                                            return Err(format!(
                                                "unknown protocol {other:?}; one of: imap, pop3, jmap"
                                            ));
                                        }
                                    };
                                }
                                "--profile" => {
                                    let dir = value!("--profile");
                                    profile = Some(PathBuf::from(dir));
                                }
                                "--flectar-profile" => flectar_profile = true,
                                other => return Err(format!("unknown argument {other:?}")),
                            }
                            at += 1;
                        }
                        if add.email.trim().is_empty() {
                            return Err("account add takes --email".into());
                        }
                        if add.plain && add.starttls {
                            return Err("--plain and --starttls exclude each other".into());
                        }
                        command = Command::AccountAdd(add);
                    }
                    "import" => {
                        let mut files = Vec::new();
                        at += 1;
                        while at < args.len() {
                            match args[at].as_str() {
                                "--profile" => {
                                    at += 1;
                                    let dir = args.get(at).ok_or("--profile takes a directory")?;
                                    profile = Some(PathBuf::from(dir));
                                }
                                "--flectar-profile" => flectar_profile = true,
                                flag if flag.starts_with('-') => {
                                    return Err(format!("unknown argument {flag:?}"));
                                }
                                file => files.push(PathBuf::from(file)),
                            }
                            at += 1;
                        }
                        if files.is_empty() {
                            return Err("account import takes at least one file".into());
                        }
                        for file in &files {
                            if !file.is_file() {
                                return Err(format!("{} isn't a readable file", file.display()));
                            }
                        }
                        command = Command::AccountImport { files };
                    }
                    other => return Err(format!("unknown account action {other:?}")),
                }
            }
            "-h" | "--help" => {
                print!("{USAGE}");
                std::process::exit(0);
            }
            other => return Err(format!("unknown argument {other:?}")),
        }
        at += 1;
    }
    if profile.is_some() && flectar_profile {
        return Err("--profile and --flectar-profile exclude each other".into());
    }
    Ok(Args {
        profile,
        flectar_profile,
        command,
    })
}

/// The profile the flags name: an explicit directory, Flectar Mail's own, or
/// one of the server's own in the platform's data directory.
fn paths(args: &Args) -> Result<Paths, CoreError> {
    if let Some(dir) = args
        .profile
        .clone()
        .or_else(|| std::env::var_os("PYNODE_MAIL_PROFILE").map(PathBuf::from))
    {
        return Ok(Paths::new(dir.clone(), dir.join("cache")));
    }
    if args.flectar_profile {
        return Paths::default_dirs();
    }
    let data_root = dirs::data_dir().ok_or_else(|| {
        CoreError::Other("the operating system has no application data directory".into())
    })?;
    let cache_root = dirs::cache_dir().ok_or_else(|| {
        CoreError::Other("the operating system has no application cache directory".into())
    })?;
    Ok(Paths::new(
        data_root.join("pynode-mail"),
        cache_root.join("pynode-mail"),
    ))
}

/// Starts the core on the profile, with the operating system's keychain as
/// the credential store and the loopback OAuth redirect broker, and starts
/// the account workers at once, as a host without a window does.
async fn start_core(paths: Paths) -> Result<Arc<Core>, CoreError> {
    let credentials = Arc::new(SystemCredentialStore::for_profile(&paths));
    let core = Arc::new(
        Core::start_mail_ui_with_platform(
            paths,
            credentials,
            Arc::new(LoopbackRedirectBroker::default()),
        )
        .await?,
    );
    core.start_accounts_now().await;
    // Copies of files agents attached, left by a run that stopped before the
    // drafts kept their own.
    server::remove_left_copies(&core.agent_file_copies_dir());
    Ok(core)
}

fn grant(access: &mut flectar_mail_core::models::AgentAccess, what: &str, on: bool) {
    match what {
        "drafts" => access.can_write_drafts = on,
        "attach" => access.can_attach_files = on,
        "save" => access.can_save_attachments = on,
        "mark" => access.can_mark = on,
        "move" => access.can_move = on,
        "label" => access.can_label = on,
        _ => unreachable!("checked against GRANTS"),
    }
}

async fn agent_access(
    core: &Core,
    switch: Option<bool>,
    allow: Vec<String>,
    deny: Vec<String>,
) -> Result<(), CoreError> {
    let access = core
        .update_agent_access(move |access| {
            if let Some(on) = switch {
                access.enabled = on;
            }
            for what in &allow {
                grant(access, what, true);
            }
            for what in &deny {
                grant(access, what, false);
            }
        })
        .await?;
    println!(
        "{}",
        serde_json::to_string_pretty(&access).map_err(|e| CoreError::Other(e.to_string()))?
    );
    Ok(())
}

async fn account_list(core: &Core) -> Result<(), CoreError> {
    let accounts = core.list_accounts().await?;
    println!(
        "{}",
        serde_json::to_string_pretty(&accounts).map_err(|e| CoreError::Other(e.to_string()))?
    );
    Ok(())
}

/// `HOST` or `HOST:PORT`, with the port `default_port` when not given.
fn host_port(value: &str, default_port: u16) -> Result<(String, u16), CoreError> {
    match value.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => {
            let port = port.parse::<u16>().map_err(|_| {
                CoreError::Other(format!("{value:?} doesn't name a port between 1 and 65535"))
            })?;
            Ok((host.to_owned(), port))
        }
        _ => Ok((value.to_owned(), default_port)),
    }
}

/// The servers `add` names, or the ones autoconfig discovers for the address.
async fn resolve_servers(
    add: &AccountAdd,
) -> Result<(String, u16, String, u16, ConnectionSecurity, ConnectionSecurity, Option<String>, String), CoreError> {
    let security = if add.plain {
        // For a server on this machine, such as a test Dovecot: no
        // encryption, and password sign-in only (the core refuses OAuth
        // without encryption).
        ConnectionSecurity::None
    } else if add.starttls {
        ConnectionSecurity::Starttls
    } else {
        ConnectionSecurity::Tls
    };
    let (imap_default, smtp_default) = match (add.protocol, add.starttls, add.plain) {
        (MailProtocol::Pop3, false, false) => (995, 465),
        (MailProtocol::Pop3, _, _) => (110, 587),
        (_, _, true) => (143, 25),
        (_, true, false) => (143, 587),
        (_, false, false) => (993, 465),
    };
    // Explicit flags win; what's missing is discovered from the address.
    let needs_discovery = match add.protocol {
        MailProtocol::Jmap => add.jmap_url.is_none(),
        _ => add.imap.is_none() || (add.smtp.is_none() && !add.no_smtp),
    };
    let discovery = if needs_discovery {
        let found = autoconfig::discover(&add.email).await.ok_or_else(|| {
            CoreError::Other(format!(
                "no server settings could be discovered for {}; pass --imap and --smtp, or \
                 --jmap-url",
                add.email
            ))
        })?;
        if !found.trusted {
            eprintln!(
                "pynode_mail: these settings came over a channel that could have altered \
                 them; check them against the provider's documentation"
            );
        }
        Some(found)
    } else {
        None
    };
    let discovered_username = discovery.as_ref().and_then(|found| {
        found
            .incoming(add.protocol)
            .and_then(|server| server.username.clone())
    });
    if add.protocol == MailProtocol::Jmap {
        let jmap_url = match add.jmap_url.clone() {
            Some(url) => url,
            None => discovery
                .and_then(|found| found.jmap.map(|server| server.url))
                .ok_or_else(|| {
                    CoreError::Other(format!(
                        "no JMAP session URL could be discovered for {}; pass --jmap-url",
                        add.email
                    ))
                })?,
        };
        return Ok((String::new(), 0, String::new(), 0, security, security, discovered_username, jmap_url));
    }
    let (incoming_host, incoming_port) = match add.imap.as_deref() {
        Some(given) => host_port(given, imap_default)?,
        None => {
            let server = discovery
                .as_ref()
                .and_then(|found| found.incoming(add.protocol))
                .ok_or_else(|| {
                    CoreError::Other(format!(
                        "no {} server could be discovered for {}; pass --imap",
                        match add.protocol {
                            MailProtocol::Pop3 => "POP3",
                            _ => "IMAP",
                        },
                        add.email
                    ))
                })?;
            (server.host.clone(), server.port)
        }
    };
    let (smtp_host, smtp_port) = if add.no_smtp {
        (String::new(), 0)
    } else {
        match add.smtp.as_deref() {
            Some(given) => host_port(given, smtp_default)?,
            None => {
                let server = discovery
                    .as_ref()
                    .and_then(|found| found.smtp.as_ref())
                    .ok_or_else(|| {
                        CoreError::Other(format!(
                            "no SMTP server could be discovered for {}; pass --smtp, or \
                             --no-smtp for an account that only receives mail",
                            add.email
                        ))
                    })?;
                (server.host.clone(), server.port)
            }
        }
    };
    Ok((incoming_host, incoming_port, smtp_host, smtp_port, security, security, discovered_username, String::new()))
}

async fn account_add(core: &Core, add: AccountAdd) -> Result<(), CoreError> {
    let password = add
        .password
        .clone()
        .or_else(|| std::env::var("PYNODE_MAIL_PASSWORD").ok())
        .filter(|password| !password.is_empty())
        .ok_or_else(|| {
            CoreError::Other(
                "the account's password comes from --password or PYNODE_MAIL_PASSWORD".into(),
            )
        })?;
    let (incoming_host, incoming_port, smtp_host, smtp_port, incoming_security, smtp_security, discovered_username, jmap_url) =
        resolve_servers(&add).await?;
    let account = core
        .add_account_password(AddPasswordAccountArgs {
            email: add.email,
            display_name: add.display_name,
            username: add.username.or(discovered_username).unwrap_or_default(),
            password,
            mail_protocol: add.protocol,
            jmap_url,
            ews_url: String::new(),
            incoming_host,
            incoming_port,
            smtp_host,
            smtp_port,
            smtp_password: None,
            connection: MailConnectionSettings::new(incoming_security, smtp_security),
        })
        .await?;
    println!(
        "{}",
        serde_json::to_string_pretty(&account).map_err(|e| CoreError::Other(e.to_string()))?
    );
    Ok(())
}

/// Imports saved mail into the profile's local mail: mail kept only on
/// this device, which the first import creates. The report is printed as
/// JSON.
async fn account_import(core: &Core, files: Vec<PathBuf>) -> Result<(), CoreError> {
    let chosen: Vec<ChosenFile> = files.into_iter().map(ChosenFile::at).collect();
    let source = mail_import::scan_files(&chosen).map_err(|error| {
        CoreError::Other(format!("the files couldn't be read as saved mail: {error}"))
    })?;
    let folders: Vec<usize> = (0..source.folders.len()).collect();
    let (progress, _receiver) = tokio::sync::watch::channel(MailImportProgress::default());
    let report = core
        .import_mail(
            MailImportRequest {
                source,
                folders,
                destination: Destination::Local,
                parent_folder: None,
                loose_folder_name: "Imported".into(),
                own_addresses: Vec::new(),
            },
            progress,
            Arc::new(AtomicBool::new(false)),
        )
        .await?;
    let unreadable: Vec<serde_json::Value> = report
        .unreadable
        .iter()
        .map(|(folder, reason)| {
            serde_json::json!({ "folder": folder.join("/"), "reason": reason })
        })
        .collect();
    println!(
        "{}",
        serde_json::to_string_pretty(&serde_json::json!({
            "account_id": report.account_id,
            "folders": report.folders,
            "imported": report.imported,
            "already_present": report.already_present,
            "too_large": report.too_large,
            "unreadable": unreadable,
            "stopped": report.stopped,
            "refused": report.refused,
            "refusal": report.refusal,
        }))
        .map_err(|error| CoreError::Other(error.to_string()))?
    );
    Ok(())
}

#[tokio::main(flavor = "multi_thread")]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("PYNODE_MAIL_LOG")
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .with_writer(std::io::stderr)
        .init();
    let args = match parse_args() {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}\n\n{USAGE}");
            std::process::exit(2);
        }
    };
    let paths = match paths(&args) {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("pynode_mail: {error}");
            std::process::exit(1);
        }
    };
    let core = match start_core(paths).await {
        Ok(core) => core,
        Err(error) => {
            eprintln!("pynode_mail: the mail store couldn't start: {error}");
            std::process::exit(1);
        }
    };
    let code = match args.command {
        Command::AgentAccess {
            switch,
            allow,
            deny,
        } => match agent_access(&core, switch, allow, deny).await {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("pynode_mail: {error}");
                1
            }
        },
        Command::AccountList => match account_list(&core).await {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("pynode_mail: {error}");
                1
            }
        },
        Command::AccountAdd(add) => match account_add(&core, add).await {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("pynode_mail: {error}");
                1
            }
        },
        Command::AccountImport { files } => match account_import(&core, files).await {
            Ok(()) => 0,
            Err(error) => {
                eprintln!("pynode_mail: {error}");
                1
            }
        },
        Command::Serve => {
            let server = mcp::Mcp::new(core);
            match server.serve(rmcp::transport::stdio()).await {
                Ok(service) => match service.waiting().await {
                    Ok(_) => 0,
                    Err(error) => {
                        eprintln!("pynode_mail: {error}");
                        1
                    }
                },
                Err(error) => {
                    eprintln!("pynode_mail: couldn't start: {error}");
                    1
                }
            }
        }
    };
    std::process::exit(code);
}
