use cfg_aliases::cfg_aliases;

fn main() {
    cfg_aliases! {
        // Linux desktops, excluding OpenHarmony; matches the alias of the
        // same name in the mail repository's build scripts, so the ported
        // modules keep their conditions.
        linux_desktop: { all(target_os = "linux", not(target_env = "ohos")) },
    }
}
