//! "Save page": the selected passage, title and playback position of a
//! university tab, read from an isolated JavaScript world of that tab.
//!
//! Nothing is installed in the page world and the page still has no IPC. The
//! page cannot see or call into the capture world; it controls only the text
//! it shows. The workspace receives that text and the sanitized address, never
//! the raw URL.
use super::{public_address, sign_in_host, study_host, TAB};
use crate::collection::{Isolated, World};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Url};

/// Same limits as the companion's capture and the capture import schema.
const TITLE_CHARS: usize = 300;
const TEXT_CHARS: usize = 100_000;

/// Runs in the capture world. DOM reads only: no page globals, no writes.
const SCRIPT: &str = r#"const s = String(getSelection()?.toString() ?? "");
const v = document.querySelector("video");
const t = v ? Number(v.currentTime) : NaN;
return JSON.stringify({
  origin: location.origin,
  title: String(document.title).slice(0, 300),
  text: s.trim() ? s.slice(0, 100000) : "",
  mediaTime: Number.isFinite(t) && t >= 0 ? t : null,
});"#;

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Site {
    Study,
    Portal,
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PageCapture {
    title: String,
    /// The selected passage, or empty when nothing is selected.
    text: String,
    /// The public address (see `public_address`).
    url: String,
    site: Site,
    #[serde(skip_serializing_if = "Option::is_none")]
    media_time: Option<f64>,
}

/// Pages that may be saved. Sign-in pages never are.
fn site(url: &Url) -> Option<Site> {
    if !super::allowed(url) || sign_in_host(url) {
        None
    } else if study_host(url) {
        Some(Site::Study)
    } else if url.host_str() == Some("portal.zen.ac.jp") {
        Some(Site::Portal)
    } else {
        None
    }
}

fn clean(text: &str, limit: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(limit)
        .collect()
}

/// Checks the capture world's answer against the document it was asked
/// about. A navigation in between fails instead of mixing two pages.
fn parse(url: &Url, site: Site, value: &Value) -> Result<PageCapture, String> {
    if value.get("origin").and_then(Value::as_str) != Some(&url.origin().ascii_serialization()) {
        return Err("The page changed while saving. Try again.".into());
    }
    let title = value.get("title").and_then(Value::as_str).unwrap_or("");
    let title = clean(
        &title.split_whitespace().collect::<Vec<_>>().join(" "),
        TITLE_CHARS,
    );
    let text = value.get("text").and_then(Value::as_str).unwrap_or("");
    let text = if text.trim().is_empty() {
        String::new()
    } else {
        clean(text.trim(), TEXT_CHARS)
    };
    Ok(PageCapture {
        title: if title.is_empty() {
            "Captured page".into()
        } else {
            title
        },
        text,
        url: public_address(url),
        site,
        media_time: value
            .get("mediaTime")
            .and_then(Value::as_f64)
            .filter(|t| t.is_finite() && *t >= 0.0),
    })
}

pub(crate) fn read(app: &AppHandle, label: &str) -> Result<PageCapture, String> {
    if !label.starts_with(TAB) {
        return Err("Pages can be saved from university tabs only.".into());
    }
    let view = app.get_webview(label).ok_or("Browser is closed.")?;
    let before = view.url().map_err(|_| "Address unavailable.")?;
    let site = site(&before).ok_or("Open a Study or Portal page to save it.")?;
    let value = Isolated::new(view.clone(), World::Capture)
        .evaluate(SCRIPT.into())
        .map_err(|_| "This page could not be read. Wait for it to load and try again.")?;
    let after = view.url().map_err(|_| "Address unavailable.")?;
    if after.origin() != before.origin() || public_address(&after) != public_address(&before) {
        return Err("The page changed while saving. Try again.".into());
    }
    parse(&before, site, &value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn only_study_and_portal_pages_are_saved() {
        assert_eq!(
            site(&url("https://www.nnn.ed.nico/courses/1/chapters/2")),
            Some(Site::Study)
        );
        assert_eq!(
            site(&url("https://portal.zen.ac.jp/uprx/up/x")),
            Some(Site::Portal)
        );
        for refused in [
            "https://account.nicovideo.jp/login",
            "https://auth.zenid.jp/x",
            "https://zen.ac.jp/mypage_login",
            "https://example.com/",
            "http://www.nnn.ed.nico/home",
        ] {
            assert_eq!(site(&url(refused)), None, "{refused}");
        }
    }

    #[test]
    fn capture_uses_the_public_address_and_checks_the_document() {
        let page = url("https://www.nnn.ed.nico/courses/12/chapters/34?token=secret#t=1");
        let value = json!({
            "origin": "https://www.nnn.ed.nico",
            "title": "  Week 3 \n reading ",
            "text": "  A passage\u{0}\twith a tab\n ",
            "mediaTime": 75.5,
        });
        let capture = parse(&page, Site::Study, &value).unwrap();
        assert_eq!(
            capture.url,
            "https://www.nnn.ed.nico/courses/12/chapters/34"
        );
        assert_eq!(capture.title, "Week 3 reading");
        assert_eq!(capture.text, "A passage\twith a tab");
        assert_eq!(capture.media_time, Some(75.5));

        let elsewhere = json!({"origin": "https://portal.zen.ac.jp", "title": "x"});
        assert!(parse(&page, Site::Study, &elsewhere).is_err());

        let bare = json!({"origin": "https://www.nnn.ed.nico", "title": "", "text": "  ", "mediaTime": -1});
        let capture = parse(&page, Site::Study, &bare).unwrap();
        assert_eq!(capture.title, "Captured page");
        assert_eq!(capture.text, "");
        assert_eq!(capture.media_time, None);

        let long = json!({"origin": "https://www.nnn.ed.nico", "title": "t".repeat(400), "text": "x".repeat(TEXT_CHARS + 5)});
        let capture = parse(&page, Site::Study, &long).unwrap();
        assert_eq!(capture.title.chars().count(), TITLE_CHARS);
        assert_eq!(capture.text.chars().count(), TEXT_CHARS);
    }
}
