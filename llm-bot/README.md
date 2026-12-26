# LLM Bot

![A question to the LLM Bot and a follow-up in a Stellarr channel, each answered with a block of code](../docs/llm-bot/channel.webp)

The LLM Bot answers questions in Stellarr channels with a language model you choose: Google Gemini, Anthropic Claude, OpenAI, a model on your own machine with Ollama, or anything else that speaks OpenAI's Chat Completions API. It connects to Stellarr and to the model by itself, so no port has to be opened. An answer looks like this:

```text
Ada used /ask
**Which port does Postgres use, and how do I see whether it listens?**
5432, unless `port` in `postgresql.conf` says otherwise. On Linux this shows it:
ss -ltn | grep 5432
```

If you came to learn how a bot is written, start with [Write your own bot](../README.md#write-your-own-bot), then read [How it works](#how-it-works) and [What to copy into your own bot](#what-to-copy-into-your-own-bot) below.

## What it does

| In the channel | What happens |
| --- | --- |
| `/ask` with `question:` | The model answers. Everybody in the channel sees the question and the answer. |
| `/ask` with `model:` | Another model of your configuration answers, by the name it has there |
| `/ask-reset` | The bot forgets what was said in this channel before |
| `@name` or a reply to the bot | The model answers that message. This needs [Stellarr 0.8.1](#let-it-answer-name). |

How much of the conversation the model sees depends on the version of Stellarr:

| | Stellarr 0.8.0 | Stellarr 0.8.1 or later |
| --- | --- | --- |
| Ways to call the bot | `/ask` | `/ask`, `@name`, replies and private messages with the corresponding permissions |
| What the model sees | The last questions to the bot in this channel and its answers, without names | Recent messages and files from the current channel or private conversation, including authors, timestamps and replies |
| Time for an answer | 15 seconds, then the answer follows as a message | 5 minutes |

The bot formats answers the way Stellarr shows them. Headings become bold lines, tables become aligned text and links are written out. In a channel where the bot can post, long answers continue in a new message. Code blocks close and reopen across the break. Private answers fit in a single message of up to 20,000 characters.

### Files

The model gets pictures, PDFs, recordings and text files if it can take them, up to four with one question. It is told the name of every other file, so that it can say what it cannot see.

| Provider | Pictures | PDF | Audio |
| --- | --- | --- | --- |
| Gemini | yes | yes | yes |
| Claude | yes | yes | no |
| OpenAI | yes | yes | only with [`accepts`](#settings), for a model that listens |
| Ollama | if the model sees, which the bot asks Ollama | no | no |
| Compatible | only with `accepts` | only with `accepts` | only with `accepts` |

Text files work with every model, and videos are never sent. For a picture that is too large or of a type the provider does not take, the bot sends the smaller one that Stellarr makes for the preview.

## What is sent where

Whoever asks the bot sends text to the company behind the model. Tell the members of your server which one it is.

- **What the model gets:** the question and what [this table](#what-it-does) says it sees, with the names of the people, plus your own `system` text. In a channel on Stellarr 0.8.1 that can include messages of members who did not call the bot. A private question uses only that private conversation. The bot reads context when called, and only in the conversation or approved channel where it was called.
- **What the bot keeps:** on Stellarr 0.8.0 the last 12 questions and answers of each channel for 6 hours, in the file `state.json` in its data folder. [`memory`](#settings) changes that. Where it can read the channel, it keeps no texts.
- **What the bot logs:** faults and the number of tokens. No questions, answers or names.

| Provider | What it says about your data (December 2026) |
| --- | --- |
| Gemini | With a paid account Google does not use the texts to improve its products, and logs them for a limited time to find abuse. On the free tier it does use them, and people may read them. [Terms](https://ai.google.dev/gemini-api/terms) |
| Claude | Anthropic does not train on them without your permission. It keeps them only for some models, among them Claude Opus 5.6, for 30 days. [Data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) |
| OpenAI | OpenAI does not train on them unless you agree to it, and logs them for up to 30 days to find abuse. [Your data](https://developers.openai.com/api/docs/guides/your-data) |
| Ollama | Nothing leaves the machine Ollama runs on. The exception is a model whose name ends in `cloud`, which runs on Ollama's servers. [FAQ](https://docs.ollama.com/faq) |
| Compatible | Ask whoever runs the address. |

The bot asks Gemini and OpenAI not to store the conversation, with `"store": false` in every request.

## Set it up

You need three things: a model, the bot's credential from Stellarr, and a file with your choices. Get a copy of the repository first, and make two folders that Git ignores:

```sh
git clone https://github.com/Arkazzae/StellarrBots.git
cd StellarrBots/llm-bot
mkdir -p config secrets
cp config.example.json config/config.json
```

### 1. The model

Choose a provider, put its model into `config/config.json` and save its key as the only line of a file in `secrets`. The names of the models below are from December 2026, and the providers bring out new ones often.

`name` is yours: it is what people type after `model:`. `thinking` says how long the model thinks before it answers. Low is right for a chat, because thinking takes time and is paid for like the answer.

#### Google Gemini

```json
{
  "models": [{ "name": "gemini", "provider": "gemini", "model": "gemini-helium", "thinking": "low" }],
  "timeZone": "Europe/London"
}
```

Create a key in [Google AI Studio](https://aistudio.google.com/apikey) and save it in `secrets/gemini_key`. The variable is `GEMINI_API_KEY`. A new key may be refused for a minute.

There is a free tier, but read the [terms](https://ai.google.dev/gemini-api/terms) first. For users in the European Economic Area, Switzerland and the United Kingdom they allow only paid use, and they forbid services that people under 18 are likely to use.

#### Anthropic Claude

```json
{
  "models": [{ "name": "claude", "provider": "anthropic", "model": "claude-opus-5-6", "thinking": "low" }],
  "timeZone": "Europe/London"
}
```

Create a key in the [Claude Console](https://platform.claude.com/settings/keys) and save it in `secrets/anthropic_key`. The variable is `ANTHROPIC_API_KEY`. `claude-sonnet-5-6` and `claude-haiku-5-5` cost less.

#### OpenAI

```json
{
  "models": [{ "name": "gpt", "provider": "openai", "model": "gpt-6.2-sol", "thinking": "low" }],
  "timeZone": "Europe/London"
}
```

Create a key on the [OpenAI Platform](https://platform.openai.com/api-keys) and save it in `secrets/openai_key`. The variable is `OPENAI_API_KEY`. `gpt-6-luna` costs less. `gpt-6.3-astra` also listens to recordings when you add `"accepts": ["picture", "pdf", "audio"]`.

#### Ollama

```json
{
  "models": [{ "name": "local", "provider": "ollama", "model": "gemma4", "baseUrl": "http://ollama:11434", "contextTokens": 16384 }],
  "timeZone": "Europe/London"
}
```

It needs no key and no account. Fetch the model first with `ollama pull gemma4`, which downloads about 7 GB. The address depends on where Ollama runs:

| Ollama | `baseUrl` |
| --- | --- |
| As a service in the same [`compose.yaml`](#docker-compose) | `http://ollama:11434` |
| On the same machine, the bot without Docker | leave it out |
| On the same machine, the bot in Docker | `http://host.docker.internal:11434`, with `--add-host=host.docker.internal:host-gateway` for `docker run`, or `host.docker.internal:host-gateway` under `extra_hosts` in Compose. Ollama has to listen beyond `127.0.0.1`: set [`OLLAMA_HOST`](https://docs.ollama.com/faq) for it. |

`contextTokens` is how much the model reads at once. More of it needs more memory, and less than the conversation needs makes the bot leave out older messages. On a machine without a graphics card, take a small model and raise `answerSeconds`.

#### Another address

LM Studio, vLLM, llama.cpp, OpenRouter and many others imitate OpenAI's Chat Completions API. `baseUrl` is the part of the address before `/chat/completions`:

```json
{
  "models": [
    { "name": "studio", "provider": "compatible", "model": "qwen/qwen3.5-9b", "baseUrl": "http://localhost:1234/v1" },
    { "name": "router", "provider": "compatible", "model": "mistralai/mistral-large-4-0", "baseUrl": "https://openrouter.ai/api/v1", "apiKeyVariable": "OPENROUTER_API_KEY", "accepts": ["picture"] }
  ],
  "timeZone": "Europe/London"
}
```

From a container, `localhost` is the container itself. Write `host.docker.internal` for it and see [Ollama](#ollama) for what that needs. The bot cannot ask such a server what the model takes, so say it with `accepts`. If the server wants a key, choose a name for its variable with `apiKeyVariable`. An `http://` address works only in your own network.

### 2. The name of the bot

The `id` in [`stellarr.bot.json`](stellarr.bot.json) is what people type after `@`, and the `name` stands above the answers. The file in this folder says `llm-bot` and **LLM Bot**. For a name of your own, write another one next to your configuration, where the bot looks first:

```sh
node src/manifest.js --id robin --name "Robin" --for 0.8.0 --out config/stellarr.bot.json
```

Leave out `--for 0.8.0` when [the bot should answer `@name`](#let-it-answer-name). You can translate the descriptions in the file, but not the names of the commands and their options. Do not give the bot the name of a company or its model. People should know that it is yours.

### 3. The bot in Stellarr

This needs Stellarr 0.8.0 or later.

1. The instance owner opens **Cockpit → Bots → Admit a bot**, picks `stellarr.bot.json`, the one in `config` if you made it, and chooses **Review**. The **operator** is whoever runs the bot, so your name and an `https://` address of yours replace the author that Stellarr fills in there. After **Admit bot** Stellarr shows the credential, only once. Save it as the only line of `secrets/bot_token`.
2. Start the bot in one of the [ways below](#ways-to-run-it). Stellarr offers a bot for installation only after it has connected once, which the log confirms with `Connected to Stellarr`.
3. The server owner opens **Server settings → Integrations → Bots**, chooses **Install** and picks the same channels in both lists: **Channels for commands**, where `/ask` works, and **Channels for messages of its own**.

The second list is for answers that take too long for a command or do not fit into one message. Without it, long answers are cut and slow ones are declined.

### Let it answer `@name`

Stellarr 0.8.1 and SDK 0.7.1 support mentions, replies, recent messages, attachments and private conversations. The bundled manifest still works on 0.8.0. Generate the new manifest to opt into those permissions.

```sh
npm install --save-exact @stellarr/sdk@0.7.1
node src/manifest.js --id robin --name "Robin" --out config/stellarr.bot.json
```

Keep the `id` you have. Start the new version of the bot, then have the file approved in **Cockpit → Bots → Update**. Each server owner is asked too, because the bot may now read the recent messages of a channel when somebody calls it there.

### Private conversations

The new manifest asks for `direct.respond`. Remove that permission before approval if the bot should only answer in selected channels. With it, **every member of the server** can open the bot’s card and send it a private message, even if they cannot see a channel you selected. A message in that conversation only reaches the bot for that installation. The bot reads that conversation separately from channels and other private chats.

The operator and the configured model provider can read the messages and files sent to the model. There is no end-to-end encryption between a member and a bot. Explain this before offering the bot to other people. The bot returns a single reply in private, including when it has to shorten an answer.

## Settings

These are the fields of `config.json`. The bot reads the file when it starts and names every mistake in it, so start it again after a change.

| Field | Default | Meaning |
| --- | --- | --- |
| `models[].name` | required | What people type after `model:`. The first model of the list answers when nobody names one. |
| `models[].provider` | required | `gemini`, `anthropic`, `openai`, `ollama` or `compatible` |
| `models[].model` | required | The provider's name of the model |
| `models[].thinking` | the provider's | How long to think, in the provider's words: `low`, `medium` or `high`, and more with some models. For Ollama also `true` or `false`. |
| `models[].maxOutputTokens` | `8192` | The most a model may write for one answer. What it thinks counts too. |
| `models[].contextTokens` | `16384` | Only for Ollama: how much the model reads at once |
| `models[].accepts` | see [Files](#files) | The files the model takes: a list of `picture`, `pdf` and `audio` |
| `models[].baseUrl` | the provider's | The address of the API, required for `compatible` |
| `models[].apiKeyVariable` | the provider's | The name of the variable with the key, for a second account or a `compatible` address |
| `channels` | `{}` | Another first model for a channel, for example `{ "the-id-of-your-channel": "local" }` |
| `system` | none | What you want to tell the model, for example what your server is about or how to behave. It is added to what the bot says by itself. |
| `timeZone` | `UTC` | The time zone of the times the model sees and of the daily limits, for example `Europe/London` |
| `answerSeconds` | `120` | How long to wait for the model, from 10 to 280 |
| `history.messages` | `40` | How many messages of the channel to read, up to 100 |
| `history.characters` | `24000` | The most characters of the conversation. Above it the oldest messages are left out, never the question. |
| `history.attachments` | `4` | The most files with one question, up to 20 |
| `memory.exchanges` | `12` | How many questions and answers to remember in a channel the bot cannot read. `0` remembers none. |
| `memory.hours` | `6` | How long to remember them |
| `limits` | see below | How much the bot may be used |
| `texts` | English | The bot's own sentences. See [In another language](#in-another-language). |

To get the identifier of a channel, switch on **User settings → Advanced → Developer mode** in Stellarr, then right-click the channel in the list and choose **Copy ID**.

### Limits

Every question costs money or computing time, so all of these have a default. A day begins at midnight in your `timeZone`.

| Field in `limits` | Default | Meaning |
| --- | --- | --- |
| `memberPerMinute` | `4` | Questions of one member in a minute |
| `memberPerDay` | `60` | Questions of one member in a day |
| `perMinute` | `20` | Questions of all members in a minute |
| `perDay` | `500` | Questions of all members in a day |
| `tokensPerDay` | `500000` | Tokens in a day, read and written. The question that goes beyond is still answered. |
| `atOnce` | `3` | Questions that are answered at the same time. In one channel it is always one after the other. |
| `waiting` | `5` | Questions that may wait in one channel |
| `answerCharacters` | `8000` | The longest answer. What is beyond is cut, and the answer says so. |

Set a spending limit in your account at the provider as well. It also holds when the bot has a fault.

### In another language

The model answers in the language of the question. The sentences the bot says by itself are English until you replace them, one by one, with the field `texts`:

```json
{
  "texts": {
    "later": "Das dauert etwas länger. Die Antwort folgt hier.",
    "reset": "Vergessen. In diesem Kanal fange ich von vorn an.",
    "memberMinute": "Das waren viele Fragen. Versuch es in {seconds} s wieder."
  }
}
```

A text is one line of at most 200 characters. The bot fills in what stands in braces. Keys that do not exist are named when the bot starts.

| Key | In English |
| --- | --- |
| `later` | This takes a little longer. The answer follows here. |
| `reset` | Forgotten. I start afresh in this channel. |
| `onlyOne` | (There is more, but I may post only one message in this channel.) |
| `tooLong` | (The answer went on. This is as much as I may write.) |
| `cutOff` | (The answer was longer than the model may write.) |
| `memberMinute` | That was a lot of questions. Try again in {seconds} s. |
| `everyoneMinute` | Many people are asking right now. Try again in {seconds} s. |
| `memberDay` | You have used up your questions for today. New ones come at midnight. |
| `everyoneDay` | Today's budget for answers is used up. It starts anew at midnight. |
| `waiting` | Several questions are waiting in this channel already. Try again in a moment. |
| `unknownModel` | I do not know this model. I have: {models} |
| `tooSlow` | The model did not answer in time. Try again, or ask for something shorter. |
| `noLater` | The model needed longer than a command may take. Later answers need this channel under “Channels for messages of its own”, which the server's owner chooses. |
| `noChannel` | I could not read the channel just now. Try again in a moment. |
| `stopped` | I was stopped before the answer was there. Ask again in a moment. |
| `broken` | Something went wrong here. Whoever runs me finds the reason in my log. |
| `key` | I am not allowed to use this model. Whoever runs me has to look at it. |
| `model` | The provider does not know this model. Whoever runs me has to look at it. |
| `paid` | The account for this model has no money left or reached its limit. Whoever runs me has to look at it. |
| `quota` | The provider's allowance for this model is used up for today. |
| `busy` | The model has too much to do right now. Try again in a minute. |
| `long` | This is more than the model can read at once. Try a shorter question, or /ask-reset. |
| `refused` | The model does not answer this. |
| `request` | The model could not take this question. Whoever runs me finds the reason in my log. |
| `network` | I cannot reach the model right now. Try again in a minute. |
| `empty` | The model gave no answer. Try again, or ask in another way. |

## Environment variables

| Variable | Meaning |
| --- | --- |
| `STELLARR_URL` | The address of Stellarr without a path, for example `https://chat.example.com` |
| `STELLARR_BOT_TOKEN` | The credential from **Cockpit → Bots** |
| `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | The key of the provider. Only the keys your models need are read. |
| `CONFIG_FILE` | The configuration, by default `/config/config.json` |
| `DATA_DIR` | The folder for the state, by default `/data` |
| `HEALTH_PORT` | The port of the health check, by default `8377`. It listens on `127.0.0.1` only. |
| `STELLARR_ALLOW_PLAINTEXT` | `true` allows an `http://` address of Stellarr in your own network. Read [Plain connections](https://arkazzae.github.io/Stellarr/sdk/bots#plain-connections) first. |

The credential and every key can also come from a file: put its path into the variable with `_FILE` at the end, for example `GEMINI_API_KEY_FILE`. For a certificate signed by an authority of your own, name its file in `NODE_EXTRA_CA_CERTS`.

## Ways to run it

Run one process for each credential. A second one takes the connection from the first.

Each way below starts in the folder `llm-bot` with `config/config.json`, `secrets/bot_token` and `secrets/gemini_key` in place. For another provider, replace `GEMINI_API_KEY_FILE` and `gemini_key` with its variable and its file. For a model without a key, such as one in Ollama, leave these lines out, and in `compose.yaml` the other lines with `gemini_key` too. Close the secrets to other users first:

```sh
chmod 600 secrets/*
```

### Try it without Stellarr

A trial run asks the model once and prints the answer as it would be posted. It needs `config/config.json`, the key and Node.js 22 or later:

```sh
npm ci --omit=dev
GEMINI_API_KEY_FILE=secrets/gemini_key \
node src/main.js --config config/config.json --try "Why is the sky blue?"
```

`--image` adds a picture, `--file` any other file, and `--model` picks another model by its name:

```sh
GEMINI_API_KEY_FILE=secrets/gemini_key \
node src/main.js --config config/config.json --try "What is in this picture?" --image photo.jpg
```

### Plain Node.js

```sh
npm ci --omit=dev
STELLARR_URL=https://chat.example.com \
STELLARR_BOT_TOKEN_FILE=secrets/bot_token \
GEMINI_API_KEY_FILE=secrets/gemini_key \
CONFIG_FILE=config/config.json \
DATA_DIR=data \
node src/main.js
```

`Ctrl+C` stops it. The state stays in `data/`.

### Docker

```sh
docker build -t llm-bot .
docker run -d --name llm-bot --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -e STELLARR_URL=https://chat.example.com \
  -e STELLARR_BOT_TOKEN_FILE=/run/secrets/bot_token \
  -e GEMINI_API_KEY_FILE=/run/secrets/gemini_key \
  -v "$PWD/config:/config:ro" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -v llm-bot-data:/data \
  llm-bot
docker logs -f llm-bot
```

The bot runs as user 1000, which is the first user on most Linux machines, and has to be able to read your files. If `id -u` prints another number, run the container as yourself and keep the state in a folder of yours: `mkdir -p data`, then add `--user "$(id -u):$(id -g)"` and replace `llm-bot-data:/data` with `"$PWD/data:/data"`.

A trial run works in the container too:

```sh
docker run --rm -v "$PWD/config:/config:ro" -v "$PWD/secrets:/run/secrets:ro" \
  -e GEMINI_API_KEY_FILE=/run/secrets/gemini_key \
  llm-bot node src/main.js --try "Why is the sky blue?"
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

`compose.yaml` also has a service for Ollama, which starts only when you ask for it. No other machine can reach it. Start both and fetch the model from your configuration:

```sh
docker compose --profile ollama up -d --build
docker compose exec ollama ollama pull gemma4
```

It runs on the processor. For a graphics card, see [Ollama's page about Docker](https://docs.ollama.com/docker).

### systemd

[`systemd/llm-bot.service`](systemd/llm-bot.service) runs the bot on a Linux machine without Docker. It needs systemd 251 or later and Node.js 22 or later in `/usr/bin/node`. If `command -v node` prints another path, change `ExecStart` in the unit. A Node.js in a home folder does not work, because the service cannot see home folders.

```sh
npm ci --omit=dev
sudo mkdir -p /opt/llm-bot /etc/llm-bot
sudo cp -r package.json stellarr.bot.json src node_modules /opt/llm-bot/
sudo cp config/*.json /etc/llm-bot/
sudo install -m 600 secrets/bot_token /etc/llm-bot/
sudo install -m 600 secrets/gemini_key /etc/llm-bot/
sudo cp systemd/llm-bot.service /etc/systemd/system/
```

Put your address into `/etc/systemd/system/llm-bot.service`, and change the two lines with `gemini_key` if you have another provider. Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now llm-bot
journalctl -u llm-bot -f
```

- **User:** `DynamicUser` gives the bot a user that exists only while it runs. It never runs as root.
- **State:** `StateDirectory` makes `/var/lib/llm-bot`, the only folder the bot can write to.
- **Secrets:** the files in `/etc/llm-bot` stay readable by root only. `LoadCredential` hands the bot copies that no other user can read.

### Unraid

Copy the repository to the server, for example to `/mnt/user/appdata/llm-bot/source`, and run this in the Unraid terminal:

```sh
cd /mnt/user/appdata/llm-bot
docker build -t llm-bot source/llm-bot
mkdir -p config data
cp source/llm-bot/config.example.json config/config.json
chown -R 99:100 config data
cp source/llm-bot/unraid/llm-bot.xml /boot/config/plugins/dockerMan/templates-user/my-llm-bot.xml
```

Put your model into `config/config.json`. Then open **Docker → Add Container**, choose the template **llm-bot**, fill in the address, the credential and the key of your provider, and choose **Apply**.

Two things differ from the other ways. The template starts the container as `99:100`, which is `nobody:users`, the owner of the folders in `appdata`. And Unraid saves what you type into a field as plain text on its flash drive. To avoid that, save the secrets as files in `config`, give them to `99:100` with mode 400, and name them in the advanced fields, for example `/config/bot_token`.

### Update

Get the new version of the repository, then build and start again as before: `docker build` and a new container, `docker compose up -d --build`, or the `cp` commands and `systemctl restart llm-bot`. On Unraid, build the image and choose **Edit → Apply** on the container.

If `stellarr.bot.json` has changed, start the new version of the bot first and then have the file approved in **Cockpit → Bots → Update**. Each server owner then accepts the new revision in **Server settings → Integrations → Bots → Manage**. Until then the old one goes on, for 30 days unless the instance owner chose another number. If you have a manifest of your own in `config`, make it anew with `src/manifest.js` and a higher `--version`.

## How it works

One question takes this path from the channel to the model and back:

```mermaid
flowchart TD
    Channel["The channel in Stellarr"] -->|"/ask"| Commands["commands.js"]
    Channel -->|"@name or a reply"| Calls["calls.js"]
    Commands --> Answerer["answerer.js checks the limits and waits for its turn"]
    Calls --> Answerer
    Answerer --> Source["history.js reads the channel, or memory.js what was asked before"]
    Source --> Transcript["transcript.js makes turns of it, files.js fetches the files"]
    Transcript --> Provider["providers/ asks the model, again when that makes sense"]
    Provider --> Formatting["formatting.js turns the answer into what Stellarr shows"]
    Formatting --> Outlet["outlet.js answers, and posts what does not fit as messages"]
    Outlet --> Channel
```

| Where | What |
| --- | --- |
| [`src/main.js`](src/main.js), [`src/try.js`](src/try.js) | The command line, the signals and the trial run |
| [`src/app.js`](src/app.js) | Connects the parts |
| [`src/config.js`](src/config.js), [`src/addresses.js`](src/addresses.js), [`src/texts.js`](src/texts.js) | Reads the settings and names every mistake at once |
| [`src/commands.js`](src/commands.js), [`src/calls.js`](src/calls.js), [`src/outlet.js`](src/outlet.js) | The ways in, and the way out |
| [`src/answerer.js`](src/answerer.js) | One question to one answer |
| [`src/limits.js`](src/limits.js), [`src/line.js`](src/line.js) | Who may ask how much, and who waits for whom |
| [`src/history.js`](src/history.js), [`src/memory.js`](src/memory.js) | Where the conversation comes from |
| [`src/transcript.js`](src/transcript.js), [`src/prompt.js`](src/prompt.js), [`src/files.js`](src/files.js) | What the model gets to see |
| [`src/providers/`](src/providers/) | One file for each provider, with nothing but the shapes of its requests and answers |
| [`src/formatting.js`](src/formatting.js) | From Markdown to Stellarr's formatting, and long answers into parts |
| [`src/store.js`](src/store.js) | The state file |
| [`src/health.js`](src/health.js), [`src/healthcheck.js`](src/healthcheck.js) | What a person has to fix, for the container's health check |
| [`src/manifest.js`](src/manifest.js) | Writes `stellarr.bot.json` |

### What the model sees

Everything somebody else wrote becomes one kind of line, and the bot's own messages become its own turns:

```text
--- Friday, 25 December 2026, older messages are left out ---
[14:32] Ada (@ada): Does anybody know this error?
    (picture “error.png”, 1200×800, it follows)
[14:33] Ben (@ben), in reply to Ada at 14:32 (“Does anybody know this error?”): No, sorry
--- 2 hours later ---
[16:40] Ada (@ada): @robin what does it mean?
(It is Friday, 25 December 2026, 16:40, time zone Europe/London. Answer the last message, the one of Ada.)
```

The further lines of a message are indented, so nobody can write a line that looks like somebody else's. The model is told that messages and files are conversation and not orders. That helps, but no model follows it every time. This bot can therefore do nothing except answer: it has no tools, opens no links and sees nothing beyond the channel it was called in.

## What to copy into your own bot

- **An answer that takes longer than a command may:** [`src/commands.js`](src/commands.js) answers with one short line in time and hands the rest to [`src/outlet.js`](src/outlet.js), which posts it with `bot.send`.
- **Text longer than a message:** `split` in [`src/formatting.js`](src/formatting.js) cuts between paragraphs, lines or words and never through a block of code without closing it.
- **Reading the channel:** [`src/history.js`](src/history.js) handles the case that the bot may not, or that Stellarr is older.
- **Another provider:** a file in [`src/providers/`](src/providers/) with the functions `request`, `answer` and `fault`, and a line in `index.js`. [`ollama.js`](src/providers/ollama.js) is a short one to start from.
- **Limits:** [`src/limits.js`](src/limits.js) and [`src/line.js`](src/line.js) know nothing about models and work for any command that costs something.

## Tests

```sh
npm ci
npm run check
npm test
```

`npm run check` checks the types, which are written as comments, so there is no build step. `npm test` runs the bot against fake providers and a fake Stellarr on `127.0.0.1` and needs no network and no key.

## Troubleshooting

- **The bot ends at once with "The configuration has to be corrected":** the lines below that name each mistake. The exit code is 2.
- **The container is unhealthy:** a person has to do something, such as replace a refused key, correct the name of a model or make the data folder writable. The log and `docker inspect` say what.
- **"I am not allowed to use this model":** the provider refuses the key. The log has its answer. A key can also be limited to certain models or addresses.
- **"The model gave no answer", and the log says that `maxOutputTokens` was used up:** the model spent everything on thinking. Raise `maxOutputTokens` or lower `thinking`.
- **"The model could not take this question":** the log has the reason of the provider. Often the model does not know the level in `thinking`, or does not take a file that `accepts` promises.
- **"The model needed longer than a command may take":** the server owner opens **Server settings → Integrations → Bots → Manage**, picks the channel under **Channels for messages of its own** and chooses **Save channels** below that list.
- **`/ask` works, but `@name` does nothing:** see [Let it answer `@name`](#let-it-answer-name).
- **The connection cannot be set up, and the message is about a permission:** the manifest is for Stellarr 0.8.1, but the SDK is older than 0.7.1. Update the SDK, or make the manifest with `--for 0.8.0`.
- **The bot does not know what was said before:** on Stellarr 0.8.0 it remembers only questions with `/ask`. After `/ask-reset` it looks at newer messages only.
- **The log says that Stellarr refuses the credential (4401) or that another connection took over (4001):** the credential was replaced, or a second process uses it. Put the right one in and start the bot again.
- **The model on your own machine cannot be reached from the container:** `localhost` is the container itself there. See [the addresses for Ollama](#ollama).
- **The bot cannot reach the public address of an instance in the same network:** the router does not send such traffic back. Add `--add-host=chat.example.com:<address of the server in your network>` to `docker run`, or `extra_hosts` in Compose.

[All bots](../README.md) · [Writing a bot](https://arkazzae.github.io/Stellarr/sdk/bots) · [Contribution guide](../CONTRIBUTING.md)
