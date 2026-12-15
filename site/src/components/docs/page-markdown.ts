import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

/** Serialize the current article only, including the currently selected examples. */
export function pageMarkdown(article: HTMLElement) {
  const copy = article.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("button,svg,[hidden],[aria-hidden=true],[aria-label='Link to this section']").forEach(el => el.remove());
  copy.querySelectorAll(".dc-field").forEach(field => {
    const name = field.querySelector("[data-component-part=field-name]");
    const body = field.querySelector("[data-component-part=field-content]");
    if (!name || !body) return;
    const heading = document.createElement("h4");
    const metadata = [...field.querySelectorAll("[data-component-part=field-meta] > *")];
    heading.textContent = [name, ...metadata].map(part => part.textContent).join(" · ");
    field.replaceChildren(heading, body);
  });
  copy.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(link => {
    if (link.parentElement?.matches("h1,h2,h3,h4")) link.replaceWith(...link.childNodes);
    else link.setAttribute("href", new URL(link.href, document.baseURI).href);
  });
  copy.querySelectorAll(".docs-code-block").forEach(block => {
    const pre = block.querySelector("pre");
    if (pre) block.replaceWith(pre);
  });
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  converter.use(gfm);
  return converter.turndown(copy);
}
