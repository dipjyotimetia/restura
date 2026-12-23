# README assets

Files referenced by the root `README.md`.

| File         | Used for                                |
| ------------ | --------------------------------------- |
| `banner.webp` | Hero banner. `npm run social:render` writes it, together with the Open Graph card and `social-preview.png` |
| `restura-demo.gif` | Fourteen-second loop under the README intro: the sample collection, an HTTP POST, a gRPC call, the command palette and a live SSE stream, from the web app |
| `restura-screenshot.png` | Still of the web app after an HTTP POST, for listings and social posts |

Both were captured from a local web build at v1.28.0 with the sample collection,
after the denser layout of #1540. Replace them when the UI changes noticeably, then run
`npm run social:render`, because the banner and cards contain an app screenshot. A desktop
recording that shows an MCP approval card would make a stronger first frame.
