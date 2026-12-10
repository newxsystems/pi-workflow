// The website key that makes two businesses the same site, and the stored form of that website.
const SHARED_HOSTS = new Set(["facebook.com", "instagram.com", "yelp.com", "linktr.ee", "sites.google.com", "google.com"]);

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * The key is the lowercase host without `www.` or `m.`. On a shared platform the path is part of it, so two businesses
 * with a Facebook page are not the same. Null when no key can be read from the URL.
 */
export function siteKeyOf(website: string): string | null {
  const trimmed = website.trim();
  if (trimmed === "") return null;
  let url: URL;
  try {
    url = new URL(SCHEME.test(trimmed) ? trimmed : `http://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
  if (!host.includes(".")) return null;
  if (!SHARED_HOSTS.has(host)) return host;
  const path = url.pathname.replace(/\/+$/, "");
  return path === "" ? host : `${host}${path}`;
}

/** The host part of a key, for the CRM's `ilike` search. */
export function websiteHost(key: string): string {
  return key.split("/")[0] ?? key;
}

/** The website as gmap-crawler's leads were stored: no scheme, no `www.`, no query, no fragment, no trailing slash. */
export function displayWebsite(website: string): string {
  return website
    .trim()
    .replace(/[?#].*$/, "")
    .replace(SCHEME, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "");
}
