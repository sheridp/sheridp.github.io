# Patrick Sheridan’s blog

A Zola site with a homepage, an About page, and a writing archive.

Use [Zola 0.22.0 or newer](https://www.getzola.org/documentation/getting-started/installation/):

```sh
zola serve
```

Open the URL printed by Zola to preview changes. Run `zola build` to generate the static site in `public/`. The production URL is set in [zola.toml](./zola.toml).

Edit the bio and research interests in [content/about.md](./content/about.md). Add posts under [content/blog/](./content/blog/) with a title and date in their front matter:

```markdown
+++
title = "Post title"
date = 2026-12-07
description = "An optional summary for the post list."
+++

Post content goes here.
```
