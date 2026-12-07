# Patrick Sheridan’s blog

A Zola site with a homepage, an About page, and separate Writing and Finance archives.

Use [Zola](https://www.getzola.org/documentation/getting-started/installation/) 0.23.6 to match the deployment workflow:

```sh
zola serve
```

Open the URL printed by Zola to preview changes. Run `zola build` to generate the static site in `public/`. The production URL is set in [zola.toml](./zola.toml).

Edit the bio and research interests in [content/about.md](./content/about.md). Add Writing posts under [content/blog/](./content/blog/) and Finance posts under [content/finance/](./content/finance/), with a title and date in their front matter:

```markdown
+++
title = "Post title"
date = 2026-12-07
description = "An optional summary for the post list."
+++

Post content goes here.
```

### Preview the retirement simulator

With [Rust](https://rustup.rs/) installed, build the browser module before running Zola:

```sh
rustup target add wasm32-unknown-unknown
sh scripts/build-retirement-wasm.sh
zola serve --drafts
```

The draft is in the Finance archive when previews include drafts. Rebuild the module after changing the Rust code. Run the model tests with `cargo test --locked --manifest-path retirement-model/Cargo.toml`. The generated WebAssembly file is ignored by Git; run the same build script before packaging the simulator for deployment.

## Publish to GitHub Pages

The account-level site at [sheridp.github.io](https://sheridp.github.io/) deploys from the [sheridp/sheridp.github.io](https://github.com/sheridp/sheridp.github.io) repository. Put the Zola source on that repository's `main` branch and make it the default branch. In [Settings → Pages](https://github.com/sheridp/sheridp.github.io/settings/pages), set the publishing source to **GitHub Actions**.

The [Pages workflow](./.github/workflows/pages.yml) builds and uploads `public/` as a Pages artifact on pushes to `main`. It can also be run manually from the [Actions tab](https://github.com/sheridp/sheridp.github.io/actions). No deployment branch or checked-in build output is needed.
