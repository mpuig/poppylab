/**
 * The structured data search engines read from a page (schema.org, as
 * JSON-LD): the site itself on the home page, and each post as a
 * `BlogPosting`. It says no more than the page shows.
 */
import type { Post } from "./posts";
import {
  SITE_AUTHOR,
  SITE_NAME,
  absolute,
  shareImage,
  type PageImage,
  type ShareImage,
} from "./site";

const site = { "@type": "WebSite", name: SITE_NAME, url: absolute("/") };

/** The home page's: the site, by its name and address. */
export const websiteData = () => ({
  "@context": "https://schema.org",
  ...site,
});

/**
 * A post's: what its page and its shared link show, the image included.
 * The author is named only when the site names one (`SITE_AUTHOR`).
 */
export function postData(
  post: Post,
  image: ShareImage | PageImage = "posts",
  { author }: { author?: string | undefined } = { author: SITE_AUTHOR },
) {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.subtitle || post.title,
    datePublished: post.date,
    url: post.canonical,
    mainEntityOfPage: post.canonical,
    image: shareImage(image).url,
    ...(author ? { author: { "@type": "Person", name: author } } : {}),
    publisher: { "@type": "Organization", name: SITE_NAME, url: site.url },
    isPartOf: site,
    inLanguage: "en",
    ...(post.tags.length ? { keywords: post.tags.join(", ") } : {}),
  };
}

/**
 * The data as the text of a `<script type="application/ld+json">`. Every
 * `<`, `>` and `&` is written as a JSON escape, so no text in it, such as
 * a title with `</script>` in it, can end the script or start a tag; the
 * JSON reads the same.
 */
export const jsonLd = (data: unknown) =>
  JSON.stringify(data).replace(
    /[<>&]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
