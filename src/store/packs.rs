//! Book packs: one gzip file with every text of a book, for a device that has
//! none of them yet.
//!
//! Each line is a JSON object: the address of a resource in the manifest
//! (`hash`), its `kind`, the BLAKE3 `digest` of the bytes that its own URL
//! answers with, and those bytes as the string `body`. A line can be checked and
//! kept without the lines around it.
//!
//! A publish builds the pack of a book when a text of the book changes. New
//! audio does not, so a pack may lack the newest marks or have marks that nobody
//! needs any more. Devices look a line up in their manifest and get the rest
//! with single requests.

use std::collections::{BTreeMap, HashMap};

use futures_util::{StreamExt, TryStreamExt, stream};
use serde::Serialize;

use super::bodies::{Body, PACK_MIME, Packed, gzip};
use super::content::BlobStore;
use super::db::statement;
use super::sqlite::SqliteStore;
use crate::config::RenditionKind;
use crate::content::answers::{self, Script};
use crate::shared::FileType;

/// Object reads of one book at the same time.
const READS: usize = 8;

/// What a pack says about a chapter.
#[derive(Clone)]
pub struct Page {
    pub content_hash: String,
    pub render_version: i32,
    pub body_hash: String,
    pub marks_hash: Option<String>,
}

/// The texts of a book, by rendition, language and path.
#[derive(Default)]
pub struct Pages {
    pub pages: BTreeMap<(String, String, String), Page>,
    /// The default language of each rendition.
    pub default_langs: HashMap<String, String>,
}

impl Pages {
    /// Take a chapter, if the manifest lists its text.
    pub fn add(&mut self, rendition: &str, lang: &str, path: &str, page: Page) {
        if matches!(
            FileType::from_path(path),
            FileType::Markdown | FileType::Html
        ) {
            let key = (rendition.to_owned(), lang.to_owned(), path.to_owned());
            self.pages.insert(key, page);
        }
    }
}

/// Write one line: `body` is the answer of the resource's own URL.
pub fn line(out: &mut Vec<u8>, hash: &str, kind: &str, body: &str) {
    #[derive(Serialize)]
    struct Line<'a> {
        hash: &'a str,
        kind: &'a str,
        digest: &'a str,
        body: &'a str,
    }
    let digest = blake3::hash(body.as_bytes()).to_hex();
    let line = Line {
        hash,
        kind,
        digest: digest.as_str(),
        body,
    };
    serde_json::to_writer(&mut *out, &line).expect("a line is JSON");
    out.push(b'\n');
}

struct Texts {
    pages: Pages,
    /// By body hash.
    bodies: HashMap<String, Body>,
    /// By marks hash.
    marks: HashMap<String, String>,
}

/// The lines of a book, or nothing when it has no text.
fn lines(book: &str, texts: &Texts) -> Vec<u8> {
    let Texts {
        pages,
        bodies,
        marks,
    } = texts;
    let mut out = Vec::new();
    for ((rendition, lang, path), page) in &pages.pages {
        let Some(body) = bodies.get(&page.body_hash) else {
            continue;
        };
        let is_text = RenditionKind::Text.is(rendition);
        // The narration of a text may be a script of its own, also that of the
        // default language.
        let script = |lang: &str| {
            let stem = path.strip_suffix(".md").filter(|_| is_text)?;
            let path = format!("{stem}.spoken.md");
            let page = pages.pages.get(&(rendition.clone(), lang.into(), path))?;
            Some((page, lang.to_owned()))
        };
        let own = script(lang);
        let default = match own {
            None => pages
                .default_langs
                .get(rendition)
                .and_then(|lang| script(lang)),
            Some(_) => None,
        };
        let named = match (&own, &default) {
            (Some((page, _)), _) => Some(Script::Own(&page.content_hash)),
            (_, Some((page, lang))) => Some(Script::Default(lang, &page.content_hash)),
            _ => None,
        };
        let names = answers::names(&page.content_hash, page.render_version, named);
        let html = body.html.clone().unwrap_or_default();
        let shown = answers::file(&format!("{book}/{path}"), lang, html);
        line(&mut out, &names.text, "text", &shown);
        if FileType::from_path(path) == FileType::Markdown {
            let script = own.or(default);
            let (narrated, served) = script.unwrap_or_else(|| (page, lang.to_owned()));
            if let Some(body) = bodies.get(&narrated.body_hash) {
                let source = body.source.as_deref().unwrap_or_default();
                line(
                    &mut out,
                    &names.spoken,
                    "spoken",
                    &answers::spoken(&served, source),
                );
            }
            if is_text {
                let source = body.source.as_deref().unwrap_or_default();
                line(
                    &mut out,
                    &names.units,
                    "units",
                    &answers::units(lang, source),
                );
            }
        }
        if let Some((hash, text)) = page
            .marks_hash
            .as_ref()
            .and_then(|hash| Some((hash, marks.get(hash)?)))
        {
            line(&mut out, hash, "marks", text);
        }
    }
    out
}

pub fn pack_lines(lines: &[u8]) -> Result<Packed, String> {
    let bytes = gzip(lines)?;
    Ok(Packed {
        hash: blake3::hash(&bytes).to_hex().to_string(),
        bytes,
    })
}

impl SqliteStore {
    /// Store the packs of these books and return their names. A book without any
    /// text has none.
    pub async fn put_packs(
        &self,
        books: Vec<(String, Pages)>,
    ) -> Result<HashMap<String, String>, String> {
        let together = std::thread::available_parallelism().map_or(1, usize::from);
        stream::iter(books)
            .map(|(book, pages)| async move {
                let hash = self.put_pack(&book, pages).await?;
                Ok::<_, String>(hash.map(|hash| (book, hash)))
            })
            .buffer_unordered(together.min(8))
            .try_filter_map(async |pack| Ok(pack))
            .try_collect()
            .await
    }

    async fn put_pack(&self, book: &str, pages: Pages) -> Result<Option<String>, String> {
        // An object that is lost only leaves its lines out. The next `--repair`
        // finds it.
        let read = |hashes: Vec<String>| {
            stream::iter(hashes)
                .map(|hash| async move {
                    let bytes = self.files.get(&hash).await.ok()?;
                    Some((hash, bytes))
                })
                .buffer_unordered(READS)
                .filter_map(async |object| object)
                .collect::<Vec<_>>()
        };
        let hashes = pages.pages.values().map(|page| page.body_hash.clone());
        let bodies = read(hashes.collect()).await;
        let hashes = pages.pages.values().filter_map(|p| p.marks_hash.clone());
        let marks = read(hashes.collect()).await;
        let name = book.to_owned();
        let packed = tokio::task::spawn_blocking(move || {
            let bodies = bodies
                .into_iter()
                .map(|(hash, bytes)| Ok((hash, Body::unpack(&bytes)?)))
                .collect::<Result<_, String>>()?;
            let marks = marks
                .into_iter()
                .filter_map(|(hash, bytes)| Some((hash, String::from_utf8(bytes).ok()?)))
                .collect();
            let lines = lines(
                &name,
                &Texts {
                    pages,
                    bodies,
                    marks,
                },
            );
            if lines.is_empty() {
                return Ok(None);
            }
            pack_lines(&lines).map(Some)
        });
        let packed: Result<Option<Packed>, String> =
            packed.await.map_err(|error| error.to_string())?;
        match packed? {
            Some(packed) => Ok(Some(self.put_packed(packed, PACK_MIME).await?)),
            None => Ok(None),
        }
    }

    /// The pack of each book that has one.
    pub async fn packs(&self) -> Result<HashMap<String, String>, String> {
        let rows: Vec<(String, String)> = self.db.rows(statement("book_packs")).await?;
        Ok(rows.into_iter().collect())
    }

    /// Build the pack of every book from the rows as they are.
    pub(super) async fn pack_all(&self) -> Result<usize, String> {
        let mut books: BTreeMap<String, Pages> = BTreeMap::new();
        for row in self.chapter_states().await? {
            let Some(body_hash) = row.body_hash else {
                continue;
            };
            let page = Page {
                content_hash: row.content_hash,
                render_version: row.render_version,
                body_hash,
                marks_hash: row.marks_hash,
            };
            books.entry(row.book_slug).or_default().add(
                &row.rendition,
                &row.lang,
                &row.rel_path,
                page,
            );
        }
        for (book, rendition, lang) in self.default_langs().await? {
            if let Some(pages) = books.get_mut(&book) {
                pages.default_langs.insert(rendition, lang);
            }
        }
        let packs = self.put_packs(books.into_iter().collect()).await?;
        let count = packs.len();
        let batch = super::db::lists(packs.iter().map(|pack| serde_json::json!(pack)))
            .into_iter()
            .map(|list| statement("import_packs").bind(list));
        self.db.batch(batch.collect()).await?;
        Ok(count)
    }

    /// (book, rendition, default language)
    pub async fn default_langs(&self) -> Result<Vec<(String, String, String)>, String> {
        self.db.rows(statement("default_langs")).await
    }
}

#[cfg(test)]
mod tests {
    use super::super::bodies::gunzip;
    use super::*;

    fn page(name: &str) -> Page {
        Page {
            content_hash: name.into(),
            render_version: 1,
            body_hash: format!("body-{name}"),
            marks_hash: None,
        }
    }

    fn body(source: &str) -> Body {
        Body::new(Some(format!("<p>{source}</p>")), Some(source.into()))
    }

    fn read(lines: &[u8]) -> Vec<(String, String, String)> {
        std::str::from_utf8(lines)
            .unwrap()
            .lines()
            .map(|line| {
                let line: serde_json::Value = serde_json::from_str(line).unwrap();
                let part = |name: &str| line[name].as_str().unwrap().to_owned();
                let digest = blake3::hash(part("body").as_bytes()).to_string();
                assert_eq!(part("digest"), digest);
                (part("hash"), part("kind"), part("body"))
            })
            .collect()
    }

    #[test]
    fn a_pack_has_a_line_for_each_body() {
        let mut pages = Pages::default();
        let marked = Page {
            marks_hash: Some("times".into()),
            ..page("a")
        };
        pages.add("text", "en", "ch/1.md", marked);
        pages.add("text", "en", "ch/2.html", page("b"));
        pages.add("text", "en", "ch/3.png", page("c"));
        pages.add("text", "en", "ch/4.md", page("lost"));
        let bodies = [("body-a", "Tide & time."), ("body-b", "Two.")];
        let bodies = bodies.map(|(hash, text)| (hash.to_owned(), body(text)));
        let texts = Texts {
            pages,
            bodies: bodies.into(),
            marks: [("times".to_owned(), "[]".to_owned())].into(),
        };
        let lines = lines("tide", &texts);
        let found = read(&lines);
        let named: Vec<_> = found
            .iter()
            .map(|(hash, kind, _)| (&**hash, &**kind))
            .collect();
        assert_eq!(
            named,
            [
                ("a", "text"),
                ("a:spoken", "spoken"),
                ("a:units", "units"),
                ("times", "marks"),
                ("b", "text")
            ]
        );
        let shown = r#"{"path":"tide/ch/1.md","lang":"en","file_type":"markdown","content":"<p>Tide & time.</p>"}"#;
        assert_eq!(found[0].2, shown);
        assert_eq!(found[1].2, r#"{"lang":"en","sentences":["Tide & time."]}"#);
        let packed = pack_lines(&lines).unwrap();
        assert_eq!(gunzip(&packed.bytes).unwrap(), lines);
    }

    #[test]
    fn a_transcript_is_that_of_the_narration_script() {
        let mut pages = Pages::default();
        pages.default_langs.insert("text".into(), "en".into());
        pages.add("text", "en", "1.md", page("en"));
        pages.add("text", "en", "1.spoken.md", page("script"));
        pages.add("text", "de", "1.md", page("de"));
        let bodies = [
            ("body-en", "One."),
            ("body-de", "Eins."),
            ("body-script", "Say one."),
        ];
        let bodies = bodies.map(|(hash, text)| (hash.to_owned(), body(text)));
        let texts = Texts {
            pages,
            bodies: bodies.into(),
            marks: HashMap::new(),
        };
        let found = read(&lines("tide", &texts));
        let spoken = |hash: &str| {
            let line = found.iter().find(|(name, ..)| name == hash);
            line.map(|(.., body)| body.clone())
        };
        let script = r#"{"lang":"en","sentences":["Say one."]}"#;
        assert_eq!(spoken("en:spoken:script").as_deref(), Some(script));
        // As the route answers: an edition without a script has the default one,
        // and another default language is another transcript.
        assert_eq!(spoken("de:spoken:en:script").as_deref(), Some(script));
        assert_eq!(spoken("de:spoken"), None);
    }
}
