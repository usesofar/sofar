//! `sofar-core` — the native hook binary. Parses the shim argv grammar and
//! dispatches: the six hooks (2.5), the hidden `fold` conformance command
//! (2.3, D15), plain `status` (2.4, D14), plain `find` (4.5, D49), the
//! statusline (2.6), and the
//! drive-await hook and the pre-commit worker (felt-latency L5b). A shape
//! the TypeScript CLI owns exits 64 (`EX_USAGE`) so no caller can mistake it
//! for a handled hook; the `sofar` boot stub (rust-core 3.1, `cli/boot.ts`)
//! treats that exit as "run the TypeScript CLI instead" and announces itself
//! with `SOFAR_CORE_DISPATCHED=1`, under which the exit-64 diagnostics stay
//! silent — the stub's fallback is the answer, and a line here would land on
//! the user's terminal in front of it.

use std::io::{IsTerminal as _, Write as _};
use std::process::ExitCode;

use sofar_core::cli::Hook;
use sofar_core::cli::{Color, Declared, Dispatch, Owned, dispatch};
use sofar_core::fold_cli::{CmdResult, run_fold};
use sofar_core::hook::read_stdin;
use sofar_core::host::{for_host, with_declared};
use sofar_core::inline::{hand_back, hand_off, handed_back, hands_back, stop_quiet};
use sofar_core::post_tool::{handle_post_tool, handle_post_tool_failure};
use sofar_core::resolve::resolve_root;
use sofar_core::session_start::handle_session_start;
use sofar_core::status_cli::{run_status, with_update_notice};
use sofar_core::statusline::run_statusline;
use sofar_core::update_cache::refresh_due;
use sofar_core::user_prompt::{handle_session_end, handle_stop, handle_user_prompt, quiet_stop};

/// `mirror` in cli/index.ts: stdout verbatim, stderr with one trailing newline.
fn mirror(result: &CmdResult) -> ExitCode {
    if !result.stdout.is_empty() {
        let mut out = std::io::stdout().lock();
        if out
            .write_all(result.stdout.as_bytes())
            .and_then(|()| out.flush())
            .is_err()
        {
            return ExitCode::from(74);
        }
    }
    if !result.stderr.is_empty() {
        let mut err = std::io::stderr().lock();
        let _ = err.write_all(result.stderr.as_bytes());
        if !result.stderr.ends_with('\n') {
            let _ = err.write_all(b"\n");
        }
    }
    ExitCode::from(result.exit_code)
}

/// The stream colour ladder of `cli/ui/caps.ts` (`stdoutCaps` / `stderrCaps`):
/// `NO_COLOR` > `--no-color` > `FORCE_COLOR` > `--color` > (TTY && `TERM` !=
/// dumb). The ambient `CI` clause is dropped for a piped stream, so agents and
/// tests get plain bytes unless they opt in.
fn stream_color(flag: Color, is_tty: bool) -> bool {
    let env = |k: &str| std::env::var_os(k);
    let force = env("FORCE_COLOR");
    let no_color = env("NO_COLOR").is_some()
        || flag == Color::Off
        || force.as_deref().is_some_and(|v| v == "0");
    if no_color {
        return false;
    }
    let term_dumb = env("TERM").is_some_and(|t| t == "dumb");
    force.is_some()
        || flag == Color::Forced
        || (is_tty && !term_dumb)
        || (is_tty && env("CI").is_some())
}

/// The `unicode` capability of `detectCaps`: non-Windows is unicode unless
/// `TERM=linux`; Windows only in the modern hosts the list names.
fn unicode_supported() -> bool {
    let env = |k: &str| std::env::var_os(k);
    let term = env("TERM");
    if !cfg!(windows) {
        return term.as_deref().is_none_or(|t| t != "linux");
    }
    let truthy = |k: &str| env(k).is_some_and(|v| !v.is_empty());
    truthy("WT_SESSION")
        || truthy("TERMINUS_SUBLIME")
        || env("ConEmuTask").is_some_and(|v| v == "{cmd::Cmder}")
        || env("TERM_PROGRAM").is_some_and(|v| v == "Terminus-Sublime" || v == "vscode")
        || term
            .as_deref()
            .is_some_and(|t| t == "xterm-256color" || t == "alacritty")
        || env("TERMINAL_EMULATOR").is_some_and(|v| v == "JetBrains-JediTerm")
}

/// Under the `sofar` stub (rust-core 3.1) an exit 64 is handled by the
/// caller, so its diagnostic is omitted.
fn dispatched() -> bool {
    std::env::var_os("SOFAR_CORE_DISPATCHED").is_some()
}

fn not_ours(message: &str) -> ExitCode {
    if !dispatched() {
        eprintln!("sofar-core: {message}");
    }
    ExitCode::from(64)
}

/// `Stop` and `SessionEnd`: a payload that may carry an in-band write-back is
/// handed back to the TypeScript engine, which files it (r4-fixes A1); every
/// other one is the core's.
fn closing_hook(
    hook: Hook,
    root: Option<&std::path::Path>,
    host: Option<Declared>,
    handler: fn(&std::path::Path, &str) -> CmdResult,
) -> ExitCode {
    let root = resolve_root(root);
    let input = read_stdin();
    // The quiet Stop (invisible-layer D1) answers silent at once; a block to
    // file or a write-back to derive goes to the TypeScript engine after it.
    if matches!(hook, Hook::Stop) && stop_quiet() {
        let carries = with_declared(host, || hands_back(hook, &root, &input));
        let owes = std::cell::Cell::new(false);
        let result = for_host(hook, host, &input, |input| {
            owes.set(!carries && quiet_stop(&root, input));
            CmdResult {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
            }
        });
        if carries || owes.get() {
            let _ = hand_off(hook, &root, &input, host);
        }
        return mirror(&result);
    }
    if let Some(result) = handed_back(hook, &root, &input, host) {
        return mirror(&result);
    }
    mirror(&for_host(hook, host, &input, |input| handler(&root, input)))
}

/// Every other hook served through the host dialect (`forHost`).
fn hosted_hook(
    hook: Hook,
    root: Option<&std::path::Path>,
    host: Option<Declared>,
    handler: fn(&std::path::Path, &str) -> CmdResult,
) -> ExitCode {
    let root = resolve_root(root);
    mirror(&for_host(hook, host, &read_stdin(), |input| {
        handler(&root, input)
    }))
}

#[allow(clippy::too_many_lines, reason = "one arm per owned argv shape")]
fn main() -> ExitCode {
    match dispatch(std::env::args_os().skip(1)) {
        Dispatch::Owned(Owned::Fold { args }) => mirror(&run_fold(&args)),
        Dispatch::Owned(Owned::Status { slug, root, color }) => {
            if stream_color(color, std::io::stdout().is_terminal()) {
                // Styled status is the TypeScript layout grammar's (D14).
                return not_ours(
                    "styled `status` is rendered by the `sofar` CLI — pipe it or pass --no-color",
                );
            }
            let result = run_status(&resolve_root(root.as_deref()), slug.as_deref());
            mirror(&with_update_notice(
                result,
                stream_color(color, std::io::stderr().is_terminal()),
                unicode_supported(),
            ))
        }
        Dispatch::Owned(Owned::Find {
            seed,
            hops,
            initiative,
            root,
            color,
        }) => {
            if stream_color(color, std::io::stdout().is_terminal()) {
                // Styled find is the TypeScript layout grammar's, as status is.
                return not_ours(
                    "styled `find` is rendered by the `sofar` CLI — pipe it or pass --no-color",
                );
            }
            mirror(&sofar_core::find_cli::run_find(
                &resolve_root(root.as_deref()),
                &seed,
                // `Number(digits)`: a run too long for f64 is Infinity, as in JS.
                hops.map(|h| h.parse::<f64>().unwrap_or(f64::INFINITY)),
                initiative.as_deref(),
            ))
        }
        Dispatch::Owned(Owned::Event {
            hook: Hook::PostToolBatch,
            root,
            host: None,
        }) => {
            let root = resolve_root(root.as_deref());
            mirror(&sofar_core::post_tool::handle_post_tool_batch(
                &root,
                &read_stdin(),
            ))
        }
        // Claude Code only (r4-fixes A4): Codex has no PostToolBatch, and no
        // Codex shim names it.
        Dispatch::Owned(Owned::Event {
            hook: Hook::PostToolBatch,
            host: Some(_),
            ..
        }) => not_ours("post-tool-batch has no declared host — use the `sofar` CLI"),
        Dispatch::Owned(Owned::Event {
            hook: Hook::DriveAwait,
            root,
            host: None,
        }) => {
            // The wait is TypeScript's (felt-latency L5b): the core only says
            // "this Bash call started no run", the answer to nearly every one.
            let root = resolve_root(root.as_deref());
            let input = read_stdin();
            if !sofar_core::drive_await::awaits(&input) {
                return ExitCode::SUCCESS;
            }
            match hand_back(Hook::DriveAwait, &root, &input, None) {
                Some(result) => mirror(&result),
                None => ExitCode::SUCCESS,
            }
        }
        // Claude Code's rewake hook only: no Codex shim names it.
        Dispatch::Owned(Owned::Event {
            hook: Hook::DriveAwait,
            host: Some(_),
            ..
        }) => not_ours("drive-await has no declared host — use the `sofar` CLI"),
        Dispatch::Owned(Owned::CheckStaged { root }) => {
            match sofar_core::git_hooks::check_staged(root.as_deref()) {
                Some(result) => mirror(&result),
                // The shim runs `sofar check --staged` on this exit; no line.
                None => ExitCode::from(64),
            }
        }
        Dispatch::Owned(Owned::Event { hook, root, host }) => {
            let root = root.as_deref();
            match hook {
                Hook::SessionStart => hosted_hook(hook, root, host, handle_session_start),
                Hook::PostTool => hosted_hook(hook, root, host, handle_post_tool),
                Hook::PostToolFailure => hosted_hook(hook, root, host, handle_post_tool_failure),
                Hook::PreTool => {
                    hosted_hook(hook, root, host, sofar_core::read_rewrite::handle_pre_tool)
                }
                Hook::UserPrompt => hosted_hook(hook, root, host, handle_user_prompt),
                Hook::Stop => closing_hook(hook, root, host, handle_stop),
                Hook::SessionEnd => closing_hook(hook, root, host, handle_session_end),
                Hook::PostToolBatch | Hook::DriveAwait => unreachable!("matched above"),
            }
        }
        Dispatch::Owned(Owned::Statusline { root, color }) => {
            // Run from settings with no stub in front (felt-latency L5b), a due
            // update claim is the stub's to make: exit 64 before reading stdin,
            // and the entry's `|| sofar statusline` renders and claims.
            if !dispatched() && refresh_due(sofar_core::date::now_ms()) {
                return ExitCode::from(64);
            }
            // Styled by default (the status bar renders ANSI even piped);
            // `--no-color` or NO_COLOR present opts back into plain (D7).
            let plain = color == Color::Off || std::env::var_os("NO_COLOR").is_some();
            let line = run_statusline(&resolve_root(root.as_deref()), &read_stdin(), !plain);
            mirror(&CmdResult {
                exit_code: 0,
                stdout: if line.is_empty() {
                    String::new()
                } else {
                    format!("{line}\n")
                },
                stderr: String::new(),
            })
        }
        Dispatch::NotOurs => not_ours("not a hook shape this binary owns — use the `sofar` CLI"),
    }
}
