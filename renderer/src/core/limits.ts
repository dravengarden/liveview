// Keeps the time to parse in step with the length of the source. The parser compares
// some marks with every other one of the same paragraph; each limit here is far above
// what a person writes. Past it a mark is a plain character, and that is reported.

import { blockQuote, codeText, list, setextUnderline } from "micromark-core-commonmark";
import type { Construct, Effects, Extension, State, TokenizeContext } from "micromark-util-types";
import type { Place, Report } from "./problem.domain.ts";

/** Marks for emphasis in one paragraph, heading or cell. */
const EMPHASIS = 2000;
/** Comments and declarations, `<!…` and `<?…`, in one paragraph, heading or cell. */
const COMMENTS = 100;
/** Starts of a link or an image, `[` and `![`, in one paragraph, heading or cell. */
const LINKS = 5000;
/** Backticks in a row. Each length looks for its own end. */
const BACKTICKS = 100;
/** Columns before a quote or a list item. */
const INDENT = 200;

export function limits(report: Report): Extension {
  const reported = new WeakSet<TokenizeContext>();
  const exceeded = (context: TokenizeContext, what: string): void => {
    if (reported.has(context)) return;
    reported.add(context);
    const { line, column }: Place = context.now();
    report("unsupported", { line, column }, `This is more than the ${what} that are supported.`);
  };

  /** Reads the sign as text once a paragraph has too many. */
  const limited = (limit: number, what: string, isMark: (after: number | null) => boolean): Construct => {
    const counts = new WeakMap<TokenizeContext, number>();
    return {
      name: "limit",
      tokenize(effects, ok, nok): State {
        const after: State = (code) => {
          if (!isMark(code)) return nok(code);
          const count = (counts.get(this) ?? 0) + 1;
          counts.set(this, count);
          if (count <= limit) return nok(code);
          exceeded(this, what);
          effects.exit("data");
          return ok(code);
        };
        return (code) => {
          effects.enter("data");
          effects.consume(code);
          return after;
        };
      },
    };
  };

  const emphasis = limited(EMPHASIS, `${EMPHASIS} marks for emphasis in one paragraph`, () => true);
  const comments = limited(COMMENTS, `${COMMENTS} comments in one paragraph`, (code) => code === 33 || code === 63);

  const link = limited(LINKS, `${LINKS} links in one paragraph`, () => true);
  const image = limited(LINKS, `${LINKS} images in one paragraph`, (code) => code === 91);

  const backticks: Construct = {
    name: "limit",
    previous: codeText.previous,
    tokenize(effects, ok, nok): State {
      let size = 0;
      const run: State = (code) => {
        if (code === 96) {
          effects.consume(code);
          size += 1;
          return run;
        }
        if (size <= BACKTICKS) return nok(code);
        exceeded(this, `${BACKTICKS} backticks in a row`);
        effects.exit("data");
        return ok(code);
      };
      return (code) => {
        effects.enter("data");
        return run(code);
      };
    },
  };

  /** Only the marks of others and spaces can be before a quote or a list, so the column limits the depth. */
  const nested = (construct: Construct): Construct => {
    const own: Construct = {
      ...construct,
      name: `limited-${construct.name ?? ""}`,
      tokenize(effects, ok, nok): State {
        if (this.now().column <= INDENT) return construct.tokenize.call(this, effects, ok, nok);
        return (code) => {
          exceeded(this, `${INDENT} columns before a quote or a list item`);
          return nok(code);
        };
      },
      continuation: {
        ...construct.continuation,
        tokenize(effects, ok, nok): State {
          // On the next line the original looks for itself, and that one is off.
          const attempt: Effects["attempt"] = (next, found, missed) =>
            effects.attempt(next === construct ? own : next, found, missed);
          return construct.continuation?.tokenize.call(this, { ...effects, attempt }, ok, nok) ?? nok;
        },
      },
    };
    return own;
  };
  const quote = nested(blockQuote);
  const item = nested(list);

  return {
    disable: { null: ["blockQuote", "list"] },
    document: {
      42: item, 43: item, 45: item, 48: item, 49: item, 50: item, 51: item, 52: item, 53: item, 54: item, 55: item,
      56: item, 57: item, 62: quote,
    },
    flow: { 45: underline, 61: underline },
    text: { 33: image, 42: emphasis, 60: comments, 91: link, 95: emphasis, 96: backticks, 126: emphasis },
  };
}

/** The original looks through the whole document for each such heading. */
const underline: Construct = {
  ...setextUnderline,
  resolveTo(events, context) {
    let start = events.length - 1;
    while (start > 0 && !(events[start]?.[0] === "enter" && events[start]?.[1].type === "content")) start -= 1;
    const own = events.splice(start);
    // Pushed one by one: a very long heading has too many events for one call.
    for (const event of setextUnderline.resolveTo?.(own, context) ?? own) events.push(event);
    return events;
  },
};
