# Writing components

Open with `:::name Title {key=value}`. End with `:::`. A child ends at its next sibling or the parent's closing line.
Data fences accept YAML 1.2 or JSON. Write true and false for flags. Outside a scope, `{{name}}` stays literal.

## callout

Set aside a key point, a note, a prerequisite or a warning.

Use key for the central idea and warning for a costly mistake. Keep ordinary paragraphs in the flow.

Alias `prereq` sets `{"kind":"prereq"}`.

- `kind` (key, note, prereq, warning) defaults to note
- `title` (string) replaces the standard label

### A warning

~~~~markdown
:::callout Save a copy {kind=warning}
The next step replaces the file.
:::
~~~~

## diagram

Show a diagram from a Mermaid fence.

Use to show connections or a sequence of messages.

- `source` (string, required)

### A path

~~~~markdown
```mermaid
flowchart LR
  A[Spring] --> B[River]
```
~~~~

## fold

Put optional detail behind a native disclosure.

Give a proof or a longer example. Keep essential steps and warnings visible.

- `title` (string, required) what is inside
- `open` (boolean) starts open

### A proof

~~~~markdown
:::fold Why the result is even {open}
Each term has a matching partner.
:::
~~~~

## tab

One alternative.

Inside tabs only. Its next sibling ends the panel.

- `title` (string, required) short name for the alternative
## tabs

Several ways to do the same thing.

Offer alternatives such as languages or platforms. Use a list for consecutive steps.

- 2 to 5 `tab` children

### Two languages

~~~~markdown
:::tabs
:::tab JavaScript
```js
console.log(42)
```
:::tab Python
```python
print(42)
```
:::
~~~~
