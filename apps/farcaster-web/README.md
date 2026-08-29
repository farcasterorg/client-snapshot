# farcaster-web

## Snap Compute (FIP-21) — linked snap packages

A Snap Compute snap is spec version `2.1`: the 2.0 element set plus a `compute`
envelope carrying a bytecode program the **client** runs, either once per
interaction (`finite`) or as a persistent ticking session (`continuous`).

Rendering needs nothing special — `2.1` rides on the 2.0 presenter, so
`SnapCard` draws a compute snap, `canvas` included, like any other. What the
host owes it is _execution_: calling the entrypoint where a POST would have
gone, answering syscalls, keeping state, pacing a session, and asking before it
acts in the viewer's name. That lives in `src/hooks/snap/useSnapCompute.ts` and
`src/lib/snap/`.

The packages are **not published**, so this app links them from a sibling
checkout of the [`snap-compute`](https://github.com/farcasterxyz/snap) repo:

| Dependency                | Resolves to                               | Provides                                                    |
| ------------------------- | ----------------------------------------- | ----------------------------------------------------------- |
| `@farcaster/snap`         | `../../../snap-compute/pkgs/snap`         | The `2.1` envelope schema and `SnapCard`, `canvas` included |
| `@farcaster/snap-compute` | `../../../snap-compute/pkgs/snap-compute` | SnapVM, the continuous harness, the SnapScript compiler     |

`apps/farcaster-mobile` still resolves `@farcaster/snap` from npm, and keeps the
`patches/@farcaster__snap.patch` react-native patch — a linked directory cannot
be patched, and that patch only concerns the native renderer.

### Setup

The checkout must sit next to this repo (`~/src/snap-compute` alongside
`~/src/monorepo-public`), and `pkgs/snap` publishes from `dist/`, which is
gitignored there. After a fresh clone of it:

```bash
cd ../../../snap-compute && pnpm install && pnpm --filter @farcaster/snap build
```

`@farcaster/snap-compute` needs no build — it is consumed from TypeScript
source, and Vite transpiles it. The VM is imported dynamically, so it lands in
its own chunk and only a viewer who meets a compute snap downloads it.

---

# Getting Started with Create React App

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in the development mode.\
Open [http://localhost:3000](http://localhost:3000) to view it in the browser.

The page will reload if you make edits.\
You will also see any lint errors in the console.

### `npm test`

Launches the test runner in the interactive watch mode.\
See the section about [running tests](https://facebook.github.io/create-react-app/docs/running-tests) for more information.

### `npm run build`

Builds the app for production to the `build` folder.\
It correctly bundles React in production mode and optimizes the build for the best performance.

The build is minified and the filenames include the hashes.\
Your app is ready to be deployed!

See the section about [deployment](https://facebook.github.io/create-react-app/docs/deployment) for more information.

### `npm run eject`

**Note: this is a one-way operation. Once you `eject`, you can’t go back!**

If you aren’t satisfied with the build tool and configuration choices, you can `eject` at any time. This command will remove the single build dependency from your project.

Instead, it will copy all the configuration files and the transitive dependencies (webpack, Babel, ESLint, etc) right into your project so you have full control over them. All of the commands except `eject` will still work, but they will point to the copied scripts so you can tweak them. At this point you’re on your own.

You don’t have to ever use `eject`. The curated feature set is suitable for small and middle deployments, and you shouldn’t feel obligated to use this feature. However we understand that this tool wouldn’t be useful if you couldn’t customize it when you are ready for it.

## Learn More

You can learn more in the [Create React App documentation](https://facebook.github.io/create-react-app/docs/getting-started).

To learn React, check out the [React documentation](https://reactjs.org/).
