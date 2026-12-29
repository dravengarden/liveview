import type { ReactNode } from "react";
import type { Image, Inline } from "./model.domain.ts";

/** A run of text and the units inside it. */
export function InlineView({ content }: { readonly content: readonly Inline[] }): ReactNode {
  return content.map((inline, index) => <UnitView key={index} inline={inline} />);
}

function UnitView({ inline }: { readonly inline: Inline }): ReactNode {
  switch (inline.kind) {
    case "text":
      return inline.text;
    case "code":
      return <code>{inline.text}</code>;
    case "break":
      // The newline makes the page's text agree with the canonical text.
      return <><br />{"\n"}</>;
    case "strong":
      return <strong><InlineView content={inline.children} /></strong>;
    case "emphasis":
      return <em><InlineView content={inline.children} /></em>;
    case "strike":
      return <del><InlineView content={inline.children} /></del>;
    case "element": {
      const Element = inline.tag;
      return <Element title={inline.title}><InlineView content={inline.children} /></Element>;
    }
    case "image":
      return <ImageView image={inline} />;
    case "link":
      return <a href={inline.href} title={inline.title}><InlineView content={inline.children} /></a>;
  }
}

export function ImageView({ image: { src, alt, title, width, height } }: { readonly image: Image }): ReactNode {
  return <img src={src} alt={alt} title={title} width={width} height={height} loading="lazy" decoding="async" />;
}
