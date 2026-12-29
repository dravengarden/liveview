//! Compares the `/api/dag` answers of two servers over the same library, and
//! says in words what kind of difference there is.

use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// How many resources a message names.
const SHOWN: usize = 20;

/// The lists of a book's voices and contents have other addresses than before:
/// they tell of the audio switch, and of the speech engines and the fallback
/// voice in the environment. What they are made from is compared row by row in
/// the import.
fn expected_to_differ(resource: &Value) -> bool {
    let url = resource["url"].as_str().unwrap_or_default();
    resource["kind"] == "list"
        && ["/api/speech/", "/api/contents/"]
            .iter()
            .any(|list| url.starts_with(list))
}

/// Whether a transcript names the script of the default language. Earlier versions
/// left it out of the address.
fn names_default_script(resource: &Value) -> bool {
    let hash = resource["hash"].as_str().unwrap_or_default();
    let script = hash.split_once(":spoken:").map(|(_, script)| script);
    resource["kind"] == "spoken" && script.is_some_and(|script| script.contains(':'))
}

/// What may differ, and is left out of the comparison.
#[derive(Debug, PartialEq)]
pub(crate) struct Skipped {
    /// Lists of voices and contents.
    pub lists: usize,
    /// Transcripts of chapters that borrow the script of the default language.
    pub transcripts: usize,
}

/// The resources by kind and path. A path can be listed more than once.
type Resources = BTreeMap<(String, String), Vec<Value>>;

fn resources(dag: &Value) -> Result<Resources, String> {
    let list = dag["resources"].as_array();
    let mut all = Resources::new();
    for resource in list.ok_or("/api/dag: no resources")? {
        let mut resource = resource.clone();
        if expected_to_differ(&resource) {
            resource["hash"] = Value::Null;
        } else if names_default_script(&resource) {
            let hash = resource["hash"].as_str().unwrap_or_default();
            let (text, _) = hash.split_once(":spoken:").unwrap_or_default();
            resource["hash"] = format!("{text}:spoken").into();
        }
        let part = |name: &str| resource[name].as_str().unwrap_or_default().to_owned();
        all.entry((part("kind"), part("path")))
            .or_default()
            .push(resource);
    }
    for same in all.values_mut() {
        same.sort_by_cached_key(ToString::to_string);
    }
    Ok(all)
}

/// The fields in which two resources of one kind and path differ.
fn changed_fields(old: &[Value], new: &[Value]) -> String {
    if old.len() != new.len() {
        return format!("listed {} times instead of {}", new.len(), old.len());
    }
    let mut fields = BTreeSet::new();
    for (old, new) in old.iter().zip(new) {
        let names = [old, new].into_iter().filter_map(Value::as_object);
        fields.extend(
            names
                .flat_map(|object| object.keys())
                .filter(|name| old.get(name.as_str()) != new.get(name.as_str()))
                .cloned(),
        );
    }
    format!("another {}", Vec::from_iter(fields).join(", "))
}

/// Compare the answer of the earlier server with the one of the new store. The
/// order of the resources means nothing. Returns how many addresses may differ.
pub(crate) fn compare(before: &[u8], after: &[u8]) -> Result<Skipped, String> {
    let parse = |bytes| serde_json::from_slice(bytes).map_err(|e| format!("/api/dag: {e}"));
    let (before, after): (Value, Value) = (parse(before)?, parse(after)?);
    let (old, new) = (resources(&before)?, resources(&after)?);

    let mut lines = Vec::new();
    let names = [&before, &after].into_iter().filter_map(Value::as_object);
    for name in names.flat_map(|dag| dag.keys()).collect::<BTreeSet<_>>() {
        if name != "resources" && before[name] != after[name] {
            lines.push(format!(
                "another {name}: {} instead of {}",
                after[name], before[name]
            ));
        }
    }
    let mut counts: BTreeMap<(&str, &str), usize> = BTreeMap::new();
    let mut named = Vec::new();
    for key in old.keys().chain(new.keys()).collect::<BTreeSet<_>>() {
        let (what, detail) = match (old.get(key), new.get(key)) {
            (Some(old), Some(new)) if old == new => continue,
            (Some(old), Some(new)) => ("changed", format!(" ({})", changed_fields(old, new))),
            (Some(_), None) => ("missing", String::new()),
            _ => ("added", String::new()),
        };
        let (kind, path) = key;
        *counts.entry((kind, what)).or_default() += 1;
        named.push(format!("{what} {kind} {path}{detail}"));
    }
    if lines.is_empty() && named.is_empty() {
        let all = after["resources"].as_array().into_iter().flatten();
        let count = |is: fn(&Value) -> bool| all.clone().filter(|resource| is(resource)).count();
        return Ok(Skipped {
            lists: count(expected_to_differ),
            transcripts: count(names_default_script),
        });
    }
    if before["root"] == after["root"] {
        lines.insert(0, "the root is the same".into());
    }
    if !named.is_empty() {
        let counts = counts.iter();
        let counts = counts.map(|((kind, what), count)| format!("{count} {kind} {what}"));
        lines.push(format!("resources: {}", Vec::from_iter(counts).join(", ")));
    }
    let more = named.len().saturating_sub(SHOWN);
    lines.extend(
        named
            .into_iter()
            .take(SHOWN)
            .map(|line| format!("  {line}")),
    );
    if more > 0 {
        lines.push(format!("  and {more} more"));
    }
    Err(format!(
        "the new store answers another /api/dag:\n  {}",
        lines.join("\n  ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn resource(kind: &str, path: &str, hash: &str) -> Value {
        json!({"kind": kind, "path": path, "url": path, "hash": hash, "bytes": 1})
    }

    fn dag(root: &str, resources: &[Value]) -> Vec<u8> {
        json!({"protocol_version": 1, "root": root, "resources": resources})
            .to_string()
            .into_bytes()
    }

    #[test]
    fn lists_that_name_voices_may_have_other_addresses() {
        let text = resource("text", "tide/a.md", "h");
        let voices = |hash| resource("list", "/api/speech/tide", hash);
        let contents = |hash| resource("list", "/api/contents/tide?rendition=text", hash);
        let old = dag("r", &[text.clone(), voices("1"), contents("1")]);
        let new = dag("r", &[contents("2"), voices("2"), text.clone()]);
        let skipped = Skipped {
            lists: 2,
            transcripts: 0,
        };
        assert_eq!(compare(&old, &new), Ok(skipped));

        // They must still be there.
        let said = compare(&old, &dag("r", &[contents("2"), text])).unwrap_err();
        assert!(said.contains("1 list missing"), "{said}");
    }

    #[test]
    fn a_transcript_may_name_the_script_of_the_default_language() {
        let spoken = |hash| [resource("spoken", "tide/a.md#spoken", hash)];
        let old = dag("r", &spoken("h:r2:spoken"));
        let skipped = Skipped {
            lists: 0,
            transcripts: 1,
        };
        let new = dag("r", &spoken("h:r2:spoken:en:script"));
        assert_eq!(compare(&old, &new), Ok(skipped));
        for other in ["i:r2:spoken:en:script", "h:r2:spoken:script"] {
            assert!(compare(&old, &dag("r", &spoken(other))).is_err(), "{other}");
        }
    }

    #[test]
    fn a_difference_is_named_by_its_kind() {
        let old = [
            resource("text", "tide/a.md", "secret-1"),
            resource("audio", "tide/a.md#audio", "s"),
            resource("list", "/api/tree", "t"),
        ];
        let new = [
            resource("text", "tide/a.md", "secret-2"),
            resource("list", "/api/tree", "t"),
        ];
        let said = compare(&dag("same", &old), &dag("same", &new)).unwrap_err();
        assert!(said.contains("the root is the same"), "{said}");
        assert!(said.contains("1 audio missing, 1 text changed"), "{said}");
        assert!(
            said.contains("changed text tide/a.md (another hash)"),
            "{said}"
        );
        assert!(
            !said.contains("secret") && !said.contains("instead of"),
            "{said}"
        );

        let said = compare(&dag("one", &old), &dag("two", &old)).unwrap_err();
        assert!(
            said.contains(r#"another root: "two" instead of "one""#),
            "{said}"
        );
        assert!(!said.contains("resources:"), "{said}");
    }

    #[test]
    fn a_long_list_of_differences_is_cut() {
        let old: Vec<_> = (0..50)
            .map(|n| resource("text", &format!("{n}"), "h"))
            .collect();
        let said = compare(&dag("r", &old), &dag("r", &[])).unwrap_err();
        assert!(
            said.contains("50 text missing") && said.contains("and 30 more"),
            "{said}"
        );
    }
}
