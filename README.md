<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/statusok/svg/statusok-logo-dark.svg">
    <img src="public/brand/statusok/svg/statusok-logo-light.svg" alt="StatusOK" width="320">
  </picture>
</h1>

<p align="center">English · <a href="README.pt-BR.md" lang="pt-BR">Português (Brasil)</a></p>

<p align="center">
  <strong>An open-source status page you can host yourself.</strong><br>
  Show which services are up, browse daily uptime, and keep users informed during incidents.
</p>

<p align="center">
  <a href="#quick-start-with-docker"><img src="https://img.shields.io/badge/Docker-Compose-1D63ED?logo=docker&amp;logoColor=white" alt="Docker Compose"></a>
  <a href="#cloudflare-workers"><img src="https://img.shields.io/badge/Cloudflare-Workers-AE4912?logo=cloudflare&amp;logoColor=white" alt="Cloudflare Workers"></a>
  <a href="#development"><img src="https://img.shields.io/badge/Node.js-22.13%2B-2E703B?logo=nodedotjs&amp;logoColor=white" alt="Node.js 22.13 or later"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/sergioamim/status-ribbon?color=6E53A2" alt="MIT License"></a>
  <a href="https://github.com/sergioamim/status-ribbon/stargazers"><img src="https://img.shields.io/github/stars/sergioamim/status-ribbon?logo=github&amp;color=596778" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start-with-docker"><strong>Quick start</strong></a> ·
  <a href="#cloudflare-workers">Cloudflare Workers</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#operations">Operations</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <a href="docs/status-ribbon-preview.png"><img src="docs/status-ribbon-preview.png" width="740" alt="StatusRibbon in dark mode showing three services and their daily uptime across three months"></a>
  <br>
  <sub>Public status page with example data. Select the image for a closer look.</sub>
</p>

## What you can do

- Show the current state of each service and browse daily availability by month or quarter.
- Publish incidents, updates, scheduled maintenance, and post-mortems from the Admin Studio.
- Monitor public HTTPS endpoints or receive signed alert events from an external monitoring system.
- Adjust branding, service groups, colors, time zone, and theme. The public page supports English and Brazilian Portuguese. The Admin Studio interface is in Brazilian Portuguese.
- Read public status and history as JSON, with ETag-based revalidation.

## Installation options

| Run it on | What you need | Guide |
| --- | --- | --- |
| Your own server or laptop | Docker Compose and a local SQLite volume | [Docker quick start](#quick-start-with-docker) |
| Cloudflare | Workers, D1, KV, and Durable Objects | [Cloudflare setup](#cloudflare-workers) |
| Your development machine | Node.js 22.13+ and npm | [Run from source](#development) |

## Quick start with Docker

You need Git, Docker, Docker Compose v2, and a POSIX shell with OpenSSL. The example starts a local instance with one manually managed component.

```sh
git clone https://github.com/sergioamim/status-ribbon.git
cd status-ribbon
cp status.config.example.yaml config/status.config.yaml
cp .env.example .env
openssl rand -hex 32
```

Set `STATUS_BOOTSTRAP_TOKEN` in `.env` to the value you just generated. The Compose service binds to localhost by default.

```sh
docker compose config --quiet
docker compose up --build -d --wait
curl --fail http://127.0.0.1:3000/healthz
```

1. Open [the public page](http://localhost:3000/) and [the admin setup](http://localhost:3000/admin/setup).
2. Use the bootstrap token to create your first administrator. Subsequent sign-ins use `/admin/login`.
3. Remove the bootstrap token from `.env` after setup, then run `docker compose up -d --force-recreate`.
4. To enable public HTTPS access, put a reverse proxy in front of the published localhost port and set `STATUS_PUBLIC_ORIGIN` in `.env` to your HTTPS origin, such as `https://status.example.com`.

Docker stores SQLite and the last published snapshot in the `status-data` volume. Run one instance per volume. Use an SQLite-aware backup or stop the service before copying its data. Keep the volume when upgrading.

## Cloudflare Workers

You need Node.js **22.13 or later**, npm, and a Cloudflare account with Workers, D1, KV, and Durable Objects enabled. The template schedules checks every five minutes.

### Run locally

```sh
git clone https://github.com/sergioamim/status-ribbon.git
cd status-ribbon
npm ci
cp status.config.example.yaml config/status.config.yaml
npm run build
npm run db:migrate:local
npm run dev -- --test-scheduled \
  --var "STATUS_CONFIG:$(cat config/status.config.yaml)" \
  --var "STATUS_LOCAL_BOOTSTRAP:1"
```

From a second terminal, trigger the scheduled task once to load the example services and publish the snapshot.

```sh
curl --fail http://localhost:8787/__scheduled
```

Open [the public page](http://localhost:8787/) or [local admin setup](http://localhost:8787/admin/setup). The loopback-only bootstrap setting is for local development.

### Deploy to your Cloudflare account

```sh
npx wrangler login
npx wrangler d1 create status-ribbon
npx wrangler kv namespace create status-ribbon-snapshots
cp wrangler.example.jsonc wrangler.local.jsonc
```

1. Set the D1 database name and ID and the KV namespace ID in `wrangler.local.jsonc`. The bindings are named `STATUS_DB`, `STATUS_SNAPSHOTS`, and `STATUS_PUBLICATION`. If either sample rate-limit namespace ID is already in use by another Worker in your account, choose unused IDs.
2. Edit `config/status.config.yaml` with your brand and components. Generate a bootstrap token for the first administrator and keep the file local.

```sh
umask 077
printf 'STATUS_BOOTSTRAP_TOKEN=%s\n' "$(openssl rand -hex 32)" > .env.worker
npm run build
npm run db:migrate:remote -- --config wrangler.local.jsonc
npx wrangler deploy --config wrangler.local.jsonc \
  --var "STATUS_CONFIG:$(cat config/status.config.yaml)" \
  --secrets-file .env.worker
```

3. Wait for the first scheduled run to publish your services. On the Worker’s HTTPS URL, open `/admin/setup` and use the token from `.env.worker` to create your administrator.
4. Remove the bootstrap token from the Worker and from your local secrets file after setup.

```sh
npx wrangler secret delete STATUS_BOOTSTRAP_TOKEN --config wrangler.local.jsonc
```

The first deploy provisions the `StatusPublication` Durable Object. D1 stores measurements and admin data, KV serves the published snapshot, and the Durable Object serializes updates to it. When adding or changing a Durable Object class, use the deployment flow that applies its migration. [Durable Object deployment](https://developers.cloudflare.com/durable-objects/get-started/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Configuration

Start with [`status.config.example.yaml`](status.config.example.yaml). On Docker and Node, point `STATUS_CONFIG_FILE` to the YAML file. On Workers, pass the YAML through `STATUS_CONFIG`. The configuration seeds new records. Use the Admin Studio to edit previously seeded components and settings.

| Setting | Controls |
| --- | --- |
| `brand` and `palette` | Site name, subtitle, logos, and status colors |
| `locale`, `timezone`, `defaultTheme` | Public language, IANA time zone, and light, dark, or system theme |
| `groups` and `components` | Which services appear, how they are grouped, and their signal mode |
| `probeAllowlist` and `components[].probe` | Exact HTTPS URLs approved for synthetic checks and optional content or latency thresholds |

Local logos go under `public/brand/` before the build. Use their site-relative paths in the YAML. You can also use HTTPS image URLs.

### Add a synthetic check

Replace the example URL with a public HTTPS endpoint you control that returns a successful response directly. Add the exact URL to the allowlist. Choose endpoints that can be read repeatedly without changing application state.

```yaml
probeAllowlist:
  - https://api.example.com/health
components:
  - slug: api
    name: API
    description: Public API availability
    signalMode: SYNTHETIC
    failureThreshold: 2
    recoveryThreshold: 2
    probe:
      url: https://api.example.com/health
      timeoutMs: 5000
```

The default availability policy uses confirmed observations. A gap in coverage appears as **No data**. Five-minute checks provide an estimate of availability between observations. Redirects are blocked, so configure the final HTTPS endpoint.

### Configure alerts and admin options

| Runtime setting | When to use it |
| --- | --- |
| `STATUS_BOOTSTRAP_TOKEN` | Create the first administrator. Keep the token secret and remove it after setup. |
| `STATUS_TOTP_ENCRYPTION_KEY` | Enable TOTP administration. Generate a stable key with `openssl rand -hex 32`. |
| `STATUS_INGESTION_SECRET` and `STATUS_ALERT_COMPONENT_MAP` | Receive authenticated alerts. The map is a JSON object that maps each alert ID to a component slug. |
| `STATUS_PREVIEW_ACCESS_TOKEN` | Put the instance behind HTTP Basic authentication. The username is `status`. |
| `STATUS_RAW_RETENTION_DAYS` | Change how long individual check observations are kept. The default is 14 days. |
| `STATUS_PUBLIC_INDEXING` | Set `index` to opt into indexable public pages. The default is `noindex`. |

For Alertmanager or Grafana, configure a relay that sends signed firing and resolved events using the [StatusRibbon ingestion contract](src/worker.tsx). For alert-only components, the relay also needs to send periodic coverage confirmations so the page can measure availability while alerts are quiet. Manual components can receive a time-bounded confirmation from the Admin Studio.

## Install the PWA and receive outage alerts

Open the public status page in your browser and install it from the browser menu. On iPhone and iPad (iOS or iPadOS 16.4+), open it in Safari, choose **Add to Home Screen**, and launch it from the new icon. In the installed app, tap **Enable alerts** and allow notifications. **Disable alerts** removes the subscription for that device.

To enable Web Push on your HTTPS instance, apply pending migrations and generate a VAPID secret file outside the repository:

```sh
node scripts/generate-web-push-secret.mjs https://status.example.com /secure/status-push.json
```

For Workers, pass the file to `wrangler versions upload --secrets-file` and promote the candidate version. For Docker or Node, set `STATUS_WEB_PUSH_VAPID` to the JSON string under that key in the generated file using your private environment configuration. Keep the same key pair across deployments. Rotating it can require users to subscribe again.

New confirmed partial or major outages in public services are broadcast to opted-in devices. Touching the notification opens the public page.

## Operations

On Cloudflare, KV serves the two most recent public snapshots using `status:snapshot:slot-a` and `status:snapshot:slot-b`. Availability history, incidents, and maintenance records live in D1.

When upgrading an existing Worker, wait for both KV slots to contain valid snapshots and verify the public history. Then remove the old snapshot keys from that instance's KV namespace. These are the versioned `status:snapshot:r-…` or `status:snapshot:v-…` keys and the old `status:snapshot:published`, `status:snapshot:current`, and `status:snapshot:unknown` keys, if present. Keep both slots and all other keys. Releases before the two-slot format need the old keys to serve the page immediately after a rollback. [Cloudflare KV commands](https://developers.cloudflare.com/workers/wrangler/commands/kv/)

| Route | Use |
| --- | --- |
| `/` | Service status and quarterly availability strips |
| `/history` | Current month, with links to earlier months |
| `/admin` | Protected Admin Studio |
| `/public-api` | JSON API documentation and examples |
| `/api/v1/status` | Public snapshot |
| `/api/v1/history/1.json` | Latest three-month history window |
| `/healthz` | Runtime health endpoint |

Run the smoke check against your own public page after changes.

```sh
STATUS_SMOKE_ORIGIN=https://status.example.com npm run smoke
```

The smoke command checks the rendered page, JSON API, cache revalidation, and access protection for the admin API.

When upgrading, keep the existing storage resources and validate against a backup or a staging copy first. Docker applies pending SQLite migrations on startup. On Workers, apply D1 migrations before deploying the new build. Keep runtime secrets in the provider’s secret store or in ignored local environment files.

## Development

Run the application directly with Node.js 22.13 or later to test the SQLite runtime.

```sh
npm ci
cp status.config.example.yaml config/status.config.yaml
npm run check
HOST=127.0.0.1 STATUS_LOCAL_BOOTSTRAP=1 \
  STATUS_CONFIG_FILE=config/status.config.yaml npm start
```

The app listens on `http://localhost:3000` and stores local data in `./data` by default. The Node scheduler runs every 300 seconds unless you set `STATUS_SCHEDULE_INTERVAL_SECONDS`.

`npm run check` runs the type checker, tests, and both runtime builds. `npm run test:package` also verifies a fresh standalone export in a temporary directory.

## License

StatusRibbon is available under the [MIT License](LICENSE).
