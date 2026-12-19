import sanitize from "sanitize-html";
import Turndown from "turndown";

// Article HTML <-> Markdown, shared by Notes publishing (notes-blog.ts) and the
// one-time move of the old blog's posts into the public site's backend.
export function cleanArticle(html: string): string {
  return sanitize(html, { allowedTags: [...sanitize.defaults.allowedTags, "img", "h1", "h2", "span", "u", "mark", "input"],
    allowedAttributes: { a: ["href", "title"], img: ["src", "alt", "title", "width", "height", "data-align", "data-size"], "*": ["style"], code: ["class"], input: ["type", "checked", "disabled"] },
    allowedSchemes: ["https", "http", "mailto"], allowedStyles: { "*": {
      color: [/^#[\da-f]{3,8}$/i, /^rgb[a]?\([\d., %]+\)$/], "background-color": [/^#[\da-f]{3,8}$/i, /^rgb[a]?\([\d., %]+\)$/],
      "text-align": [/^(left|center|right|justify)$/], "font-weight": [/^(bold|normal|[1-9]00)$/], width: [/^\d+(px|%)$/] } },
    transformTags: { input: (_tag, attrs) => ({ tagName: "input", attribs: { type: "checkbox", disabled: "", ...(attrs.checked !== undefined ? { checked: "" } : {}) } }) } });
}
const td = new Turndown({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
td.keep(["table", "span", "u", "mark"]);
// Keep presentation that ordinary Markdown cannot represent when pulling a post.
td.addRule("formattedBlocks", {
  filter: node => /^(P|H[1-6]|IMG)$/.test(node.nodeName) &&
    (node.hasAttribute("style") || node.hasAttribute("data-align") || node.hasAttribute("width")),
  replacement: (_content, node) => `\n\n${(node as unknown as { outerHTML: string }).outerHTML}\n\n`,
});
td.addRule("taskItem", {
  filter: node => node.nodeName === "LI" && !!node.querySelector('input[type="checkbox"]'),
  replacement: (content, node) => {
    const checked = node.querySelector("input")?.hasAttribute("checked");
    return `- [${checked ? "x" : " "}] ${content.trim()}\n`;
  },
});
export function articleMarkdown(title: string, html: string): string {
  return `# ${title.replace(/[\r\n]+/g, " ")}\n\n${td.turndown(cleanArticle(html || "")).trim()}\n`;
}
