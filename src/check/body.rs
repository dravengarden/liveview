//! Optional migration report. Only text editions use the publication worker.
//! Audio scripts, sidecars and unselected books keep their existing checks.
mod cache;
use super::{
    CheckCtx, CheckFile, Diagnostic, FileType, Severity, legacy_checks, markdown::MarkdownValidator,
};
use crate::config::{BookManifest, RenditionKind, slugify};
use crate::content::document::{Pool, Request};
use cache::Cache;
use futures_util::{StreamExt, stream};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
};

struct Edition {
    lang: String,
    roots: Option<Roots>,
}

struct Roots {
    local: PathBuf,
    base: PathBuf,
    parent: PathBuf,
}

fn readable(path: &Path) -> bool {
    path.is_file() && fs::File::open(path).is_ok()
}

impl Edition {
    fn picture(&self, dir: &Path, name: &str) -> bool {
        let Some(roots) = &self.roots else {
            return readable(&dir.join(name));
        };
        // Publication resolves paths within the edition, with the local
        // image taking precedence over a file in the default language.
        let mut rel = roots.parent.clone();
        for part in name.split('/') {
            match part {
                ".." => {
                    if !rel.pop() {
                        return false;
                    }
                }
                "." | "" => (),
                _ => rel.push(part),
            }
        }
        if FileType::from_path(name) != FileType::Image {
            return false;
        }
        let local = roots.local.join(&rel);
        if local.is_file() {
            readable(&local)
        } else {
            readable(&roots.base.join(rel))
        }
    }

    fn text(book: &BookManifest, root: &Path, dir: &Path) -> Option<Self> {
        let text = book.renditions.get(&RenditionKind::Text);
        if text.is_none() && !book.renditions.is_empty() {
            return None;
        }
        let mut parts = dir.strip_prefix(root).ok()?.components();
        let lang = parts.next()?.as_os_str().to_str()?;
        let enabled = match text.and_then(|r| r.langs.as_ref()) {
            Some(langs) => langs.iter().any(|l| l == lang),
            None => book.langs.contains_key(lang),
        };
        let default = text
            .and_then(|r| r.default_lang.as_ref())
            .unwrap_or(&book.default_lang);
        enabled.then(|| Self {
            lang: lang.to_owned(),
            roots: Some(Roots {
                local: root.join(lang),
                base: root.join(default),
                parent: parts.as_path().to_owned(),
            }),
        })
    }
}

fn editions(files: &[CheckFile], names: &[String]) -> Result<Vec<Option<Edition>>, String> {
    let all = names.iter().any(|n| n == "*");
    let mut unseen: BTreeSet<_> = names.iter().filter(|n| *n != "*").collect();
    let mut books = HashMap::new();
    let mut out = Vec::from_iter(files.iter().map(|_| None));
    for (slot, file) in out.iter_mut().zip(files) {
        if file.file_type != FileType::Markdown {
            continue;
        }
        let path = std::path::absolute(&file.path).map_err(|e| e.to_string())?;
        let dir = path.parent().unwrap();
        let Some(root) = dir.ancestors().find(|d| d.join("book.toml").is_file()) else {
            if all {
                *slot = Some(Edition {
                    lang: if dir.ends_with("zh") { "zh" } else { "en" }.into(),
                    roots: None,
                });
            }
            continue;
        };
        if !books.contains_key(root) {
            let manifest = root.join("book.toml");
            let raw = fs::read_to_string(&manifest)
                .map_err(|e| format!("{}: {e}", manifest.display()))?;
            let book: BookManifest =
                toml::from_str(&raw).map_err(|e| format!("{}: {e}", manifest.display()))?;
            let slug = book.slug.clone().unwrap_or_else(|| {
                slugify(&root.file_name().unwrap_or_default().to_string_lossy())
            });
            unseen.remove(&slug);
            let selected = all || names.contains(&slug);
            books.insert(root.to_owned(), (book, selected));
        }
        let (book, selected) = &books[root];
        if *selected {
            *slot = Edition::text(book, root, dir);
        }
    }
    if let Some(name) = unseen.first() {
        return Err(format!(
            "no Markdown found for book {name:?} under the requested paths"
        ));
    }
    Ok(out)
}

#[derive(Deserialize)]
struct Page {
    problems: Vec<Problem>,
    resources: Vec<Image>,
}
#[derive(Deserialize)]
struct Image {
    path: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    Error,
    Information,
}
#[derive(Deserialize)]
struct Problem {
    line: u32,
    column: u32,
    level: Level,
    code: String,
    message: String,
    hint: Option<String>,
}

impl Problem {
    fn diagnostic(self, file: &CheckFile) -> Diagnostic {
        let hint = self.hint.or_else(|| {
            Some(
                match self.code.as_str() {
                    "unknown-language" => {
                        "Use a registered language for highlighting or leave the code plain."
                    }
                    "MARKDOWN_NOT_READ" => {
                        "Wrap the label in double quotes and backticks to enable Markdown."
                    }
                    "STYLE_UNKNOWN_NODE" => {
                        "Use the ID of an existing diagram node in the style rule."
                    }
                    "unsafe-html" | "unknown-element" | "html-attribute" => {
                        "Remove the unsupported HTML or use Markdown instead."
                    }
                    "stray-html" => "Match the opening and closing HTML tags.",
                    "missing-file" => "Add the image to this edition or correct its path.",
                    "unsafe-link" => "Use a relative link or an HTTPS address.",
                    "component-syntax" => {
                        "Check the opening line and closing fence against the component guide."
                    }
                    _ => return None,
                }
                .into(),
            )
        });
        Diagnostic {
            file: file.rel.clone(),
            line: self.line,
            col: self.column,
            end_line: self.line,
            end_col: self.column,
            severity: match self.level {
                Level::Error => Severity::Error,
                Level::Information => Severity::Info,
            },
            source: "renderer",
            rule: self.code,
            message: self.message,
            hint,
            snippet: None,
        }
    }
}

#[derive(Deserialize)]
struct Index {
    blocks: Blocks,
}
#[derive(Deserialize)]
struct Blocks {
    blocks: Vec<Block>,
}
#[derive(Deserialize)]
struct Block {
    line: u32,
    kind: String,
    text: String,
}

// Comrak finds candidate source positions. Only warn for markers that
// actually survived as text in the published paragraph or table.
fn confirm_markers(bytes: &[u8], checks: &mut Vec<Diagnostic>) -> Result<(), String> {
    let marker =
        |d: &Diagnostic| matches!(d.rule.as_str(), "md/stray-emphasis" | "md/stray-math-delim");
    if checks.iter().any(marker) {
        let index: Index = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        let blocks = index.blocks.blocks;
        checks.retain(|d| {
            !marker(d)
                || blocks
                    .iter()
                    .rev()
                    .find(|b| b.line <= d.line)
                    .is_some_and(|b| {
                        matches!(b.kind.as_str(), "prose" | "table")
                            && b.text.contains(d.snippet.as_deref().unwrap_or(""))
                    })
        });
    }
    Ok(())
}

async fn page(
    pool: &Pool,
    file: &CheckFile,
    edition: &Edition,
) -> Result<(Vec<Diagnostic>, bool), String> {
    let ctx = CheckCtx {
        dir: file.path.parent().unwrap().to_owned(),
    };
    let request = Request {
        source: &file.source,
        lang: &edition.lang,
        files: None,
    };
    let bytes = pool.render(&file.path, Request { ..request }).await?;
    let mut page: Page = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    // Like publication, let the renderer locate missing references. Omit
    // all missing paths together to report every occurrence in one retry.
    if !page.resources.is_empty() {
        let files: BTreeMap<_, _> = page
            .resources
            .iter()
            .filter(|i| edition.picture(&ctx.dir, &i.path))
            .map(|i| (i.path.clone(), String::new()))
            .collect();
        if files.len() < page.resources.len() {
            let retry = pool
                .render(
                    &file.path,
                    Request {
                        files: Some(&files),
                        ..request
                    },
                )
                .await?;
            page = serde_json::from_slice(&retry).map_err(|e| e.to_string())?;
        }
    }
    let mut checks = MarkdownValidator.house_rules(file, &ctx, false);
    let clean = page.resources.is_empty() && page.problems.is_empty() && checks.is_empty();
    confirm_markers(&bytes, &mut checks)?;
    checks.extend(page.problems.into_iter().map(|p| p.diagnostic(file)));
    checks.sort_by_key(|d| (d.line, d.col));
    Ok((checks, clean))
}

pub(super) fn check(
    files: &[CheckFile],
    names: &[String],
    use_cache: bool,
) -> Result<Vec<Diagnostic>, String> {
    let editions = editions(files, names)?;
    let cache = (use_cache && editions.iter().any(Option::is_some))
        .then(Cache::open)
        .flatten();
    run(files, &editions, cache.as_ref())
}

fn run(
    files: &[CheckFile],
    editions: &[Option<Edition>],
    cache: Option<&Cache>,
) -> Result<Vec<Diagnostic>, String> {
    let mut jobs: Vec<_> = editions
        .iter()
        .enumerate()
        .filter_map(|(i, e)| e.as_ref().map(|e| (i, e)))
        .collect();
    let keys: Vec<_> = editions
        .iter()
        .zip(files)
        .map(|(ed, file)| Some(cache?.key(&ed.as_ref()?.lang, &file.source)))
        .collect();
    let hit = |i: usize| keys[i].is_some_and(|k| cache.is_some_and(|c| c.contains(&k)));
    jobs.retain(|(i, _)| !hit(*i));
    jobs.sort_by_key(|(i, _)| std::cmp::Reverse(files[*i].source.len()));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    std::thread::scope(|scope| {
        let legacy = scope.spawn(|| {
            files
                .iter()
                .enumerate()
                .filter(|(i, _)| editions[*i].is_none() || hit(*i))
                .map(|(i, file)| {
                    if editions[i].is_none() {
                        return (i, Ok((legacy_checks(file), false)));
                    }
                    // The cached worker answer never replaces local link checks.
                    let ctx = CheckCtx {
                        dir: file.path.parent().unwrap().to_owned(),
                    };
                    (
                        i,
                        Ok((MarkdownValidator.house_rules(file, &ctx, false), false)),
                    )
                })
                .collect::<Vec<_>>()
        });
        // Start the longest documents first. Reassemble by input index so
        // a slow diagram never stalls dispatch or changes diagnostic order.
        let mut results = runtime.block_on(async {
            let pool = Pool::new(8);
            let results = stream::iter(jobs)
                .map(|(i, e)| {
                    let task = page(&pool, &files[i], e);
                    async move { (i, task.await) }
                })
                .buffer_unordered(16)
                .collect::<Vec<_>>()
                .await;
            pool.shutdown().await;
            results
        });
        results.extend(legacy.join().unwrap());
        results.sort_by_key(|(i, _)| *i);
        let mut diagnostics = Vec::new();
        let mut additions = Vec::new();
        for (i, result) in results {
            let (checks, clean) = result?;
            if clean && let Some(key) = keys[i] {
                additions.push(key);
            }
            diagnostics.extend(checks);
        }
        if !additions.is_empty()
            && let Some(cache) = cache
        {
            // A read-only home or concurrent writer must never fail a check.
            let _ = cache.save(additions.into_iter());
        }
        Ok(diagnostics)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        check::collect_files,
        cli::{Cli, Command},
    };
    use clap::Parser;

    #[test]
    fn confirm_emphasis_against_published_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("page.md");
        fs::write(&path, "**出发。**然后休息\n\nA **literal marker\n").unwrap();
        let files = collect_files(&[path]).unwrap();
        assert!(legacy_checks(&files[0]).len() > 1);
        let found = check(&files, &["*".into()], false).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].line, 3);
    }

    #[test]
    fn cached_pages_recheck_links_and_never_hide_missing_pictures() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        fs::write(path.join("next.md"), "Continue").unwrap();
        fs::write(path.join("pic.svg"), "<svg/>").unwrap();
        fs::write(path.join("link.md"), "[Continue](next.md)").unwrap();
        fs::write(path.join("image.md"), "![Grid](pic.svg)").unwrap();
        let files = collect_files(&[path.join("link.md"), path.join("image.md")]).unwrap();
        let editions = editions(&files, &["*".into()]).unwrap();
        let load = || Cache::load(path.join("cache"), blake3::Hasher::new());
        assert!(run(&files, &editions, Some(&load())).unwrap().is_empty());
        let cache = load();
        assert!(cache.contains(&cache.key("en", &files[0].source)));
        assert!(!cache.contains(&cache.key("en", &files[1].source)));
        fs::remove_file(path.join("next.md")).unwrap();
        fs::remove_file(path.join("pic.svg")).unwrap();
        let cached = run(&files, &editions, Some(&cache)).unwrap();
        let fresh = run(&files, &editions, None).unwrap();
        assert_eq!(cached.len(), 2);
        assert_eq!(
            super::super::render_json(&cached),
            super::super::render_json(&fresh)
        );
    }

    #[test]
    fn selection_does_not_consume_paths() {
        let cli =
            Cli::try_parse_from(["liveview", "check", "--json", "--body-v2", "draft.md"]).unwrap();
        let Some(Command::Check(args)) = cli.command else {
            panic!()
        };
        assert_eq!(args.paths, [PathBuf::from("draft.md")]);
        assert_eq!(args.body_v2, ["*"]);
        assert!(args.json);
    }

    #[test]
    fn worker_reports_all_problems_and_catalog_suggestions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, ":::calout\nOne\n:::\n\n:::callout {knd=tip}\nTwo\n:::\n\n![A](a.svg)\n\n![B](b.svg)\n\n[Next](next.md)\n").unwrap();
        let files = collect_files(&[path]).unwrap();
        let found = check(&files, &["*".into()], false).unwrap();
        let rules: Vec<_> = found.iter().map(|d| (d.rule.as_str(), d.line)).collect();
        assert_eq!(
            rules,
            [
                ("unknown-component", 1),
                ("unknown-prop", 5),
                ("missing-file", 9),
                ("missing-file", 11),
                ("md/missing-asset", 13)
            ]
        );
        assert!(found[0].hint.as_ref().unwrap().contains("callout"));
        assert!(found[1].hint.as_ref().unwrap().contains("kind"));
        assert_eq!(found[0].severity, Severity::Error);
        assert_eq!(found[4].severity, Severity::Warning);
    }

    #[test]
    fn selected_text_uses_edition_fallback_and_preserves_notices() {
        let dir = tempfile::tempdir().unwrap();
        for slug in ["red", "blue"] {
            let root = dir.path().join(slug);
            fs::create_dir_all(root.join("en")).unwrap();
            fs::create_dir_all(root.join("zh/part")).unwrap();
            fs::create_dir_all(root.join("audio/zh")).unwrap();
            fs::write(
                root.join("book.toml"),
                format!(
                    "title='Example'\nslug='{slug}'\ndefault_lang='en'\n[langs.en]\n[langs.zh]\n"
                ),
            )
            .unwrap();
            fs::write(root.join("en/pic.svg"), "<svg/>").unwrap();
            fs::write(root.join("audio/zh/one.md"), ":::calout\nOne\n:::\n").unwrap();
            fs::write(
                root.join("zh/part/one.md"),
                "![A](../pic.svg)\n\n```invented\ncode\n```\n",
            )
            .unwrap();
        }
        let files = collect_files(&[dir.path().to_owned()]).unwrap();
        let found = check(&files, &["red".into()], false).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].rule, "md/missing-asset");
        assert_eq!(found[1].rule, "unknown-language");
        assert_eq!(found[1].severity, Severity::Info);
        assert!(check(&files, &["missing".into()], false).is_err());
    }
}
