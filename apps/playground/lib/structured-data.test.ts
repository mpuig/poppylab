import { describe, expect, it } from "vitest";
import { readPost } from "./posts";
import { SITE_AUTHOR } from "./site";
import { jsonLd, postData, websiteData } from "./structured-data";

const post = readPost(
  "2026-12-01-a-post.md",
  [
    "---",
    "title: A post",
    "subtitle: What it says",
    "tags: [protocol, consent]",
    "---",
    "",
    "Text.",
    "",
  ].join("\n"),
);
const figure = {
  url: "/posts/a-post/figure.png",
  width: 1440,
  height: 810,
  alt: "A figure",
};

describe("structured data", () => {
  it("names the site on the home page", () => {
    expect(websiteData()).toEqual({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Poppy Lab",
      url: "https://poppylab.dev/",
    });
  });

  it("describes a post as a BlogPosting, with its own figure", () => {
    expect(postData(post, figure, {})).toEqual({
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: "A post",
      description: "What it says",
      datePublished: "2026-12-01",
      url: "https://poppylab.dev/posts/a-post",
      mainEntityOfPage: "https://poppylab.dev/posts/a-post",
      image: "https://poppylab.dev/posts/a-post/figure.png",
      publisher: {
        "@type": "Organization",
        name: "Poppy Lab",
        url: "https://poppylab.dev/",
      },
      isPartOf: {
        "@type": "WebSite",
        name: "Poppy Lab",
        url: "https://poppylab.dev/",
      },
      inLanguage: "en",
      keywords: "protocol, consent",
    });
  });

  it("falls back to the posts' share image, and leaves out what a post lacks", () => {
    const bare = readPost("2026-12-02-bare.md", "---\ntitle: Bare\n---\n");
    const data = postData(bare);
    expect(data.image).toBe("https://poppylab.dev/share/posts.png");
    expect(data.description).toBe("Bare");
    expect(data).not.toHaveProperty("keywords");
  });

  it("names the site's author, and none when the site sets none", () => {
    expect(SITE_AUTHOR).toBe("Marc Puig");
    expect(postData(post, figure).author).toEqual({
      "@type": "Person",
      name: "Marc Puig",
    });
    expect(postData(post, figure, { author: undefined })).not.toHaveProperty(
      "author",
    );
  });

  it("can't be broken out of by the text it carries", () => {
    const hostile = { headline: "</script><script>alert(1)</script> & <b>" };
    const text = jsonLd(hostile);
    expect(text).not.toMatch(/[<>&]/);
    expect(text).toContain("\\u003c/script\\u003e");
    // The same data once parsed.
    expect(JSON.parse(text)).toEqual(hostile);
  });
});
