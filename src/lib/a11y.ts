/**
 * Icon-only buttons and links say what they do in a tooltip (`title`). Screen readers don't
 * reliably read that as the control's name, so give every one without text or a label of its own
 * an `aria-label` with the same words, and keep it in step as tooltips change.
 */
export function labelIconButtons(root: HTMLElement = document.body) {
  const SELECTOR = "button[title], a[title], [role='button'][title]";
  const label = (el: Element) => {
    const title = el.getAttribute("title");
    if (!title) return;
    // Only controls with no visible text; their first tooltip line is the name.
    if ((el.textContent ?? "").trim()) return;
    const name = title.split("\n")[0];
    if (el.getAttribute("aria-label") !== name && (!el.hasAttribute("aria-label") || el.hasAttribute("data-auto-label"))) {
      el.setAttribute("aria-label", name);
      el.setAttribute("data-auto-label", "");
    }
  };
  const scan = (node: ParentNode) => node.querySelectorAll(SELECTOR).forEach(label);
  scan(root);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") {
        if (r.target instanceof Element && r.target.matches(SELECTOR)) label(r.target);
      } else {
        r.addedNodes.forEach((n) => {
          if (n instanceof Element) {
            if (n.matches(SELECTOR)) label(n);
            scan(n);
          }
        });
      }
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
  return () => observer.disconnect();
}
