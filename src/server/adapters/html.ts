/**
 * HTML/Markdown → TextBlocks with structure preserved (headings, list items, table rows with
 * their header), which is what the deadline extractor needs to use schedule tables correctly.
 * Scripts, styles, navigation and hidden elements are dropped; content is treated as data only.
 */
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import { marked } from "marked";
import type { TextBlock } from "../core/extract";

/**
 * Inline (phrasing) elements. Anything else is a block: a container with any non-inline child is
 * walked, not flattened. (An allow-list of block tags missed <main>, so a real course site whose
 * content sat in <main> became a single line — V2 validation on dsc-courses.github.io.)
 */
const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "br", "cite", "code", "data", "del", "dfn", "em", "font", "i", "img", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "wbr", "input", "button", "select", "textarea", "picture", "source", "math"]);
const isBlockChild = (c: AnyNode) => c.type === "tag" && !INLINE_TAGS.has((c as Element).tagName.toLowerCase()) && (c as Element).tagName.toLowerCase() !== "td";

function clean(t: string): string {
  return t.replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " ").trim();
}

export function htmlToBlocks(html: string, opts: { keepLinks?: boolean } = {}): { blocks: TextBlock[]; title: string | null; links: Array<{ text: string; href: string }> } {
  const $ = cheerio.load(html);
  $("script, style, noscript, template, svg, iframe, object, embed, form, nav, footer, [hidden], [aria-hidden=true]").remove();
  $('[style*="display:none"], [style*="display: none"]').remove();
  const title = clean($("h1").first().text()) || clean($("title").first().text()) || null;
  const blocks: TextBlock[] = [];
  const links: Array<{ text: string; href: string }> = [];
  if (opts.keepLinks) {
    $("a[href]").each((_, a) => {
      const href = $(a).attr("href");
      if (href) links.push({ text: clean($(a).text()), href });
    });
  }

  const emitTable = (table: Element) => {
    let header: string[] | undefined;
    $(table)
      .find("tr")
      .each((i, tr) => {
        const cells = $(tr)
          .children("th,td")
          .map((_, c) => clean($(c).text()))
          .get();
        if (cells.length === 0) return;
        const isHeader = $(tr).children("th").length === cells.length || (i === 0 && $(tr).parent().is("thead"));
        if (isHeader && !header) {
          header = cells;
          return;
        }
        blocks.push({ text: cells.join(" | "), kind: "table_row", cells, header: header ?? [] });
      });
  };

  const walk = (node: AnyNode) => {
    if (node.type !== "tag") return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "table") {
      emitTable(el);
      return;
    }
    const hasBlockChild = $(el).children().toArray().some(isBlockChild);
    if (/^h[1-6]$/.test(tag)) {
      const t = clean($(el).text());
      if (t) blocks.push({ text: t, kind: "heading", level: Number(tag[1]) });
      return;
    }
    if ((tag === "li" || tag === "p" || tag === "dd" || tag === "dt" || tag === "pre" || tag === "blockquote" || tag === "caption") && !hasBlockChild) {
      const t = clean($(el).text());
      if (t) blocks.push({ text: t, kind: tag === "li" ? "list_item" : "paragraph" });
      return;
    }
    if (!hasBlockChild && !INLINE_TAGS.has(tag)) {
      // Leaf container: split on <br>.
      const htmlInner = $(el).html() ?? "";
      for (const part of htmlInner.split(/<br\s*\/?>/i)) {
        const t = clean(cheerio.load(`<div>${part}</div>`)("div").text());
        if (t) blocks.push({ text: t, kind: "line" });
      }
      return;
    }
    $(el)
      .contents()
      .each((_, c) => {
        if (c.type === "text") {
          const t = clean($(c).text());
          if (t && t.length > 2) blocks.push({ text: t, kind: "line" });
        } else walk(c);
      });
  };
  const root = $("body").length ? $("body")[0] : $.root()[0];
  $(root)
    .contents()
    .each((_, c) => {
      if (c.type === "text") {
        const t = clean($(c).text());
        if (t) blocks.push({ text: t, kind: "line" });
      } else walk(c);
    });
  return { blocks, title, links };
}

export function htmlToText(html: string): string {
  return htmlToBlocks(html)
    .blocks.map((b) => b.text)
    .join("\n");
}

export function markdownToBlocks(md: string): { blocks: TextBlock[]; title: string | null } {
  const html = marked.parse(md, { async: false, gfm: true }) as string;
  const r = htmlToBlocks(html);
  return { blocks: r.blocks, title: r.title };
}
