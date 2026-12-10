//! Shell quoting shared by session resume commands.
//!
//! Session2md only displays/copies resume commands; it never launches a
//! terminal itself (product boundary), so the terminal-launching code from
//! upstream is intentionally not ported.

/// POSIX single-quote escaping.
///
/// Single quotes are required: inside double quotes `$(...)`, backticks and
/// `$VAR` still expand, and the quoted value is a project directory taken from
/// session history. Single quotes suppress all expansion; the only special case
/// is the quote itself, represented with the `'\''` close-escape-reopen idiom.
pub(crate) fn shell_escape(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::shell_escape;

    #[test]
    fn shell_escape_neutralizes_command_substitution_in_directory_names() {
        assert_eq!(shell_escape("/tmp/$(id -un)"), "'/tmp/$(id -un)'");
        assert_eq!(shell_escape("/tmp/`id -un`"), "'/tmp/`id -un`'");
        assert_eq!(shell_escape("/tmp/$HOME"), "'/tmp/$HOME'");
    }

    #[test]
    fn shell_escape_handles_single_quotes() {
        assert_eq!(shell_escape("it's"), r#"'it'\''s'"#);
    }
}
