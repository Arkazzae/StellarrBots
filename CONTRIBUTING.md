# Contributing

Write commit subjects and pull request titles as `type(scope): subject`. The scope is optional, and for a change to one bot it is the bot's folder. Start the description with a lowercase word, keep the entire subject within 72 characters and omit the final period. For example, `fix(github-bot): keep the queue when the channel is gone`.

Allowed types are `feat`, `fix`, `refactor`, `test`, `docs`, `build`, `ci`, `chore` and `perf`. Describe the change in your own words. Leave tool attributions, signatures and generated-by trailers out of commit messages and PR titles. Use your own Git identity. Human co-author trailers are welcome.

Enable the local check after cloning:

```sh
git config core.hooksPath .githooks
```

## A new bot

This repository is for bots that show somebody how to write one, so a new bot should show something the others do not. Each bot is a folder of its own that works without the rest of the repository:

- `stellarr.bot.json`: the manifest.
- `package.json` and `package-lock.json`, with `@stellarr/sdk` at an exact version and three scripts: `start`, `check` for the types and `test`.
- `test/`: tests that need no network. `@stellarr/sdk/bots/testing` has the Stellarr instance for them.
- `Dockerfile`: runs the bot as an unprivileged user. Started without settings, the container says what is missing and ends with exit code 2.
- `README.md`: what the bot does, how to set it up, the ways to run it and how the code is put together.

Then add the folder to both lists in [`.github/workflows/contributions.yml`](.github/workflows/contributions.yml) and an entry to [`README.md`](README.md).

## Files

- Write everything in English, including the texts a bot posts.
- Use made-up data only, such as `example/repo` and `chat.example.com`. No real server, person, channel identifier or credential belongs in code, tests, documentation or pictures.
- Save images as WebP (`cwebp -q 82 -m 6 -sharp_yuv`) under `docs/<bot>/`.
- Use short English file names in lowercase.
- Do not commit files that nothing uses.

## Checks

The contribution workflow checks the messages of pushed and proposed commits and the titles of pull requests. For each bot it installs the dependencies, checks the types, validates the manifest and runs the tests on Node 22 and 24, and it builds the image and starts it. The same by hand, in the folder of the bot:

```sh
npm ci
npm run check
npx stellarr bot validate stellarr.bot.json
npm test
docker build --tag bot .
docker run --rm bot
```
