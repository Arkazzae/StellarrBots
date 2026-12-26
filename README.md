# Stellarr Bots

![Stellarr Bots: the GitHub Bot reports a failed CI run and a merged pull request in a Stellarr channel and answers /github](docs/hero.webp)

A Stellarr bot can answer slash commands, reply to messages, post updates or play audio in a voice channel. It runs wherever you like and connects to the Stellarr instance by itself, so it needs no open port. This repository shows how to write one: complete bots to read, run and take apart, and the steps to a first bot of your own. You need JavaScript and access to a Stellarr instance, and no experience with bots.

---

## [GitHub Bot](github-bot/): Repository news and `/github` in a channel

[![A Stellarr channel with reports from the GitHub Bot and its answer to /github](docs/github-bot/channel.webp)](github-bot/)

It watches GitHub repositories, posts what happens in them to one channel and answers questions about them there. Its only dependency is `@stellarr/sdk`.

- **Reports what matters:** failed and repaired CI, pull requests, issues, releases, pushes and security alerts. A workflow that fails ten times in a row is one message.
- **Answers `/github`:** the status of every watched repository, the open pull requests, or the last run of each workflow.
- **Survives outages and restarts:** an outage of GitHub or Stellarr only delays a report, and a restart picks up where the bot stopped.
- **Runs in several ways:** Docker, Docker Compose, plain Node.js, systemd or Unraid. A trial run in the terminal needs no Stellarr at all.

**[See the full GitHub Bot guide →](github-bot/)**

---

## [LLM Bot](llm-bot/): Ask a language model with `/ask`

[![A question to the LLM Bot and a follow-up in a Stellarr channel, each answered with a block of code](docs/llm-bot/channel.webp)](llm-bot/)

It answers questions in a channel with the model you choose: Google Gemini, Anthropic Claude, OpenAI, a model on your own machine with Ollama, or any address that speaks OpenAI's Chat Completions API. Its only dependency is `@stellarr/sdk`.

- **Answers in the channel:** formatted the way Stellarr shows it, with long answers split between paragraphs and blocks of code kept whole.
- **Remembers the thread:** follow-up questions work, and `/ask-reset` starts afresh.
- **Keeps the cost in hand:** limits for each member, each minute and each day, and a daily budget of tokens.
- **Takes its time:** an answer that needs longer than a command may take follows as a message.

On Stellarr 0.8.1 or later you can also enable mentions, replies, channel context, attachments and private conversations. The guide explains which messages reach the provider.

**[See the full LLM Bot guide →](llm-bot/)**

---

## [Music Bot](music-bot/)

Join a voice channel, then type `/play` with a link or the title of a track from your library. The bot joins you, shows the title and streams audio to everyone in the room. It has no access to anyone’s microphone.

- Queue tracks, pause, skip, repeat, shuffle or vote to skip.
- Play files, radio stations and HLS streams. The optional site integrations are off by default. A Spotify link supplies metadata to match a recording from an enabled source.
- Run a local test with your own files before connecting to Stellarr.

[Set up the Music Bot](music-bot/) · [Read the player](music-bot/src/player.js) · [See the SDK integration](music-bot/src/stellarr.js)

---

## Write your own bot

These steps lead from an empty folder to a bot that posts a question every day and shows it again when somebody types `/question`. The full rules are in [Writing a bot](https://arkazzae.github.io/Stellarr/sdk/bots).

You need Node.js 22 or later and Stellarr 0.8.0 or later. Two other people take part, who may both be you: the **instance owner**, who runs Stellarr, and the **server owner**, who owns the server the bot is for.

**1. Make a folder with the SDK in it.**

```sh
mkdir question-bot && cd question-bot
npm init -y
npm install @stellarr/sdk@0.7.1
```

**2. Say what the bot is.** The manifest, `stellarr.bot.json`, lists the bot's commands and what it asks to be allowed. `commands.respond` lets it answer, and `messages.send` lets it post without being asked. The owners read this file before they let the bot in.

```json
{
  "protocol": 1,
  "id": "question-bot",
  "version": "1.0.0",
  "name": "Question of the Day",
  "description": "Posts one question a day and shows it again on /question.",
  "author": { "name": "Example", "url": "https://example.com" },
  "permissions": ["commands.respond", "messages.send"],
  "commands": [
    { "name": "question", "description": "Shows the question of the day.", "options": [] }
  ]
}
```

**3. Check it.** Stellarr applies the same rules when the file is imported, and this command names every mistake at once.

```sh
npx stellarr bot validate stellarr.bot.json
```

```text
question-bot 1.0.0 · 1 command · posts messages of its own
```

**4. Write the bot** in `bot.mjs`. A command is a function that returns the text of the answer. `bot.send` posts a message to a channel that the server owner chose, and `bot.destinations` lists those channels.

```js
import { readFile } from "node:fs/promises";
import { connectBot } from "@stellarr/sdk/bots";

const manifest = JSON.parse(await readFile(new URL("./stellarr.bot.json", import.meta.url), "utf8"));
const questions = ["What are you building this week?", "Which bug took you the longest?", "Tabs or spaces?"];

const today = () => new Date().toISOString().slice(0, 10);
const question = day => questions[Date.parse(day) / 86_400_000 % questions.length];

const bot = await connectBot({
  instance: process.env.STELLARR_URL,
  token: process.env.STELLARR_BOT_TOKEN,
  allowPlaintext: process.env.ALLOW_PLAINTEXT === "true", // only for an http:// address on your own network
  manifests: [manifest],
  commands: { question: () => question(today()) },
  onDestinations: post, // called once connected, and when a server owner chooses other channels
  stopOnSignals: true,
});
setInterval(post, 60 * 60 * 1000).unref();

async function post() {
  const day = today();
  for (const { installationId, channelId } of bot.destinations) {
    try {
      const text = `**Question of the day:** ${question(day)}`;
      await bot.send({ installationId, channelId, text, key: `question-${day}` });
    } catch (error) {
      console.error(`Not posted to ${channelId}: ${error.message}`);
    }
  }
}

await bot.closed;
```

`post` runs every hour and after every start, yet each channel gets one message a day. That is the work of `key`: Stellarr remembers it for 24 hours, and the same key with the same text in the same channel is not posted again. Make the key from the event itself, here the date, and never from the time of the attempt.

**5. Have it admitted.** The instance owner opens **Cockpit → Bots → Admit a bot**, picks your `stellarr.bot.json`, reviews it and gives you the credential, which Stellarr shows only once.

**6. Start it.** Put the address and the credential in a file named `.env`, and keep that file out of Git:

```ini
STELLARR_URL=https://chat.example.com
STELLARR_BOT_TOKEN=the-credential
```

```sh
node --env-file=.env bot.mjs
```

It prints nothing while all is well. If it cannot connect, it says why and keeps trying.

**7. Have it installed.** This works only after the bot has connected for the first time. The server owner opens **Server settings → Integrations → Bots**, chooses **Install**, and picks the channels twice: **Channels for commands**, where `/question` works, and **Channels for messages of its own**, where the bot may post. The first question appears as soon as the second list has a channel.

From here, the guide continues with [options and declined commands](https://arkazzae.github.io/Stellarr/sdk/bots#what-a-handler-receives), [text that is not yours](https://arkazzae.github.io/Stellarr/sdk/bots#formatting), [what to do when a message is not posted](https://arkazzae.github.io/Stellarr/sdk/bots#when-a-message-is-not-posted) and [tests](https://arkazzae.github.io/Stellarr/sdk/bots#test-your-bot). The owners' side is in [Bots](https://arkazzae.github.io/Stellarr/admin/bots).

---

## How the GitHub Bot is put together

The GitHub Bot connects and posts the same way as the question bot. The rest of its code is there because it also has to survive restarts, outages, a rate limit and texts written by strangers. Start reading in [`src/app.js`](github-bot/src/app.js), which connects the parts.

These parts have little to do with GitHub. Take them for a bot of your own:

| Idea | Where | How it works and why |
| --- | --- | --- |
| One connection for everything | [`app.js`](github-bot/src/app.js) | `connectBot` gets the commands, and the same `bot` posts the reports, because Stellarr allows one connection for each credential. The call is not awaited: it settles only when Stellarr answers, and the rest of the bot should not wait for that. |
| Trying again without posting twice | [`outbox.js`](github-bot/src/outbox.js) | The text and its key are stored before the first attempt, and every later attempt uses both again. When one message is one event, make the key from the event, as the question bot does. Here a message collects several events, so its key is random and lives in the state file. |
| A queue that survives a restart | [`outbox.js`](github-bot/src/outbox.js), [`store.js`](github-bot/src/store.js) | Stellarr keeps no queue for a bot. What was seen and what has to be said about it are written in one step to one file, and the file is replaced whole, so a power cut leaves the old one or the new one. |
| A decision for every refusal | [`delivery/bot.js`](github-bot/src/delivery/bot.js) | Each code of `SendError` becomes one of three answers: try again, wait for a person, or give up on this text. |
| Quiet hours and batches | [`outbox.js`](github-bot/src/outbox.js), [`time.js`](github-bot/src/time.js) | Reports wait a few seconds for company, or until the morning, and a late one says when it happened. |
| Text from strangers | [`text.js`](github-bot/src/text.js) | A title becomes one line without invisible characters, anything that looks like a credential is hidden, and `escapeText` stops the rest from formatting the message. |
| Secrets from files | [`config.js`](github-bot/src/config.js), [`secret.js`](github-bot/src/secret.js) | Every secret can come from a file, so it does not show in `docker inspect`. In the program it is an object that prints as `***`. |
| A health check | [`health.js`](github-bot/src/health.js), [`healthcheck.js`](github-bot/src/healthcheck.js) | The container is unhealthy only when a person has to do something. An outage elsewhere is not a reason to restart the bot. |
| A clean stop | [`app.js`](github-bot/src/app.js) | The queue finishes the message on its way, and only then the connection closes. A bot without work of its own needs only `stopOnSignals: true`. |
| Tests without a network | [`test/`](github-bot/test/) | [A fake GitHub](github-bot/test/helpers/fake-github.js), the Stellarr instance from `@stellarr/sdk/bots/testing`, and [a clock the test moves by hand](github-bot/test/helpers/world.js), so a day passes in milliseconds. |

These parts are about GitHub. Replace them with whatever your bot watches:

- [`github/client.js`](github-bot/src/github/client.js) and [`github/budget.js`](github-bot/src/github/budget.js) ask GitHub cheaply. They send the `ETag` of the last answer, so an unchanged one costs next to nothing, count the requests of the last hour and wait as long as GitHub tells them to. The idea fits any service with a rate limit.
- [`github/queries.js`](github-bot/src/github/queries.js) and [`sources/`](github-bot/src/sources/) know what to ask and how to tell what is new.
- [`reports.js`](github-bot/src/reports.js) and [`commands.js`](github-bot/src/commands.js) hold the words.

---

## Ways to run a bot

A bot is one process that has to stay connected. Run one process for each credential. Every bot here shows each way from start to finish, and these links lead to the guide of the GitHub Bot:

- **[Docker](github-bot/README.md#docker):** one image and one command, on any machine with Docker.
- **[Docker Compose](github-bot/README.md#docker-compose):** the same settings in a file, with the secrets in files of their own.
- **[Plain Node.js](github-bot/README.md#plain-nodejs):** no container, for trying things out and working on the code.
- **[systemd](github-bot/README.md#systemd):** a service of a Linux machine, with a user of its own and no access to the rest of the system.
- **[Unraid](github-bot/README.md#unraid):** a template for the Docker page.

---

## Add a bot to this repository

A bot that shows something new is welcome here. It gets a folder of its own with a manifest, tests, a Dockerfile and a README. The [contribution guide](CONTRIBUTING.md) lists what the checks expect.

[Contribution guide](CONTRIBUTING.md) · [MIT License](LICENSE)
