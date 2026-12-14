# Pocketwatch UK theme

The Shopify theme for the Pocketwatch UK store, based on Shopify's [Horizon](https://github.com/Shopify/horizon) theme (v4.5.0).

## Branches

| Branch    | Purpose                                                        | Connected Shopify theme      |
|-----------|----------------------------------------------------------------|------------------------------|
| `main`    | What customers see. Only changes reviewed on `develop` land here. | The **published** (live) theme |
| `develop` | Work in progress. Check changes here before going live.       | An **unpublished** preview theme |

## Workflow

1. Make changes on a feature branch cut from `develop`, e.g. `feature/product-page`.
2. Open a pull request into `develop` and merge it. Shopify syncs the change to the preview theme within a minute or so.
3. Check the preview theme (Online Store, then Themes, then the `develop` theme's **Preview**).
4. When happy, open a pull request from `develop` into `main` and merge it. The live theme updates.

To roll back, revert the merge commit on `main`.

## Connecting the repo in Shopify

Do this once for each branch, starting with `develop`:

1. In Shopify admin go to **Online Store, then Themes**.
2. Click **Add theme, then Connect from GitHub**, and log in to GitHub if asked.
3. Pick the `aaron-pearson-ss` account, the `pocketwatch-uk-theme` repo, and the branch.
4. The theme appears in your theme library. Connect `develop` and keep it unpublished. Connect `main` and **publish** it when you're ready to go live.

## Theme editor changes sync back

Changes made in the Shopify theme editor (section settings, page layouts, colours) are committed by Shopify straight to the connected branch. Edits on the preview theme land on `develop`, edits on the live theme land on `main`. Always pull the latest before starting new work, and prefer making editor changes on the preview theme so they flow through the normal `develop` to `main` route.

## Local development (optional)

With [Shopify CLI](https://shopify.dev/docs/storefronts/themes/tools/cli) installed:

```sh
shopify theme dev --store your-store.myshopify.com
```

This serves the theme locally with hot reload against your store's real products. Run `shopify theme check` to lint before opening a pull request.
