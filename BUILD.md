# Building X Like Archive from source

This archive contains the source of the submitted add-on. The build bundles and minifies the TypeScript with [WXT](https://wxt.dev/) (Vite).

## Requirements

- Node.js 26.15.1
- npm 12.2.3
- Linux (built on Arch Linux)

## Steps

```sh
npm ci
npm run build
```

The add-on is written to `.output/firefox-mv3/`. Its files correspond to the uploaded package.

## Layout

- `extension/entrypoints/`: background script, popup and options page
- `extension/src/`: implementation

The only runtime dependency is [`idb`](https://github.com/jakearchibald/idb). The other packages are build and development tools.
