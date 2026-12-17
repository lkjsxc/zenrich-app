//! Browser shortcuts while a university page has keyboard focus.
//!
//! A focused page gets every key, so the workspace's own key handler never
//! sees Ctrl+T or Ctrl+W there. Each engine therefore catches the few browser
//! shortcuts natively (GTK key-press on Linux, WebView2 accelerator keys on
//! Windows, the app menu on macOS) and the workspace receives only the
//! shortcut's name, as an event to the main webview. Pages get no IPC.
use super::{perform, POPUP, TAB};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// The event the workspace listens for; see `onBrowserShortcut`.
const EVENT: &str = "browser-shortcut";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Shortcut {
    NewTab,
    CloseTab,
    NextTab,
    PreviousTab,
    Back,
    Forward,
    Reload,
}

// macOS takes these keys through the app menu instead.
#[cfg(any(not(target_os = "macos"), test))]
/// The keys that can form a shortcut, from any platform's key codes.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Key {
    /// A lower-case ASCII letter.
    Letter(char),
    Tab,
    Left,
    Right,
    F5,
}

#[cfg(any(not(target_os = "macos"), test))]
#[derive(Clone, Copy, Default, Debug)]
pub(crate) struct Modifiers {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

#[cfg(any(not(target_os = "macos"), test))]
/// Linux and Windows shortcuts; the same keys as the workspace handler in
/// Browser.tsx. Ctrl shortcuts refuse Alt, because AltGr arrives as Ctrl+Alt
/// on Windows and types characters on many layouts.
pub(crate) fn shortcut(key: Key, m: Modifiers) -> Option<Shortcut> {
    let ctrl = m.ctrl && !m.alt;
    match key {
        Key::Letter('t') if ctrl && !m.shift => Some(Shortcut::NewTab),
        Key::Letter('w') if ctrl && !m.shift => Some(Shortcut::CloseTab),
        Key::Letter('r') if ctrl => Some(Shortcut::Reload),
        Key::F5 if !m.alt => Some(Shortcut::Reload),
        Key::Tab if ctrl && m.shift => Some(Shortcut::PreviousTab),
        Key::Tab if ctrl => Some(Shortcut::NextTab),
        Key::Left if m.alt && !m.ctrl && !m.shift => Some(Shortcut::Back),
        Key::Right if m.alt && !m.ctrl && !m.shift => Some(Shortcut::Forward),
        _ => None,
    }
}

fn focus_workspace(app: &AppHandle) {
    if let Some(window) = app.get_window("main") {
        let _ = window.set_focus();
    }
    if let Some(main) = app.get_webview("main") {
        let _ = main.set_focus();
    }
}

/// Run `shortcut` pressed in the view `source`. Deferred to the next turn of
/// the event loop: the native key callback must not close its own view.
pub(crate) fn dispatch(app: &AppHandle, source: &str, shortcut: Shortcut) {
    let (owned, source) = (app.clone(), source.to_string());
    let _ = app.run_on_main_thread(move || run(&owned, &source, shortcut));
}

fn run(app: &AppHandle, source: &str, shortcut: Shortcut) {
    // A pop-up window is its own page: it closes and navigates itself, and
    // has no tabs to cycle.
    if source.starts_with(POPUP) {
        let action = match shortcut {
            Shortcut::Back => "back",
            Shortcut::Forward => "forward",
            Shortcut::Reload => "reload",
            Shortcut::CloseTab => "close",
            Shortcut::NewTab => {
                focus_workspace(app);
                let _ = app.emit_to(
                    "main",
                    EVENT,
                    Pressed {
                        shortcut,
                        label: None,
                    },
                );
                return;
            }
            Shortcut::NextTab | Shortcut::PreviousTab => return,
        };
        let _ = perform(app, source, action);
        return;
    }
    // Tabs: the workspace owns tab state (the tiles, New tab pages, which
    // tab is shown), so it carries the shortcut out exactly as from its own
    // keys, in the tile of the page that had the keys.
    if shortcut == Shortcut::NewTab {
        focus_workspace(app);
    }
    let label = source.starts_with(TAB).then(|| source.to_string());
    let _ = app.emit_to("main", EVENT, Pressed { shortcut, label });
}

/// What the workspace receives: the shortcut and, for a tab, its label.
#[derive(Clone, Serialize)]
struct Pressed {
    shortcut: Shortcut,
    label: Option<String>,
}

#[cfg(target_os = "linux")]
pub(super) fn attach(app: &AppHandle, view: &tauri::Webview) {
    use gtk::{gdk, glib, prelude::*};
    let (app, label) = (app.clone(), view.label().to_string());
    let _ = view.with_webview(move |platform| {
        platform.inner().connect_key_press_event(move |_, event| {
            let state = event.state();
            let m = Modifiers {
                ctrl: state.contains(gdk::ModifierType::CONTROL_MASK),
                shift: state.contains(gdk::ModifierType::SHIFT_MASK),
                alt: state.contains(gdk::ModifierType::MOD1_MASK),
            };
            match linux_key(event.keyval()).and_then(|key| shortcut(key, m)) {
                Some(s) => {
                    dispatch(&app, &label, s);
                    glib::Propagation::Stop
                }
                None => glib::Propagation::Proceed,
            }
        });
    });
}

#[cfg(target_os = "linux")]
fn linux_key(key: gtk::gdk::keys::Key) -> Option<Key> {
    use gtk::gdk::keys::constants as k;
    // Shift+Tab arrives as ISO_Left_Tab.
    if key == k::Tab || key == k::ISO_Left_Tab || key == k::KP_Tab {
        return Some(Key::Tab);
    }
    if key == k::Left || key == k::KP_Left {
        return Some(Key::Left);
    }
    if key == k::Right || key == k::KP_Right {
        return Some(Key::Right);
    }
    if key == k::F5 {
        return Some(Key::F5);
    }
    let c = key.to_lower().to_unicode()?;
    c.is_ascii_lowercase().then_some(Key::Letter(c))
}

/// Fixture only: deliver Ctrl+`letter` to a page the way keyboard input
/// arrives: through GTK's main event loop to the focused page.
#[cfg(all(target_os = "linux", debug_assertions, feature = "browser-fixture"))]
pub(crate) fn press_ctrl(view: &tauri::Webview, letter: char) {
    use gtk::{gdk, glib::translate::IntoGlibPtr, prelude::*};
    let _ = view.with_webview(move |platform| {
        let page = platform.inner();
        page.grab_focus();
        let Some(window) = page.toplevel().and_then(|t| t.window()) else {
            return;
        };
        let keyboard = window.display().default_seat().and_then(|s| s.keyboard());
        let mut event = gdk::Event::new(gdk::EventType::KeyPress);
        event.set_device(keyboard.as_ref());
        // SAFETY: a KeyPress event is a GdkEventKey; the event owns the
        // window reference it is given. An ASCII letter's keyval is its
        // code point.
        unsafe {
            let key = event.as_ptr() as *mut gdk::ffi::GdkEventKey;
            (*key).window = window.into_glib_ptr();
            (*key).send_event = 1;
            (*key).keyval = letter as u32;
            (*key).state = gdk::ffi::GDK_CONTROL_MASK;
        }
        gtk::main_do_event(&mut event);
    });
}

#[cfg(windows)]
pub(super) fn attach(app: &AppHandle, view: &tauri::Webview) {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
            COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
        },
    };
    #[link(name = "user32")]
    extern "system" {
        fn GetKeyState(key: i32) -> i16;
    }
    // SAFETY: GetKeyState only reads this thread's keyboard state.
    let down = |vk: i32| unsafe { GetKeyState(vk) } < 0;
    let (app, label) = (app.clone(), view.label().to_string());
    let _ = view.with_webview(move |platform| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut vk) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0u32);
            // SAFETY: both out-pointers are valid locals.
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut vk)?;
            }
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
            {
                return Ok(());
            }
            let m = Modifiers {
                ctrl: down(0x11),
                shift: down(0x10),
                alt: down(0x12),
            };
            if let Some(s) = windows_key(vk).and_then(|key| shortcut(key, m)) {
                // SAFETY: args is the live event argument.
                unsafe { args.SetHandled(true)? };
                dispatch(&app, &label, s);
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: the controller is alive inside with_webview.
        let _ = unsafe {
            platform
                .controller()
                .add_AcceleratorKeyPressed(&handler, &mut token)
        };
    });
}

#[cfg(any(windows, test))]
fn windows_key(vk: u32) -> Option<Key> {
    match vk {
        0x09 => Some(Key::Tab),
        0x25 => Some(Key::Left),
        0x27 => Some(Key::Right),
        0x74 => Some(Key::F5),
        // VK_A..VK_Z are the upper-case ASCII codes.
        0x41..=0x5A => Some(Key::Letter(char::from(vk as u8).to_ascii_lowercase())),
        _ => None,
    }
}

/// macOS: pages and the workspace share the app menu, whose key equivalents
/// work wherever focus is. It replaces Tauri's default menu, whose Cmd+W
/// closed the whole workspace window; Close Window is Shift+Cmd+W as in
/// Safari.
#[cfg(target_os = "macos")]
pub(crate) fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as P, Submenu};
    let item =
        |id: &str, text: &str, keys: &str| MenuItem::with_id(app, id, text, true, Some(keys));
    let name = app.package_info().name.clone();
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                name,
                true,
                &[
                    &P::about(app, None, None)?,
                    &P::separator(app)?,
                    &P::services(app, None)?,
                    &P::separator(app)?,
                    &P::hide(app, None)?,
                    &P::hide_others(app, None)?,
                    &P::show_all(app, None)?,
                    &P::separator(app)?,
                    &P::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("new-tab", "New Tab", "Cmd+T")?,
                    &item("close-tab", "Close Tab", "Cmd+W")?,
                    &P::separator(app)?,
                    &item("close-window", "Close Window", "Cmd+Shift+W")?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &P::undo(app, None)?,
                    &P::redo(app, None)?,
                    &P::separator(app)?,
                    &P::cut(app, None)?,
                    &P::copy(app, None)?,
                    &P::paste(app, None)?,
                    &P::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &item("back", "Back", "Cmd+[")?,
                    &item("forward", "Forward", "Cmd+]")?,
                    &item("reload", "Reload Page", "Cmd+R")?,
                    &P::separator(app)?,
                    &item("next-tab", "Show Next Tab", "Ctrl+Tab")?,
                    &item("previous-tab", "Show Previous Tab", "Ctrl+Shift+Tab")?,
                    &P::separator(app)?,
                    &P::fullscreen(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[&P::minimize(app, None)?, &P::maximize(app, None)?],
            )?,
        ],
    )
}

#[cfg(target_os = "macos")]
pub(crate) fn on_menu(app: &AppHandle, id: &str) {
    let focused = app
        .windows()
        .into_iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false));
    if id == "close-window" {
        if let Some((_, window)) = focused {
            let _ = window.close();
        }
        return;
    }
    let Some(shortcut) = menu_shortcut(id) else {
        return;
    };
    let source = focused
        .map(|(label, _)| label)
        .filter(|label| label.starts_with(POPUP))
        .unwrap_or_else(|| "main".into());
    dispatch(app, &source, shortcut);
}

#[cfg(any(target_os = "macos", test))]
fn menu_shortcut(id: &str) -> Option<Shortcut> {
    Some(match id {
        "new-tab" => Shortcut::NewTab,
        "close-tab" => Shortcut::CloseTab,
        "next-tab" => Shortcut::NextTab,
        "previous-tab" => Shortcut::PreviousTab,
        "back" => Shortcut::Back,
        "forward" => Shortcut::Forward,
        "reload" => Shortcut::Reload,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const NONE: Modifiers = Modifiers {
        ctrl: false,
        shift: false,
        alt: false,
    };
    const CTRL: Modifiers = Modifiers { ctrl: true, ..NONE };
    const ALT: Modifiers = Modifiers { alt: true, ..NONE };
    #[test]
    fn browser_keys_become_shortcuts() {
        let l = Key::Letter;
        assert_eq!(shortcut(l('t'), CTRL), Some(Shortcut::NewTab));
        assert_eq!(shortcut(l('w'), CTRL), Some(Shortcut::CloseTab));
        assert_eq!(shortcut(l('r'), CTRL), Some(Shortcut::Reload));
        assert_eq!(shortcut(Key::F5, NONE), Some(Shortcut::Reload));
        assert_eq!(shortcut(Key::Tab, CTRL), Some(Shortcut::NextTab));
        let back_tab = Modifiers {
            shift: true,
            ..CTRL
        };
        assert_eq!(shortcut(Key::Tab, back_tab), Some(Shortcut::PreviousTab));
        assert_eq!(shortcut(Key::Left, ALT), Some(Shortcut::Back));
        assert_eq!(shortcut(Key::Right, ALT), Some(Shortcut::Forward));
    }
    #[test]
    fn typing_keeps_its_keys() {
        // Plain letters, Tab, arrows, AltGr (Ctrl+Alt) and other Ctrl keys
        // such as copy and paste reach the page.
        let altgr = Modifiers { alt: true, ..CTRL };
        for (key, m) in [
            (Key::Letter('t'), NONE),
            (Key::Letter('w'), altgr),
            (Key::Letter('t'), altgr),
            (Key::Letter('c'), CTRL),
            (Key::Letter('v'), CTRL),
            (Key::Tab, NONE),
            (Key::Left, NONE),
            (Key::Left, CTRL),
            (Key::F5, ALT),
        ] {
            assert_eq!(shortcut(key, m), None, "{key:?} {m:?}");
        }
    }
    #[test]
    fn platform_key_codes() {
        assert_eq!(windows_key(0x54), Some(Key::Letter('t')));
        assert_eq!(windows_key(0x09), Some(Key::Tab));
        assert_eq!(windows_key(0x74), Some(Key::F5));
        assert_eq!(windows_key(0x31), None);
        assert_eq!(menu_shortcut("close-tab"), Some(Shortcut::CloseTab));
        assert_eq!(menu_shortcut("close-window"), None);
        assert_eq!(
            serde_json::to_value(Shortcut::PreviousTab).unwrap(),
            "previous-tab"
        );
    }
}
