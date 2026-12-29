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

## chart

A line, area or grouped bar chart with a data table.

Name a dataset and its x and y columns in a scope, or supply a Markdown table. Axis labels are optional. Use markerLabel to name the reference line.

- `title` (string, required) what the chart shows
- `type` (line, area, bar, required)
- `markerLabel` (string) reference line label
- `data` (string) dataset
- `x` (object)
- `y` (array)
- `marker` (string) name of a numeric value on the horizontal axis

### Fixed values

~~~~markdown
:::chart Seeds per tray {type=bar}
| Tray | Seeds |
| --- | --- |
| A | 12 |
| B | 19 |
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

## explore

Change named inputs and follow the results in the same passage.

Ask one question. Put one state fence inside the group. Controls follow the bound chart. Use controls=start or controls=end to move them.

- `title` (string, required) question
- `controls` (start, end)

### A slider

~~~~markdown
:::explore How many seats?
~~~state
controls:
  rows: { kind: slider, label: Rows, min: 1, max: 12, start: 4 }
values: { seats: 'rows * 6' }
~~~
There are **{{seats}}** seats.
:::
~~~~

## figure

An image or diagram and its caption.

Give an image alternative text. Leave a blank line before the caption. Supply the image size with the file.


### A specimen

~~~~markdown
:::figure
![A pressed leaf](leaf.svg)

The central vein runs to the tip.
:::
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

## at

One note on a line or range.

Inside a listing. Count from one, including blank lines.

- `lines` (string, required) line numbers or ranges
## listing

One code block with notes on its lines.

Keep the code intact. Put each explanation under an at marker with a line number or range.

- `title` (string) what the code does
- 1 to 50 `at` children

### A running total

~~~~markdown
:::listing Counting
```js title="count.js" {2}
let n = 0
n++
```
:::at 1
Start at zero.
:::at {lines=2}
Add one.
:::
~~~~

## results

Show one to four numbers that follow the controls.

Name a slider or calculated value for each item. Put the most important result first.

- `items` (array, required)

### Capacity

~~~~markdown
:::explore Seats
~~~state
controls:
  rows: { kind: slider, label: Rows, min: 1, max: 8, start: 3 }
values: { seats: 'rows * 4' }
~~~
~~~results
items: [{ label: Capacity, value: seats, unit: seats }]
~~~
:::
~~~~

## step

One step.

Within steps or a walkthrough. Give each step a title and body.

- `title` (string, required) what to do
## steps

A procedure with a title and Markdown for each step.

Use for a sequence with examples, code or callouts in the steps.

- 2 to 12 `step` children

### Planting

~~~~markdown
:::steps
:::step Prepare the soil
Loosen the top layer.
:::step Sow
Cover the seeds lightly.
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

## walkthrough

Explain one diagram or code listing in order.

Give each step an on attribute with node ids or code line numbers and ranges. Separate several with spaces.

- `title` (string, required) what the walkthrough explains
- 2 to 9 `step` children

### A diagram

~~~~markdown
:::walkthrough Water cycle
```mermaid
flowchart LR
  A[Cloud] --> B[Rain]
```
:::step Gather {on=A}
Droplets collect.
:::step Fall {on="A B"}
Heavy drops fall.
:::
~~~~


### Code

~~~~markdown
:::walkthrough A greeting
```js
const name = 'Sky'
console.log(name)
```
:::step Name {on=1}
Choose a name.
:::step Print {on=2}
Write it out.
:::
~~~~
