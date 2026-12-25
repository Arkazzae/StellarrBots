# GitHub Bot

![A Stellarr channel with reports from the GitHub Bot and its answer to /github](../docs/github-bot/channel.webp)

The GitHub Bot posts what happens in your GitHub repositories to one Stellarr channel and answers `/github` there. It asks GitHub by itself and connects to Stellarr by itself, so no port has to be opened. A message looks like this:

```text
example/repo
CI failed on main: “Tests” #120, “fix: store the draft” https://github.com/example/repo/actions/runs/1234567
PR #12 merged: “Add dark mode” https://github.com/example/repo/pull/12
main: 3 new commits, the latest “Add dark mode (#12)” (Ada) https://github.com/example/repo/compare/1a2b3c4d5e6f...6f5e4d3c2b1a
```

It is also the example of this repository. If you came to learn how a bot is written, start with [Write your own bot](../README.md#write-your-own-bot), then read [How it works](#how-it-works) below.

## What it reports

| Kind | Field in `reports` | When |
| --- | --- | --- |
| CI | `ci` | A run fails on the default branch or on one listed in `branches`. A workflow that keeps failing is one report, and its first success after that is another. Runs of pull requests are left out. |
| Pull requests | `pulls` | Opened, merged, closed or reopened |
| Issues | `issues` | Opened, closed or reopened |
| Releases | `releases` | Published, pre-releases too |
| Security alerts | `security` | A new alert from code scanning, Dependabot or secret scanning. Needs a GitHub token. |
| Pushes | `push` | New commits on the default branch, always as one line |
| Stars | `stars` | Once a day, and only when the number changed. Off by default. |

The first message about a repository says how it is doing and what the bot cannot see. Older events are not reported.

## Commands

| Command | Answer |
| --- | --- |
| `/github` or `/github` with `what: status` | CI on each watched branch, and the number of open pull requests and alerts |
| `/github` with `what: prs` | The open pull requests |
| `/github` with `what: ci` | The last run of each workflow on the watched branches |

The option `repo` limits the answer to one repository, as `repo` or `example/repo`.

### Who sees what

Everybody who can read a channel sees the reports and the answers in it, so pick a private channel if you watch private repositories. The owner of any server on your Stellarr instance can install a bot that was admitted. Your configuration therefore decides what the bot says where:

- **Reports** go to [`botChannel`](#settings) and nowhere else, whatever channels others choose for the bot. Until it is set, the reports wait.
- **`/github`** answers in full in `botChannel`. In any other channel it says only what anyone can see on GitHub: nothing about private repositories, not even their names, and no alerts.
- **[`commandChannels`](#settings)** replaces that rule with a list of channels. `/github` answers in full in each of them and declines everywhere else, also in `botChannel` if it is not on the list.

## Set it up

You need three things: a GitHub token, the bot's credential from Stellarr, and a file with your choices. Get a copy of the repository first, and make two folders that Git ignores:

```sh
git clone https://github.com/Arkazzae/StellarrBots.git
cd StellarrBots/github-bot
mkdir -p config secrets
cp config.example.json config/config.json
```

### 1. The GitHub token

Without a token the bot sees public repositories only, sees no security alerts and asks less often. To make one, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token** on GitHub.

1. **Resource owner:** the owner of the repositories.
2. **Repository access:** **Only select repositories**, and only those you want to watch.
3. **Repository permissions:** these, each as **Read-only**. None of them lets the bot change anything.

| Permission | What for |
| --- | --- |
| Metadata | The default branch and the stars. GitHub adds it by itself. |
| Actions | CI runs |
| Contents | Commits on the default branch, and releases |
| Issues | Issues, and pull requests in the same list |
| Pull requests | The list of open pull requests in `/github` |
| Code scanning alerts | Alerts from code scanning |
| Dependabot alerts | Alerts from Dependabot |
| Secret scanning alerts | Alerts about secrets. The bot asks GitHub to leave the secrets themselves out. |

If you leave one out, the bot says once what it cannot see. A week before the token expires it says that too.

Save the token as the only line of `secrets/github_token`.

### 2. The bot in Stellarr

This way needs Stellarr 0.8.0 or later. For an older instance, see [Post through a webhook instead](#post-through-a-webhook-instead).

1. The instance owner opens **Cockpit → Bots → Admit a bot**, picks [`stellarr.bot.json`](stellarr.bot.json) and chooses **Review**. The **operator** is whoever runs the bot, so your name and an `https://` address of yours replace the author that Stellarr fills in there. After **Admit bot** Stellarr shows the credential, only once. Save it as the only line of `secrets/bot_token`.
2. Finish [the configuration](#3-the-configuration) and start the bot in one of the [ways below](#ways-to-run-it). Stellarr offers a bot for installation only after it has connected once, which the log confirms with `Connected to Stellarr`.
3. The server owner opens **Server settings → Integrations → Bots**, chooses **Install** and picks two lists: **Channels for commands**, where `/github` works, and under **Channels for messages of its own** the channel for the reports. The first report appears at once.

Until that channel is chosen, the bot collects its reports and counts as unhealthy, because it waits for a person.

### 3. The configuration

Put your repositories and the identifier of the channel for the reports into `config/config.json`. That is all it needs:

```json
{
  "repositories": [{ "name": "example/repo", "branches": ["dev"] }],
  "botChannel": "the-id-of-your-channel"
}
```

To get the identifier, switch on **User settings → Advanced → Developer mode** in Stellarr, then right-click the channel in the list and choose **Copy ID**.

## Settings

These are the fields of `config.json`. The bot reads the file when it starts and names every mistake in it, so start it again after a change.

| Field | Default | Meaning |
| --- | --- | --- |
| `repositories[].name` | required | `owner/repository` |
| `repositories[].branches` | `[]` | Branches whose CI to watch besides the default branch |
| `repositories[].reports` | as `reports` | The kinds of reports for this repository, for example `{ "push": false }` |
| `reports` | all but `stars` | The kinds of reports for all repositories |
| `quietHours` | none | `{ "from": "23:00", "to": "07:00" }`: nothing is posted in that time. Afterwards the bot posts what waited and says when it happened. |
| `timeZone` | `UTC` | The time zone of all times, for example `Europe/London` |
| `starsAt` | `09:00` | When to count the stars |
| `batchSeconds` | `20` | How long the first report waits for others to share its message |
| `queueLimit` | `200` | The most reports that may wait. Above it the oldest are dropped, and the bot says how many. |
| `requestsPerHour` | `600`, without a token `50` | The most requests to GitHub in an hour (up to `4000`, without a token `55`) |
| `delivery` | `bot` | `webhook`: see [Post through a webhook instead](#post-through-a-webhook-instead) |
| `botChannel` | none | The identifier of the channel for the reports. Without it nothing is posted, except through a webhook, which has a channel of its own. |
| `commandChannels` | none | The identifiers of the only channels in which `/github` answers, for example `["the-id-of-your-channel"]`. Without it, see [Who sees what](#who-sees-what). |

## Environment variables

| Variable | Meaning |
| --- | --- |
| `STELLARR_URL` | The address of Stellarr without a path, for example `https://chat.example.com` |
| `STELLARR_BOT_TOKEN` | The credential from **Cockpit → Bots** |
| `GITHUB_TOKEN` | The GitHub token |
| `STELLARR_WEBHOOK_URL` | The whole address of the webhook, only with `"delivery": "webhook"` |
| `CONFIG_FILE` | The configuration, by default `/config/config.json` |
| `DATA_DIR` | The folder for the state, by default `/data` |
| `HEALTH_PORT` | The port of the health check, by default `8377`. It listens on `127.0.0.1` only. |
| `STELLARR_ALLOW_PLAINTEXT` | `true` allows an `http://` address in your own network. Read [Plain connections](https://arkazzae.github.io/Stellarr/sdk/bots#plain-connections) first. |

The three secrets can also come from files: put the path into `STELLARR_BOT_TOKEN_FILE`, `GITHUB_TOKEN_FILE` or `STELLARR_WEBHOOK_URL_FILE` instead. For a certificate signed by an authority of your own, name its file in `NODE_EXTRA_CA_CERTS`.

## Ways to run it

Run one process for each credential. A second one takes the connection from the first.

Each way below starts in the folder `github-bot` with `config/config.json`, `secrets/bot_token` and `secrets/github_token` in place. Close the secrets to other users first:

```sh
chmod 600 secrets/*
```

If you have no GitHub token, leave out every line that names `GITHUB_TOKEN_FILE` or `github_token`.

### Try it without Stellarr

A trial run asks GitHub once, prints the messages it would post and stores nothing. It needs only `config/config.json` with a repository that exists, and Node.js 22 or later:

```sh
npm ci --omit=dev
node src/main.js --dry-run --config config/config.json --since 7d
```

`--since` says how far back an event still counts as news. The run makes at most 20 requests to GitHub, and `--max-requests` changes that. A public repository needs no token. For a private one, put `GITHUB_TOKEN_FILE=secrets/github_token` in front of `node`.

### Plain Node.js

```sh
npm ci --omit=dev
STELLARR_URL=https://chat.example.com \
STELLARR_BOT_TOKEN_FILE=secrets/bot_token \
GITHUB_TOKEN_FILE=secrets/github_token \
CONFIG_FILE=config/config.json \
DATA_DIR=data \
node src/main.js
```

`Ctrl+C` stops it. The state stays in `data/`.

### Docker

```sh
docker build -t github-bot .
docker run -d --name github-bot --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -e STELLARR_URL=https://chat.example.com \
  -e STELLARR_BOT_TOKEN_FILE=/run/secrets/bot_token \
  -e GITHUB_TOKEN_FILE=/run/secrets/github_token \
  -v "$PWD/config:/config:ro" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -v github-bot-data:/data \
  github-bot
docker logs -f github-bot
```

The bot runs as user 1000, which is the first user on most Linux machines, and has to be able to read your files. If `id -u` prints another number, run the container as yourself and keep the state in a folder of yours: `mkdir -p data`, then add `--user "$(id -u):$(id -g)"` and replace `github-bot-data:/data` with `"$PWD/data:/data"`.

A trial run works in the container too:

```sh
docker run --rm -v "$PWD/config:/config:ro" github-bot node src/main.js --dry-run
```

### Docker Compose

```sh
cp compose.example.yaml compose.yaml
```

Put your address into `compose.yaml`, then:

```sh
docker compose up -d --build
docker compose logs -f
```

What is said above about user 1000 holds here as well. For another user, run `mkdir -p data`, add `user: "1001:1001"` with your own numbers to the service, and replace `data:/data` with `./data:/data`.

### systemd

[`systemd/github-bot.service`](systemd/github-bot.service) runs the bot on a Linux machine without Docker. It needs systemd 251 or later and Node.js 22 or later in `/usr/bin/node`. If `command -v node` prints another path, change `ExecStart` in the unit. A Node.js in a home folder does not work, because the service cannot see home folders.

```sh
npm ci --omit=dev
sudo mkdir -p /opt/github-bot /etc/github-bot
sudo cp -r package.json stellarr.bot.json src node_modules /opt/github-bot/
sudo cp config/config.json /etc/github-bot/
sudo install -m 600 secrets/bot_token /etc/github-bot/
sudo install -m 600 secrets/github_token /etc/github-bot/
sudo cp systemd/github-bot.service /etc/systemd/system/
```

Put your address into `/etc/systemd/system/github-bot.service`, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now github-bot
journalctl -u github-bot -f
```

- **User:** `DynamicUser` gives the bot a user that exists only while it runs. It never runs as root.
- **State:** `StateDirectory` makes `/var/lib/github-bot`, the only folder the bot can write to.
- **Secrets:** the files in `/etc/github-bot` stay readable by root only. `LoadCredential` hands the bot copies that no other user can read. With an older systemd, replace the `LoadCredential` lines and the two variables that use `%d` with `EnvironmentFile=/etc/github-bot/env`, and put `STELLARR_BOT_TOKEN=` and `GITHUB_TOKEN=` lines into that file, also with mode 600.

### Unraid

Copy the repository to the server, for example to `/mnt/user/appdata/github-bot/source`, and run this in the Unraid terminal:

```sh
cd /mnt/user/appdata/github-bot
docker build -t github-bot source/github-bot
mkdir -p config data
cp source/github-bot/config.example.json config/config.json
chown -R 99:100 config data
cp source/github-bot/unraid/github-bot.xml /boot/config/plugins/dockerMan/templates-user/my-github-bot.xml
```

Put your repositories into `config/config.json`. Then open **Docker → Add Container**, choose the template **github-bot**, fill in the fields and choose **Apply**.

Two things differ from the other ways. The template starts the container as `99:100`, which is `nobody:users`, the owner of the folders in `appdata`. And Unraid saves what you type into a field as plain text on its flash drive. To avoid that, save the secrets as files in `config`, give them to `99:100` with mode 400, and name them in the advanced fields, for example `/config/bot_token`.

### Update

Get the new version of the repository, then build and start again as before: `docker build` and a new container, `docker compose up -d --build`, or the `cp` commands and `systemctl restart github-bot`. On Unraid, build the image and choose **Edit → Apply** on the container.

Keep the data folder. Without it the bot starts afresh and does not report what happened in between. If `stellarr.bot.json` has changed, start the new version of the bot first and then have the file approved in **Cockpit → Bots → Update**. Each server owner then accepts the new revision in **Server settings → Integrations → Bots → Manage**. Until then the old one goes on, for 30 days unless the instance owner chose another number.

## Post through a webhook instead

The bot can also post its reports through an [incoming webhook](https://arkazzae.github.io/Stellarr/admin/webhooks). Choose this when the instance is older than 0.8.0 or when the bot should not have the permission to post by itself.

| | `"delivery": "bot"` | `"delivery": "webhook"` |
| --- | --- | --- |
| Stellarr | 0.8.0 or later | 0.6.0 or later |
| Permission in the manifest | `messages.send` | none |
| What it needs | `STELLARR_BOT_TOKEN` and `STELLARR_URL` | `STELLARR_WEBHOOK_URL`, and the two others only for `/github` |
| Who chooses the channel | You with `botChannel`, and the server owner at the installation | The server owner, when making the webhook |
| A repeated message is recognized for | 24 hours | 5 minutes |

1. The instance owner switches **Allow incoming webhooks** on in **Cockpit → Integrations**. If the page answers with "One or more validation errors occurred", mail is on without a sender address, as on a new instance: fill in **Sender address** or switch **Enable mailing** off in **Cockpit → Settings** first.
2. The server owner opens **Server settings → Integrations → Webhooks**, types a name, which is shown as the author of the reports, picks a channel and chooses **Create webhook**. Stellarr shows the address only once, and whoever has it can post in that channel. Save it as `secrets/webhook_url`.
3. Add `"delivery": "webhook"` to `config.json` and set `STELLARR_WEBHOOK_URL_FILE` the way the other secrets are set. In `compose.yaml` the new secret goes into the same three places as `github_token`.

For `/github` you still need the bot in Stellarr, and the channel in which it may answer in full: name it in [`commandChannels`](#settings), since the bot does not know which channel the webhook posts in. This makes a manifest without the permission to post:

```sh
sed -e 's/"1.0.0"/"0.9.0"/' -e 's/, "messages.send"//' stellarr.bot.json > config/commands-only.json
```

Have `config/commands-only.json` admitted in place of `stellarr.bot.json`. Its version is lower because Stellarr takes each version only once: this way the full manifest can follow later as an update. Until then the log says at each start that there is no manifest for revision 0.9.0, which does no harm, since the command is the same in both.

## How it works

One event takes this path from GitHub to the channel:

```mermaid
flowchart TD
    GitHub["GitHub"] -->|"an answer, or 304 when nothing changed"| Client["github/client.js"]
    Client --> Source["sources/ci.js compares it with what it knew"]
    Source -->|"event: ci-failed"| Reports["reports.js makes one line of it"]
    Reports --> Store["store.js writes the line and the new knowledge in one step"]
    Store --> Outbox["outbox.js waits for company, then stores a message with its key"]
    Outbox -->|"text and key"| Delivery["delivery/bot.js calls bot.send"]
    Delivery -->|"receipt"| Channel["The channel in Stellarr"]
    Delivery -.->|"no receipt: later again, with the same key"| Outbox
```

| Where | What |
| --- | --- |
| [`src/main.js`](src/main.js) | The command line, the signals and the end of the process |
| [`src/app.js`](src/app.js) | Connects the parts: which of them run depends on the credentials |
| [`src/config.js`](src/config.js), [`src/addresses.js`](src/addresses.js) | Reads the settings and names every mistake at once |
| [`src/poller.js`](src/poller.js) | Decides what to ask GitHub next, and when |
| [`src/github/`](src/github/) | The requests, their hourly budget and the few fields that are read |
| [`src/sources/`](src/sources/) | One file for each thing that is watched. Each compares GitHub's answer with what it knew. |
| [`src/reports.js`](src/reports.js), [`src/text.js`](src/text.js) | The words of a report, and what is done to words from outside |
| [`src/store.js`](src/store.js) | The state file |
| [`src/outbox.js`](src/outbox.js), [`src/delivery/`](src/delivery/) | The queue, and the ways out of it: the bot, the webhook and the terminal |
| [`src/commands.js`](src/commands.js) | The answers to `/github` |
| [`src/health.js`](src/health.js), [`src/healthcheck.js`](src/healthcheck.js) | What a person has to fix, for the container's health check |

### How often it asks GitHub

It asks about CI every minute for each branch, about pull requests, issues and pushes every 2 minutes, about releases every 10 minutes and about alerts every 15 minutes. When that is more than the budget allows, all pauses grow by the same factor.

| Repositories, each with two branches | With a token: requests an hour | CI every | Without a token: requests an hour | CI every |
| --- | --- | --- | --- | --- |
| 1 | 198 | 1 min | 38 | 5 min |
| 2 | 396 | 1 min | 38 | 10 min |
| 3 | 459 | 1.3 min | 38 | 15 min |
| 5 | 459 | 2.2 min | 38 | 24 min |
| 10 | 459 | 4.3 min | 38 | 49 min |

The rest of the budget is for further pages, the details of commits and `/github`. GitHub allows 60 requests an hour without a token and 5,000 with one, and with a token it does not count the answers that say nothing changed. When 2% of the account's limit is left, the bot waits for the next hour and leaves the rest to other programs.

## Tests

```sh
npm ci
npm run check
npm test
```

`npm run check` checks the types, which are written as comments, so there is no build step. `npm test` runs the bot against a fake GitHub and a fake Stellarr on `127.0.0.1` and needs no network. One of the tests runs the bot from [Write your own bot](../README.md#write-your-own-bot) as it is written there.

## Troubleshooting

- **The bot ends at once with "The configuration has to be corrected":** the lines below that name each mistake. The exit code is 2.
- **The container is unhealthy:** a person has to do something, such as choose a channel, replace a refused token or make the data folder writable. The log and `docker inspect` say what.
- **No reports, and the log says that no channel was chosen:** the server owner opens **Server settings → Integrations → Bots → Manage**, picks the channel under **Channels for messages of its own** and chooses **Save channels** below that list.
- **No reports, and the log says something about `botChannel`:** it is not set, or it is not one of the channels the server owner picked. The log lists those that were picked, on every server that has the bot, so compare them with **Copy ID** in your own channel before you use one.
- **`/github` does not answer in a channel or leaves out repositories:** see [Who sees what](#who-sees-what).
- **The log says that Stellarr refuses the credential (4401) or that another connection took over (4001):** the credential was replaced, or a second process uses it. Put the right one in and start the bot again. Until then the reports wait.
- **GitHub or Stellarr was down:** nothing to do. The reports wait in the state file and arrive later with the time of the event.
- **The bot cannot reach the public address of an instance in the same network:** the router does not send such traffic back. Add `--add-host=chat.example.com:<address of the server in your network>` to `docker run`, or `extra_hosts` in Compose.
- **A message appeared twice:** the machine stopped after a message was sent and before the receipt was stored, and the bot came back later than the time in [this table](#post-through-a-webhook-instead).
- **A workflow run again after many days was not reported:** more than 50 newer runs on the branch had pushed it out of sight.

[All bots](../README.md) · [Writing a bot](https://arkazzae.github.io/Stellarr/sdk/bots) · [Contribution guide](../CONTRIBUTING.md)
