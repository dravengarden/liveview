//! The version 2 body is a JSON envelope around the unmodified renderer result.
//! Only publication and the offline inspection command construct it.
use super::{Pool, Request};
use serde::{Deserialize, Serialize};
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
        let dimensions = image::ImageReader::new(std::io::Cursor::new(&bytes))
            .with_guessed_format()
            .ok()
            .and_then(|reader| reader.into_dimensions().ok())
            .or_else(|| {
                if bytes.starts_with(b"GIF") && bytes.len() >= 10 {
                    return Some((
                        u16::from_le_bytes([bytes[6], bytes[7]]) as u32,
                        u16::from_le_bytes([bytes[8], bytes[9]]) as u32,
                    ));
                }
                let xml = roxmltree::Document::parse(std::str::from_utf8(&bytes).ok()?).ok()?;
                let svg = xml.root_element();
                let size = |name| {
                    svg.attribute(name)?
                        .trim_end_matches("px")
                        .parse::<u32>()
                        .ok()
                };
                if let (Some(w), Some(h)) = (size("width"), size("height")) {
                    return Some((w, h));
                }
                let mut values = svg.attribute("viewBox")?.split_ascii_whitespace().skip(2);
                Some((values.next()?.parse().ok()?, values.next()?.parse().ok()?))
            });
        if let Some((w, h)) = dimensions {
            resource.width = Some(w);
            resource.height = Some(h);
        }
        Ok(resource)
    }
}

pub(crate) type Resources = BTreeMap<String, Resource>;

pub(crate) fn runtime() -> Result<(Resources, BTreeMap<String, String>), String> {
    let path = crate::content::document::assets_path()?;
    let bundle: BTreeMap<String, String> =
        serde_json::from_slice(&fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?)
            .map_err(|e| format!("{}: {e}", path.display()))?;
    let mut resources = Resources::new();
    for name in ["client.js", "style.css", "math.css"] {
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
struct PageIndex {
    html: String,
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
    line: Option<usize>,
    message: String,
}

pub(crate) fn encode(
    source: &str,
    page: &[u8],
    runtime: &Resources,
    images: &Resources,
) -> Result<(Vec<u8>, BTreeMap<String, String>), String> {
    let parsed: PageIndex = serde_json::from_slice(page).map_err(|e| e.to_string())?;
    if let Some(p) = parsed.problems.iter().find(|p| p.level == "error") {
        return Err(format!("{}: {}", p.line.unwrap_or(1), p.message));
    }
    let mut resources = runtime.clone();
    if !parsed.html.contains(" data-formula=") {
        resources.remove("math.css");
    }
    for image in parsed.resources {
        let mut r = images
            .get(&image.path)
            .ok_or_else(|| format!("1: missing image {}", image.path))?
            .clone();
        if r.width.is_none() || r.height.is_none() {
            return Err(format!("1: no dimensions for {}", image.path));
        }
        r.name = format!("image:{}", image.path);
        resources.insert(r.name.clone(), r);
    }
    let index = resources
        .iter()
        .map(|(name, r)| (name.clone(), r.hash.clone()))
        .collect();
    // Embed the exact worker bytes. Parsing and re-serializing would reorder keys.
    #[derive(Serialize)]
    struct Envelope<'a> {
        v: u8,
        source: &'a str,
        resources: Vec<&'a Resource>,
    }
    let envelope = Envelope {
        v: 2,
        source,
        resources: resources.values().collect(),
    };
    let mut bytes = serde_json::to_vec(&envelope).map_err(|e| e.to_string())?;
    bytes.pop();
    bytes.extend_from_slice(br#","page":"#);
    bytes.extend_from_slice(page);
    // A body is one complete JSON line, including its final LF.
    bytes.extend_from_slice(b"}\n");
    Ok((bytes, index))
}

/// For a standalone file, only resolve images inside its directory. A sync
/// instead uses the exact assets and language fallbacks of the book.
pub(super) async fn inspect(
    pool: &Pool,
    file: &Path,
    source: &str,
    lang: &str,
    mut page: Vec<u8>,
    runtime: &Resources,
) -> Result<Vec<u8>, String> {
    let parsed: PageIndex = serde_json::from_slice(&page).map_err(|e| e.to_string())?;
    let mut images = Resources::new();
    if !parsed.resources.is_empty() {
        let dir = file.canonicalize().map_err(|e| e.to_string())?;
        let root = dir.parent().ok_or("missing parent")?;
        for image in parsed.resources {
            let path = root
                .join(&image.path)
                .canonicalize()
                .map_err(|e| format!("{}: {e}", image.path))?;
            if !path.starts_with(root) || !path.is_file() {
                return Err(format!("{} is outside the document directory", image.path));
            }
            images.insert(image.path.clone(), Resource::image(&image.path, &path)?);
        }
        let files = images
            .iter()
            .map(|(name, r)| (name.clone(), r.hash.clone()))
            .collect();
        page = pool
            .render(
                file,
                Request {
                    source,
                    lang,
                    files: Some(&files),
                },
            )
            .await?;
    }
    encode(source, &page, runtime, &images).map(|(bytes, _)| bytes)
}
