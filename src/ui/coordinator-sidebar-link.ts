import { useHostContext, useHostLocation, useHostNavigation } from "@paperclipai/plugin-sdk/ui";
import { useEffect, useRef } from "react";

const sidebarSelector = 'aside.coordinator-sidebar nav[aria-label="Workspace navigation"]';
const moreSelector = ':scope > .design-sidebar-primary > button[aria-label="More workspace pages"]';

export function useCoordinatorSidebarLink(
  route: string,
  labelForLanguage: (language: string) => string,
  iconPath: string,
) {
  const { companyId, companyPrefix } = useHostContext();
  const { pathname } = useHostLocation();
  const { navigate, resolveHref } = useHostNavigation();
  const linkRef = useRef<HTMLAnchorElement | null>(null);
  const href = resolveHref(route);
  const issuesHref = resolveHref("/issues");
  const active = pathname === href || pathname.startsWith(`${href}/`);

  useEffect(() => {
    if (!companyId || !companyPrefix) return;
    const link = document.createElement("a");
    link.href = href;
    link.className = "design-sidebar-item flex items-center gap-2.5 rounded-lg py-1.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring";

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "size-4 shrink-0");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", iconPath);
    svg.append(path);

    const label = document.createElement("span");
    label.className = "truncate";
    link.append(svg, label);
    link.addEventListener("click", event => {
      if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      navigate(route);
    });
    linkRef.current = link;

    let scheduled: number | undefined;
    const sync = () => {
      scheduled = undefined;
      const sidebars = document.querySelectorAll<HTMLElement>(sidebarSelector);
      const sidebar = sidebars.length === 1 ? sidebars[0] : null;
      const triggers = sidebar?.querySelectorAll(moreSelector);
      const more = triggers?.length === 1 ? triggers[0] : null;
      const links = [...(more?.parentElement?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])];
      const sameCompany = links.some(anchor => anchor.getAttribute("href") === issuesHref);
      const duplicate = links.some(anchor => anchor !== link && anchor.pathname.replace(/\/$/, "") === href);
      if (!more || !sameCompany || duplicate) {
        link.remove();
        return;
      }
      const text = labelForLanguage(document.documentElement.lang);
      if (label.textContent !== text) label.textContent = text;
      if (link.parentElement !== more.parentElement) more.before(link);
    };

    // Batch host DOM changes while a task or chat is streaming.
    const observer = new MutationObserver(records => {
      if (scheduled !== undefined) return;
      const affectsNavigation = records.some(({ type, target }) =>
        type === "childList" || target === document.documentElement ||
        (target instanceof Element && (target.matches("aside, nav") || target.closest("nav"))),
      );
      if (affectsNavigation) scheduled = window.setTimeout(sync, 125);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "class", "aria-label"] });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    sync();
    return () => {
      observer.disconnect();
      window.clearTimeout(scheduled);
      link.remove();
      linkRef.current = null;
    };
  }, [companyId, companyPrefix, href, iconPath, issuesHref, labelForLanguage, navigate, route]);

  useEffect(() => {
    if (active) linkRef.current?.setAttribute("aria-current", "page");
    else linkRef.current?.removeAttribute("aria-current");
  }, [active, companyId, companyPrefix, href, navigate]);
}
