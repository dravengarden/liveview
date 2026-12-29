//! The reader gets the HTML once. The complete block index travels separately.
//! Only publication and the offline inspection command construct it.
use super::{Pool, Request};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::{collections::BTreeMap, fs, path::Path};

fn mime(path: &Path) -> String {
    mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string()
}

#[derive(Clone, Serialize)]
pub(crate) struct Resource {
    name: String,
    pub hash: String,
    bytes: usize,
    pub mime: String,
    width: Option<u32>,
    height: Option<u32>,
}

impl Resource {
    fn new(name: &str, bytes: &[u8], mime: String) -> Self {
        Self {
            name: name.into(),
            hash: blake3::hash(bytes).to_string(),
            bytes: bytes.len(),
            mime,
            width: None,
            height: None,
        }
    }

    pub fn image(name: &str, path: &Path) -> Result<Self, String> {
        let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut resource = Self::new(name, &bytes, mime(path));
        if let Some((w, h)) = dimensions(&bytes) {
            resource.width = Some(w);
            resource.height = Some(h);
        } else {
            eprintln!("{}: unknown image dimensions", path.display());
        }
        Ok(resource)
    }
}

fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if let Ok(size) = imagesize::blob_size(bytes) {
        return Some((size.width.try_into().ok()?, size.height.try_into().ok()?))
            .filter(|&(w, h)| w > 0 && h > 0);
    }
    // Graphviz writes a public DOCTYPE. No external entity resolver is installed.
    let xml = roxmltree::Document::parse_with_options(
        std::str::from_utf8(bytes).ok()?,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )
    .ok()?;
    let svg = xml.root_element();
    if svg.tag_name().name() != "svg" {
        return None;
    }
    let size = |name| {
        let value = svg.attribute(name)?.trim().to_ascii_lowercase();
        let number = value.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let factor = match &value[number.len()..] {
            "" | "px" => 1.,
            "pt" => 96. / 72.,
            "pc" => 16.,
            "in" => 96.,
            "cm" => 96. / 2.54,
            "mm" => 96. / 25.4,
            "q" => 96. / 101.6,
            _ => return None,
        };
        Some(number.parse::<f64>().ok()? * factor)
    };
    let (w, h) = match (size("width"), size("height")) {
        (Some(w), Some(h)) => (w, h),
        (width, height) => {
            let mut values = svg
                .attribute("viewBox")?
                .split(|c: char| c == ',' || c.is_ascii_whitespace())
                .filter(|s| !s.is_empty())
                .skip(2);
            let w = values.next()?.parse::<f64>().ok()?;
            let h = values.next()?.parse::<f64>().ok()?;
            if w <= 0. || h <= 0. {
                return None;
            }
            let scale = width
                .map(|x| x / w)
                .or_else(|| height.map(|y| y / h))
                .unwrap_or(1.);
            (w * scale, h * scale)
        }
    };
    let pixels = |x: f64| (x > 0. && x <= u32::MAX as f64).then(|| x.round().max(1.) as u32);
    Some((pixels(w)?, pixels(h)?))
}

pub(crate) const INTERACTIVE: &str = "interactive.js";
pub(crate) type Resources = BTreeMap<String, Resource>;

pub(crate) fn runtime() -> Result<(Resources, BTreeMap<String, String>), String> {
    let path = crate::content::document::assets_path()?;
    let bundle: BTreeMap<String, String> =
        serde_json::from_slice(&fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?)
            .map_err(|e| format!("{}: {e}", path.display()))?;
    let mut resources = Resources::new();
    for name in ["client.js", INTERACTIVE, "style.css", "math.css"] {
        let bytes = bundle
            .get(name)
            .ok_or_else(|| format!("missing renderer resource {name}"))?
            .as_bytes();
        let r = Resource::new(name, bytes, mime(Path::new(name)));

        resources.insert(name.into(), r);
    }
    Ok((resources, bundle))
}

#[derive(Deserialize)]
struct PageIndex<'a> {
    html: String,
    #[serde(borrow)]
    title: &'a RawValue,
    outline: &'a RawValue,
    blocks: &'a RawValue,
    resources: Vec<Image>,
    problems: Vec<Problem>,
}
#[derive(Deserialize)]
struct Image {
    path: String,
}
#[derive(Deserialize)]
struct Problem {
    level: String,
    line: usize,
    message: String,
}

pub(crate) struct Encoded {
    pub body: Vec<u8>,
    pub blocks: Vec<u8>,
    pub index: BTreeMap<String, String>,
}

pub(crate) async fn encode(
    pool: &Pool,
    file: &Path,
    request: Request<'_>,
    page: &[u8],
    runtime: &Resources,
    resolve: impl Fn(&str) -> Result<Resource, String>,
) -> Result<Encoded, String> {
    let parsed: PageIndex = serde_json::from_slice(page).map_err(|e| e.to_string())?;
    if let Some(p) = parsed.problems.iter().find(|p| p.level == "error") {
        return Err(format!("{}: {}", p.line, p.message));
    }
    // The reader verifies and installs one client.js. Only the publisher
    // knows its two variants. Look inside opening tags, never prose or code.
    let mut resources = runtime.clone();
    let interactive = resources
        .remove(INTERACTIVE)
        .ok_or("missing interactive client")?;
    if parsed.html.split("<section ").skip(1).any(|section| {
        section
            .split_once('>')
            .is_some_and(|(attrs, _)| attrs.contains(r#"data-component="interactive-view@1""#))
    }) {
        resources.insert(
            "client.js".into(),
            Resource {
                name: "client.js".into(),
                ..interactive
            },
        );
    }
    if !parsed.html.contains(" data-formula=") {
        resources.remove("math.css");
    }
    for image in &parsed.resources {
        let mut r = match resolve(&image.path) {
            Ok(r) => r,
            Err(error) => {
                // Only retry on failure. Let the parser locate the use, even for
                // reference links and percent escapes. Omit just this path.
                let files = parsed
                    .resources
                    .iter()
                    .filter(|i| i.path != image.path)
                    .map(|i| (i.path.clone(), String::new()))
                    .collect();
                let checked = pool
                    .render(
                        file,
                        Request {
                            files: Some(&files),
                            ..request
                        },
                    )
                    .await?;
                let page: PageIndex =
                    serde_json::from_slice(&checked).map_err(|e| e.to_string())?;
                if let Some(p) = page.problems.iter().find(|p| p.level == "error") {
                    return Err(format!("{}: {}: {error}", p.line, image.path));
                }
                return Err(error);
            }
        };
        r.name = format!("image:{}", image.path);
        resources.insert(r.name.clone(), r);
    }
    let index = resources
        .iter()
        .map(|(name, r)| (name.clone(), r.hash.clone()))
        .collect();
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Reader<'a> {
        v: u8,
        contract: u32,
        title: &'a RawValue,
        outline: &'a RawValue,
        html: &'a str,
        resources: Vec<&'a Resource>,
        blocks_hash: String,
    }
    let blocks = parsed.blocks.get().as_bytes().to_vec();
    let mut body = serde_json::to_vec(&Reader {
        v: 2,
        contract: super::CONTRACT,
        title: parsed.title,
        outline: parsed.outline,
        html: &parsed.html,
        resources: resources.values().collect(),
        blocks_hash: blake3::hash(&blocks).to_string(),
    })
    .map_err(|e| e.to_string())?;
    body.push(b'\n');
    Ok(Encoded {
        body,
        blocks,
        index,
    })
}

/// For a standalone file, only resolve images inside its directory.
pub(super) async fn inspect(
    pool: &Pool,
    file: &Path,
    source: &str,
    lang: &str,
    page: Vec<u8>,
    runtime: &Resources,
) -> Result<Vec<u8>, String> {
    let dir = file.canonicalize().map_err(|e| e.to_string())?;
    let root = dir.parent().ok_or("missing parent")?;
    encode(
        pool,
        file,
        Request {
            source,
            lang,
            files: None,
        },
        &page,
        runtime,
        |name| {
            let path = root.join(name).canonicalize().map_err(|e| e.to_string())?;
            if !path.starts_with(root) || !path.is_file() {
                return Err(format!("{name} is outside the document directory"));
            }
            Resource::image(name, &path)
        },
    )
    .await
    .map(|encoded| encoded.body)
}

#[cfg(test)]
mod tests {
    use super::dimensions;
    use base64::Engine;

    #[test]
    fn svg_sizes_are_css_pixels() {
        assert_eq!(
            dimensions(
                br#"<?xml version="1.0"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<!-- Generated graph -->
<svg width="72.75pt" height="2.54cm" viewBox="0,0,72.75,72"/>"#
            ),
            Some((97, 96))
        );
        assert_eq!(
            dimensions(br#"<svg width="100%" viewBox="0, 0, 15.5, 8"/>"#),
            Some((16, 8))
        );
        assert_eq!(dimensions(b"<svg/>"), None);
    }

    #[test]
    fn avif_size() {
        // One solid black frame.
        let image = base64::engine::general_purpose::STANDARD
            .decode(concat!(
                "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAA",
                "AAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAA",
                "Hmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAcAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAA",
                "AQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAQAAAADAAAABBw",
                "aXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAA",
                "AAAAAQABBAECgwQAAAAkbWRhdAoKAAAAAZ/Z//MAgDIOEADAAAACgAAAAKmOWNQ=",
            ))
            .unwrap();
        assert_eq!(dimensions(&image), Some((16, 12)));
    }
}
