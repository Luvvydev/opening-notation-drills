import React, { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { site, getRouteSeo } from "../seoRoutes";

function setMeta(selector, attr, value) {
  if (typeof document === "undefined") return;
  let el = document.querySelector(selector);
  if (!el) {
    el = document.createElement("meta");
    if (attr === "property") {
      el.setAttribute("property", selector.replace('meta[property="', "").replace('"]', ""));
    } else {
      el.setAttribute("name", selector.replace('meta[name="', "").replace('"]', ""));
    }
      document.head.appendChild(el);
  }
  if (attr === "property") {
    el.setAttribute("property", selector.replace('meta[property="', "").replace('"]', ""));
  } else {
    el.setAttribute("name", selector.replace('meta[name="', "").replace('"]', ""));
  }
  el.setAttribute("content", value || "");
}

function setLink(rel, href) {
  if (typeof document === "undefined") return;
  let el = document.querySelector(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", rel);
    document.head.appendChild(el);
  }
  el.setAttribute("href", href || "");
}

// Reset route metadata on SPA navigation, including routes without a page SEO component.
export function RouteSEO() {
  const location = useLocation();
  const info = getRouteSeo(location.pathname);
  return <SEO title={info.title} description={info.description} canonical={info.canonical ? site + info.canonical : null} robots={info.noindex ? "noindex, follow" : "index, follow"} resetCanonical />;
}

export default function SEO({ title, description, canonical, image, type = "website", robots, resetCanonical = false }) {
  useEffect(() => {
    if (typeof document === "undefined") return;

    if (title) {
      document.title = title;
      setMeta('meta[property="og:title"]', "property", title);
      setMeta('meta[name="twitter:title"]', "name", title);
    }

    if (description) {
      setMeta('meta[name="description"]', "name", description);
      setMeta('meta[property="og:description"]', "property", description);
      setMeta('meta[name="twitter:description"]', "name", description);
    }

    if (canonical) {
      const url = new URL(canonical);
      if (url.origin === site && url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "") + "/";
      setLink("canonical", url.href);
      setMeta('meta[property="og:url"]', "property", url.href);
    } else if (resetCanonical) {
      const link = document.querySelector('link[rel="canonical"]');
      const og = document.querySelector('meta[property="og:url"]');
      if (link) link.remove();
      if (og) og.remove();
    }
    if (robots) setMeta('meta[name="robots"]', "name", robots);

    if (image) {
      setMeta('meta[property="og:image"]', "property", image);
      setMeta('meta[name="twitter:image"]', "name", image);
    }

    setMeta('meta[property="og:type"]', "property", type);
    setMeta('meta[property="og:site_name"]', "property", "ChessDrills");
    setMeta('meta[name="twitter:card"]', "name", "summary_large_image");
  }, [title, description, canonical, image, type, robots, resetCanonical]);

  return null;
}
