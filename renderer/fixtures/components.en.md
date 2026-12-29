# Making a pinwheel

:::callout {kind=key}
A loose pin lets the paper turn.
:::

:::steps
:::step Cut
Cut a square along its diagonals. Stop before the centre.
:::step Fold
Bring alternate corners together.
:::

:::walkthrough Follow the breeze
~~~mermaid
flowchart LR
  W[Wind] --> P[Paper] --> A[Axle]
~~~
:::step Push {on="W P"}
The wind meets the folded paper.
:::step Turn {on=A}
The paper spins around the pin.
:::

:::explore Count the turns
~~~state
controls:
  rate: {kind: slider, label: Turns per minute, min: 1, max: 10, start: 4}
data:
  turns:
    range: {name: minute, from: 0, to: 3}
    add: {total: 'minute * rate'}
values: {end: '3 * rate'}
~~~
~~~chart
title: Count the turns
type: line
data: turns
x: {column: minute, label: Minutes}
y: [{column: total, label: Turns}]
~~~
~~~results
items: [{label: After three minutes, value: end}]
~~~
:::

:::tabs
:::tab By hand
Multiply the rate by three.
:::tab By machine
~~~js
const turns = rate => 3 * rate
~~~
:::

:::fold Try a different shape
Use a wider fold and compare the rates.
:::
