//! Small helpers the ported agent modules take from the Flectar Mail shell:
//! shell quoting and the Flatpak id of the running package (from
//! `src/agents/mod.rs`), and the shell-file name guard (from
//! `src/documents.rs`).

/// A word for the user's shell: quoted when it needs to be. The tools use it
/// in the command that shares a folder with the Flatpak.
pub(crate) fn shell_word(word: &str) -> String {
    let plain = !word.is_empty()
        && word
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "/._-=:@+,".contains(c));
    if plain {
        word.to_owned()
    } else if cfg!(windows) {
        // Windows paths can't hold quotes, so double quotes always do.
        format!("\"{word}\"")
    } else {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

/// The id of the app in the Flatpak, or `None` outside it. A pynode-mail
/// Flatpak would get its own id here; until one exists, the id of Flectar
/// Mail's Flatpak keeps the share commands right for a server running inside
/// it.
pub(crate) fn flatpak_id() -> Option<String> {
    #[cfg(linux_desktop)]
    {
        if let Some(id) = std::env::var("FLATPAK_ID").ok().filter(|id| !id.is_empty()) {
            return Some(id);
        }
        if std::path::Path::new("/.flatpak-info").exists() {
            return Some("com.flectar.mail".to_owned());
        }
    }
    None
}

/// Types of file Windows Explorer reads just by showing the folder one is
/// in. Some point at another computer's share, which Explorer then signs in
/// to as the user, handing it a hash of their password. CVE-2025-24054 did
/// this with a library description. Outlook blocks most of these types.
const SHELL_FILE_TYPES: &[&str] = &[
    "desktopthemepack",
    "library-ms",
    "lnk",
    "scf",
    "search-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "theme",
    "themepack",
    "url",
    "website",
];

/// `name`, with `.download` added when it names a shell file, as browsers
/// save one, so Windows keeps it as an ordinary file. Windows drops trailing
/// dots and spaces from a name, so they don't hide the type.
pub(crate) fn without_shell_type(name: &str) -> String {
    let trimmed = name.trim_end_matches(['.', ' ']);
    let shell = trimmed.rsplit_once('.').is_some_and(|(_, extension)| {
        SHELL_FILE_TYPES
            .iter()
            .any(|shell| extension.eq_ignore_ascii_case(shell))
    });
    if shell {
        format!("{trimmed}.download")
    } else {
        name.to_owned()
    }
}
