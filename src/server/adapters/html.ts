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

  /** Cell text with a space where block elements and line breaks separate words ("Methodology<br>Lessons…"). */
  const cellText = (c: AnyNode) => {
    const copy = $(c).clone();
    copy.find("br").replaceWith(" ");
    copy.find("p, div, li, ul, ol, h1, h2, h3, h4, h5, h6, section, article, blockquote").each((_, e) => {
      $(e).prepend(" ").append(" ");
    });
    return clean(copy.text());
  };
  const emitTable = (table: Element) => {
    let header: string[] | undefined;
    const spans = new Map<number, { text: string; remaining: number }>();
    let group: AnyNode | null = null;
    $(table)
      .find("tr")
      .filter((_, tr) => $(tr).closest("table")[0] === table)
      .each((_, tr) => {
        const raw = $(tr).children("th,td").toArray();
        if (raw.length === 0) return;
        const isHeader = $(tr).children("th").length === raw.length && !$(tr).children('[scope="row"]').length || $(tr).parent().is("thead");
        // HTML row spans end at the row-group boundary, including rowspan="0".
        if (group !== tr.parent) spans.clear();
        group = tr.parent;
        const cells: string[] = [];
        for (const [i, span] of spans) {
          cells[i] = span.text;
          if (--span.remaining === 0) spans.delete(i);
        }
        let col = 0;
        for (const c of raw) {
          while (cells[col] !== undefined) col++;
          const width = Math.min(Math.max(Number.parseInt($(c).attr("colspan") ?? "1", 10) || 1, 1), 20);
          const height = Number.parseInt($(c).attr("rowspan") ?? "1", 10);
          const t = cellText(c);
          for (let k = 0; k < width; k++, col++) {
            cells[col] = isHeader || k === 0 ? t : "";
            if (height > 1 || height === 0) spans.set(col, { text: cells[col], remaining: height === 0 ? Infinity : height - 1 });
          }
        }
        // Malformed tables can leave holes before a carried cell.
        for (let i = 0; i < cells.length; i++) cells[i] ??= "";
        if (isHeader) {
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
