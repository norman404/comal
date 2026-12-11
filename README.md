# comal

comal runs a JavaScript app, [minerva](https://github.com/norman404/minerva) and an optional Go worker as one stack. It finds what to run by convention, so there is no config file.

```text
client ──TCP──▶ minerva ──unix──▶ app      your JS server, any framework
                        └─unix──▶ worker   optional Go program for heavy endpoints
```

## Requirements

- [Go](https://go.dev/dl/) 1.26 or newer, to build minerva and the worker.
- Bun, or Node 22.18 or newer, to run the CLI.

## New project

```sh
bunx @norman404/comal init my-app
cd my-app
bun install
bun run dev
```

| Flag | What it adds |
| --- | --- |
| none | A Bun + Hono app behind the standard minerva, which sends every route to the app |
| `--minerva` | `cmd/minerva`, to configure minerva in Go: routes, auth and filters |
| `--worker` | `cmd/minerva` and `cmd/worker`, with a route that sends `/api/hello` to the Go worker |

## Add it to an existing app

Install it as a dev dependency:

```sh
bun add -d @norman404/comal
```

Add the scripts. comal runs `app:dev` and `app:start` to start your app:

```json
{
  "scripts": {
    "dev": "comal dev",
    "start": "comal start",
    "build": "comal build",
    "routes": "comal routes",
    "app:dev": "bun --watch src/index.ts",
    "app:start": "bun src/index.ts"
  }
}
```

Make the app listen on the unix socket that comal passes in `MINERVA_APP_SOCKET`:

```ts
Bun.serve({ unix: process.env.MINERVA_APP_SOCKET, fetch: app.fetch });
```

On Node it is `server.listen(process.env.MINERVA_APP_SOCKET)`.

To pin the minerva version, add a `go.mod` at the root with `tool github.com/norman404/minerva/cmd/minerva`.

## Conventions

| What the project has | What comal does |
| --- | --- |
| `cmd/minerva/` | Builds and runs your minerva |
| `go.mod` and no `cmd/minerva/` | Builds the standard minerva at the version in `go.mod` |
| No `go.mod` | Installs the standard minerva at the version this comal release pins |
| `cmd/worker/` | Builds and runs the worker, and tells minerva its socket |
| `app:dev` and `app:start` scripts | Start your app in `comal dev` and `comal start` |
| `app:build` script | Runs after the Go builds in `comal build` |

comal writes everything it produces to `.comal/`, with binaries in `.comal/bin` and sockets in `.comal/run`. Add it to `.gitignore`.

## Commands

| Command | What it does |
| --- | --- |
| `comal dev` | Builds the Go programs, then starts the app, the worker and minerva, in that order. When Go code changes, it rebuilds and restarts only the binaries that changed, so editing the worker keeps minerva's connections open. A crash of the worker or minerva leaves the rest running; if the app exits, everything stops. |
| `comal start` | Runs the stack from the last build with `app:start`. If any process exits, everything stops with a non-zero code, so systemd or your container can restart it. |
| `comal build` | Builds minerva and the worker for release, then runs `app:build` |
| `comal routes` | Prints where minerva sends each route |
| `comal init <dir>` | Scaffolds a new app, see above |

## Environment

comal loads `.env` from the project root and passes these variables to the three processes:

| Variable | Default |
| --- | --- |
| `MINERVA_LISTEN` | `127.0.0.1:8080` |
| `MINERVA_APP_SOCKET` | `.comal/run/app.sock` |
| `MINERVA_WORKER_SOCKET` | `.comal/run/worker.sock` when `cmd/worker` exists, empty otherwise |

Every other `MINERVA_*` variable reaches minerva unchanged. The [minerva README](https://github.com/norman404/minerva#environment) lists them.

## Testing helper

`@norman404/comal/testing` serves your app on a real unix socket in Bun tests, the way minerva reaches it:

```ts
import { serveOnUnixSocket } from "@norman404/comal/testing";

const server = await serveOnUnixSocket(createApp());
const response = await server.request("/api/health");
await server.close();
```

## Production

comal is a dev dependency, and your app never imports it at runtime. If you deploy with `comal start`, install the dev dependencies too: `bun install --production` leaves comal out. You can also run the three programs yourself: the binaries from `comal build` and your app, with the same `MINERVA_*` variables.

## Working on comal and minerva together

Clone both repositories side by side, then register the local comal and scaffold an app that uses both checkouts:

```sh
cd comal
bun install
bun run build
bun link
bun src/cli.ts init ../my-app --link
```

`--link` points the app at the local comal with `link:@norman404/comal` and adds a `replace` to `../minerva` in its `go.mod`.

## License

[MIT](LICENSE)
