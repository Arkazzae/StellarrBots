# Music Bot

Join a voice channel and send `/play` or `@music` followed by a link in a text channel. The Music Bot joins your voice channel and plays the track for everyone there. It keeps a queue, plays one track after the other without a gap, and leaves when it is not needed. It connects to Stellarr by itself, so no port has to be opened. It looks like this:

```text
Ada used /play
Added **Paper Boats** by The Example Band (3:35) at place 2, in about 6:10.
```

**It needs Stellarr 0.8.1, the first version in which a bot can play in a voice channel, and version 0.7.1 of `@stellarr/sdk`.** You can also [try it without Stellarr](#try-it-without-stellarr).

If you came to learn how a bot is written, start with [Write your own bot](../README.md#write-your-own-bot), then read [How it works](#how-it-works) and [What to copy into your own bot](#what-to-copy-into-your-own-bot) below.

## What it plays

| Source | What you give it | At the start |
| --- | --- | --- |
| Files and radio stations on the web | An `https://` link to a sound file, a station or an HLS stream | on |
| [Your own library](#your-own-library) | A few words, such as artist and title | on when you name a folder |
| [YouTube, SoundCloud and Bandcamp](#youtube-soundcloud-and-bandcamp) | A link, a playlist, or a few words | off |
| [Spotify](#spotify-links) | A link to a track, an album or a playlist. The bot plays the same recording from your library or a site above, never from Spotify. | on |

It reads MP3, AAC, FLAC, Ogg, Opus, WebM, WAV and AIFF. All tracks are brought to about the same loudness.

## Commands

| Command | What it does |
| --- | --- |
| `/play` with `what:` | Plays a link or the best match for a few words, or puts it at the end of the queue |
| `/skip` | Goes on to the next track |
| `/pause` and `/resume` | Holds the music and goes on. `/resume` also brings back the queue from before a restart. |
| `/stop` | Empties the queue and leaves |
| `/queue` | Shows what plays now, what comes next and who asked for it |
| `/remove` with `number:` | Takes one track out of the queue |
| `/volume` with `percent:` | From 1 to 150, for everybody. It is heard after about two seconds. |
| `/loop` with `mode:` | `track` repeats the current track, `queue` the whole queue, `off` ends that |
| `/shuffle` | Mixes the queue |

`@music` and a link or a few words in a message do the same as `/play`.

Only members in the bot's voice channel can change what plays. The bot plays in one voice channel of a server at a time. It hears nothing: Stellarr has no way for a bot to receive a voice.

Refusals, such as "The queue is full.", are shown to the one who asked and to nobody else. When something takes longer than a few seconds, the bot says that it is looking and posts the result in the same channel.

## Your own library

Name a folder in the [configuration](#2-the-configuration), and `/play` finds music in it by title, artist, album, folder and file name. Accents and case do not matter. The bot reads the tags of every file once, keeps them in its data folder, and looks for new files every hour. It never changes anything in the folder, and nobody can reach a file outside it.

Everybody who can use `/play` can hear everything in that folder, so put only music there.

## YouTube, SoundCloud and Bandcamp

For these sites the bot starts [yt-dlp](https://github.com/yt-dlp/yt-dlp), a separate program that you install. The bot has no code of its own to get a sound out of a site.

**Many sites, YouTube among them, forbid this in their terms of service.** It is off until you switch it on, and it is you, the operator, who decides whether you may use it and who answers for it.

1. Install yt-dlp: with Docker, [build the image with it](#docker). Otherwise follow [yt-dlp's own instructions](https://github.com/yt-dlp/yt-dlp/wiki/Installation). YouTube also needs [yt-dlp-ejs](https://github.com/yt-dlp/yt-dlp/wiki/EJS), which `pip install "yt-dlp[default]"` brings along.
2. Set `"ytdlp": { "enabled": true }` in the [configuration](#settings). With `sites` you choose which of the three may be used.

The sites change often, and then yt-dlp stops working until it is updated. When it fails five times in a row, the bot counts as unhealthy and the log says why. It also says so at the start when yt-dlp is older than 60 days.

The bot sends no account and no cookies. If you want it to, name a file in `ytdlp.cookiesFile`. The site then sees everything the bot plays under that account and may close it.

## Spotify links

Spotify gives no program the sound of a track for this, and the bot does not try to get it. It reads the title, the artist and the length from the public page of the link. Then it looks for the same recording in your library and, if they are on, in YouTube and SoundCloud.

A recording counts as the same when the title and an artist agree and the length differs by at most 4 seconds. A live version, a remix or a cover does not count unless the link is one too. When there is no good match, the bot says so and plays nothing.

An album or a playlist is taken track by track, up to `limits.playlist`. Spotify's page of a long playlist names only the first 30 tracks, and the bot says how many are missing.

There is no field for a Spotify key on purpose: Spotify's terms for its interface do not allow a program to combine what it returns with another service. Set `"spotify": false` if you do not want the bot to read these pages.

## Set it up

You need the bot's credential from Stellarr, a file with your choices, and `ffmpeg`, which the Docker image has already. Get a copy of the repository first, and make the folders, which Git ignores:

```sh
git clone https://github.com/Arkazzae/StellarrBots.git
cd StellarrBots/music-bot
mkdir -p config secrets music
cp config.example.json config/config.json
```

### 1. The bot in Stellarr

1. The instance owner opens **Cockpit → Bots → Admit a bot**, picks [`stellarr.bot.json`](stellarr.bot.json) and chooses **Review**. The **operator** is whoever runs the bot, so your name and an `https://` address of yours replace the author that Stellarr fills in there. After **Admit bot** Stellarr shows the credential, only once. Save it as the only line of `secrets/bot_token`.
2. Finish [the configuration](#2-the-configuration) and start the bot in one of the [ways below](#ways-to-run-it). Stellarr offers a bot for installation only after it has connected once, which the log confirms with `Connected to Stellarr`.
3. The server owner opens **Server settings → Integrations → Bots**, chooses **Install** and picks the channels in which members can call the bot. Pick the same ones under **Channels for messages of its own**. Otherwise the bot cannot say there that a track failed, and says it with its next answer.

### 2. The configuration

Put your music into `music/`, or change the path [where you start the bot](#ways-to-run-it). `config/config.json` can stay as it is with Docker, where `/music` is the folder inside the container. Without Docker, write the whole path of your own folder there. If you have no library, remove the line `library`.

```json
{
  "library": { "folder": "/music" },
  "ytdlp": { "enabled": false }
}
```

## Settings

These are the fields of `config.json`. Every one of them has a default. The bot reads the file when it starts and names every mistake in it, so start it again after a change.

| Field | Default | Meaning |
| --- | --- | --- |
| `library.folder` | none | The whole path of the folder with your music |
| `library.rescanMinutes` | `60` | How often to look for new files |
| `links.enabled` | `true` | Whether to take links to files, stations and streams |
| `links.trustedHosts` | `[]` | Hosts that may be in your own network and may use `http://`, for example `["radio.lan:8000"]`. Every other link has to use `https://` and lead to a public address. |
| `ytdlp.enabled` | `false` | See [YouTube, SoundCloud and Bandcamp](#youtube-soundcloud-and-bandcamp) |
| `ytdlp.sites` | all three | Any of `"youtube"`, `"soundcloud"` and `"bandcamp"` |
| `ytdlp.cookiesFile` | none | The whole path of a file with cookies for yt-dlp |
| `spotify` | `true` | Whether to take [Spotify links](#spotify-links) |
| `bitrate` | `128` | The quality in kbit/s, from 32 to 192. More makes no sense below the quality of the source. |
| `loudness` | `-16` | The loudness of every track in LUFS, from -30 to -8. `false` leaves each track as it is. |
| `volume` | `100` | The volume at the start, in percent |
| `announce` | `false` | Whether to post a message for every new track. The voice channel shows the title anyway. |
| `skip` | `"anyone"` | `"vote"`: everybody can skip what they asked for themselves. For other tracks more than half of the listeners have to agree. The same goes for `/stop`, and `/remove` works only for one's own tracks. |
| `leaveAfterMinutes` | `5` | How long to stay without music or in a pause. When nobody listens, the bot pauses at once and leaves after a minute. |
| `limits.queue` | `200` | The most tracks in the queue |
| `limits.perMember` | `50` | The most tracks of one member in the queue |
| `limits.playlist` | `50` | The most tracks taken from one playlist |
| `limits.minutes` | `240` | The longest track. A station ends after this time too. |
| `limits.megabytes` | `600` | The most to fetch for one track |
| `limits.servers` | `5` | The most servers to play on at once |

## Environment variables

| Variable | Meaning |
| --- | --- |
| `STELLARR_URL` | The address of Stellarr without a path, for example `https://chat.example.com` |
| `STELLARR_BOT_TOKEN` | The credential from **Cockpit → Bots** |
| `STELLARR_BOT_TOKEN_FILE` | A file with the credential, instead of the variable above |
| `CONFIG_FILE` | The configuration, by default `/config/config.json` |
| `DATA_DIR` | The folder for the state, by default `/data` |
| `HEALTH_PORT` | The port of the health check, by default `8379`. It listens on `127.0.0.1` only. |
| `STELLARR_ALLOW_PLAINTEXT` | `true` allows an `http://` address in your own network. Read [Plain connections](https://arkazzae.github.io/Stellarr/sdk/bots#plain-connections) first. |

For a certificate signed by an authority of your own, name its file in `NODE_EXTRA_CA_CERTS`.

## Ways to run it

Run one process for each credential. A second one takes the connection from the first.

For each server on which it plays, the bot needs about 60 MB of memory, twice as much around the change of a track, and about 4% of one core of a fast desktop processor.

Each way below starts in the folder `music-bot` with `config/config.json` and `secrets/bot_token` in place. Close the secret to other users first:

```sh
chmod 600 secrets/*
```

### Try it without Stellarr

This writes a file with exactly what the bot would play. It needs Node.js 22 or later and `ffmpeg` with `ffprobe`, version 5.1 or later, and no Stellarr:

```sh
npm ci --omit=dev
node src/main.js --render https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg example.ogg
```

For a station, add `--seconds 30`. To try your own library or yt-dlp, set them up in the [configuration](#settings), add `--config config/config.json` and write a few words in quotation marks in place of the link.

### Plain Node.js

`ffmpeg` and `ffprobe` have to be installed, for example with `apt install ffmpeg`. `prlimit`, which holds them to their memory, is part of util-linux and so of most Linux distributions. Without it the bot says so and runs without that limit.

```sh
npm ci --omit=dev
STELLARR_URL=https://chat.example.com \
STELLARR_BOT_TOKEN_FILE=secrets/bot_token \
CONFIG_FILE=config/config.json \
DATA_DIR=data \
node src/main.js
```

`Ctrl+C` stops it. The state stays in `data/`.

### Docker

```sh
docker build -t music-bot .
docker run -d --name music-bot --restart unless-stopped \
  --read-only --tmpfs /tmp:size=128m --cap-drop ALL --security-opt no-new-privileges:true \
  -e STELLARR_URL=https://chat.example.com \
  -e STELLARR_BOT_TOKEN_FILE=/run/secrets/bot_token \
  -v "$PWD/config:/config:ro" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -v "$PWD/music:/music:ro" \
  -v music-bot-data:/data \
  music-bot
docker logs -f music-bot
```

The bot runs as user 1000, which is the first user on most Linux machines, and has to be able to read your files. If `id -u` prints another number, run the container as yourself and keep the state in a folder of yours: `mkdir -p data`, then add `--user "$(id -u):$(id -g)"` and replace `music-bot-data:/data` with `"$PWD/data:/data"`.

yt-dlp is not in the image. Read [what to know about it](#youtube-soundcloud-and-bandcamp), then build an image that has the newest version, and build it again when a site stops working:

```sh
docker build --no-cache --build-arg YTDLP=latest -t music-bot .
```

The image can write a file without Stellarr too:

```sh
mkdir -p out && chmod 777 out
docker run --rm -v "$PWD/config:/config:ro" -v "$PWD/music:/music:ro" -v "$PWD/out:/out" \
  music-bot node src/main.js --render https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg /out/example.ogg
```

### Docker Compose

```sh
cp compose.example.yaml compose.yaml
```

Put your address into `compose.yaml`, and the folder with your music in place of `./music`. For yt-dlp, set `YTDLP: "latest"` there. Then:

```sh
docker compose up -d --build
docker compose logs -f
```

What is said above about user 1000 holds here as well. For another user, run `mkdir -p data`, add `user: "1001:1001"` with your own numbers to the service, and replace `data:/data` with `./data:/data`. To update yt-dlp, run `docker compose build --no-cache` first.

### systemd

[`systemd/music-bot.service`](systemd/music-bot.service) runs the bot on a Linux machine without Docker. It needs systemd 251 or later, `ffmpeg`, and Node.js 22 or later in `/usr/bin/node`. If `command -v node` prints another path, change `ExecStart` in the unit. The service cannot see home folders, so neither Node.js nor your music can be in one.

```sh
npm ci --omit=dev
sudo mkdir -p /opt/music-bot /etc/music-bot
sudo cp -r package.json stellarr.bot.json src node_modules /opt/music-bot/
sudo cp config/config.json /etc/music-bot/
sudo install -m 600 secrets/bot_token /etc/music-bot/
sudo cp systemd/music-bot.service /etc/systemd/system/
```

Put your address into `/etc/systemd/system/music-bot.service` and the folder with your music into `/etc/music-bot/config.json`, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now music-bot
journalctl -u music-bot -f
```

- **User:** `DynamicUser` gives the bot a user that exists only while it runs. It never runs as root. Your music has to be readable by every user.
- **State:** `StateDirectory` makes `/var/lib/music-bot`, the only folder the bot can write to besides a `/tmp` of its own.
- **Secret:** the file in `/etc/music-bot` stays readable by root only. `LoadCredential` hands the bot a copy that no other user can read. With an older systemd, replace the `LoadCredential` line and the variable that uses `%d` with `EnvironmentFile=/etc/music-bot/env`, and put a `STELLARR_BOT_TOKEN=` line into that file, also with mode 600.

### Unraid

Copy the repository to the server, for example to `/mnt/user/appdata/music-bot/source`, and run this in the Unraid terminal:

```sh
cd /mnt/user/appdata/music-bot
docker build -t music-bot source/music-bot
mkdir -p config data
cp source/music-bot/config.example.json config/config.json
chown -R 99:100 config data
cp source/music-bot/unraid/music-bot.xml /boot/config/plugins/dockerMan/templates-user/my-music-bot.xml
```

Then open **Docker → Add Container**, choose the template **music-bot**, pick the folder with your music, fill in the other fields and choose **Apply**. If you have no library, leave **Music** empty and remove the line `library` from `config/config.json`.

Two things differ from the other ways. The template starts the container as `99:100`, which is `nobody:users`, the owner of the folders in `appdata`. And Unraid saves what you type into a field as plain text on its flash drive. To avoid that, save the credential as a file in `config`, give it to `99:100` with mode 400, and name it in the advanced field, for example `/config/bot_token`.

### Update

Get the new version of the repository, then build and start again as before: `docker build` and a new container, `docker compose up -d --build`, or the `cp` commands and `systemctl restart music-bot`. On Unraid, build the image and choose **Edit → Apply** on the container.

A restart ends the music. The queue is kept, and `/resume` brings it back. If `stellarr.bot.json` has changed, start the new version of the bot first and then have the file approved in **Cockpit → Bots → Update**.

## How it works

One `/play` takes this path to the people in the voice channel:

```mermaid
flowchart TD
    Command["/play in a channel"] --> Commands["commands.js checks the limits and answers"]
    Commands --> Sources["sources/ finds title, artist and length"]
    Sources -->|"a track: plain data"| Player["player.js keeps the queue and opens the next track 20 seconds early"]
    Player --> Decode["sound/decode.js: one ffmpeg for each track"]
    Decode -->|"samples"| Loop["gain.js changes the volume, pace.js waits for the right moment"]
    Loop --> Encode["sound/encode.js: one ffmpeg for as long as the bot plays"]
    Encode -->|"Ogg Opus, a packet every 20 ms"| Session["stellarr.js: session.play"]
    Session --> Channel["The voice channel in Stellarr"]
```

| Where | What |
| --- | --- |
| [`src/main.js`](src/main.js) | The command line, the signals and the end of the process |
| [`src/app.js`](src/app.js) | Connects the parts, with one player for each server |
| [`src/config.js`](src/config.js), [`src/addresses.js`](src/addresses.js) | Reads the settings and names every mistake at once |
| [`src/stellarr.js`](src/stellarr.js) | The only file that knows how the SDK joins a voice channel and plays there |
| [`src/commands.js`](src/commands.js) | What members can ask for, the limits, the votes and the words of the answers |
| [`src/player.js`](src/player.js) | The queue, and the loop that plays it |
| [`src/sources/`](src/sources/) | One file for each source, all with the same few methods. [`match.js`](src/sources/match.js) decides whether two entries are the same recording. |
| [`src/net/`](src/net/) | Fetches links from strangers: the check of every address, the limits, and HLS |
| [`src/sound/`](src/sound/) | From any file to samples, and from samples to Ogg Opus |
| [`src/programs.js`](src/programs.js) | Starts ffmpeg and yt-dlp, holds them to their limits and ends them |
| [`src/store.js`](src/store.js) | The state file with the queues |
| [`src/health.js`](src/health.js), [`src/healthcheck.js`](src/healthcheck.js) | What a person has to fix, for the container's health check |

### Why two ffmpegs

The decoder of each track hands its samples to the bot, and one encoder takes them from there. So one track follows the other without a gap, because the encoder never notices the change. And a new volume needs no new start: the bot multiplies the samples itself. It sends only two seconds ahead, which is why a change is heard so soon.

### What a link can do

Everybody who can use `/play` decides what the bot fetches, so a link is treated as an attack until it has proved otherwise:

- **Addresses:** the bot looks up the name itself and connects only when every address behind it is public. It does that again for every redirect and for every part of a stream. `links.trustedHosts` lists the exceptions.
- **Size and time:** a file ends at `limits.megabytes`, a track at `limits.minutes`, and a server that stops sending is given up.
- **ffmpeg** gets the bytes on its standard input. It may open no file and no address of its own, and only the usual formats and codecs of sound are switched on.
- **Programs** are started without a shell. What a member wrote comes after `--`, where nothing is read as an option. They get no secret in their environment, and a limit for memory, processor time and output.
- **Titles** go through `escapeText` of the SDK before they appear in a message, so they cannot format, link or mention anything.

### What it remembers

`state.json` in the data folder holds the queue, the volume and the loop of each server. With each track goes the identifier of the member who asked for it, which Stellarr makes up for this bot on this server. After a call with `@music` the display name is there too, for `/queue`. A queue that nobody touches for 30 days is deleted. `library.json` holds the tags of your files.

The log names no members and no titles, apart from links and names inside an error message of ffmpeg or yt-dlp.

## What to copy into your own bot

| For | Take | Why |
| --- | --- | --- |
| Fetching a link that a member gave you | [`src/net/guard.js`](src/net/guard.js), [`src/net/download.js`](src/net/download.js) | A plain `fetch` would open the pages of your router for everybody. |
| Starting another program | [`src/programs.js`](src/programs.js) | Limits, a clean environment, and no process that is left behind |
| Answering before the work is done | `play` in [`src/commands.js`](src/commands.js) | Stellarr waits 15 seconds. The result follows with `bot.send`. |
| Text that is not yours | [`src/text.js`](src/text.js) | One line, a sensible length and no formatting |
| Playing any sound | [`src/sound/`](src/sound/), [`src/render.js`](src/render.js) | The shortest way from a file to what `session.play` takes |
| Testing a bot that plays | [`test/helpers/`](test/helpers/) | A voice channel that notices every gap, and a strict reader of Ogg Opus |

A source of your own is one file in [`src/sources/`](src/sources/). The methods it needs are at the top of [`index.js`](src/sources/index.js).

## Tests

```sh
npm ci
npm run check
npm test
```

`npm run check` checks the types, which are written as comments, so there is no build step. `npm test` needs `ffmpeg` and no network. It makes tones, plays them in a pretended voice channel with a clock that runs faster, and listens to what arrives there: the order, the length, the loudness and the gaps. Other tests hand the bot redirects into the own network, streams without an end and files made to fool ffmpeg. Where yt-dlp is installed, one test uses it with a server on `127.0.0.1`.

## Troubleshooting

- **The bot ends at once with "The configuration has to be corrected":** the lines below that name each mistake. The exit code is 2.
- **The container is unhealthy:** a person has to do something, such as replace a refused credential, update yt-dlp or make the data folder writable. `docker inspect music-bot` shows what, under `Health`.
- **"This Stellarr does not let bots play yet":** the instance is older than 0.8.1.
- **"I may not play in this voice channel":** whoever calls the bot needs the permissions to enter that channel and to speak there. The server owner also has to accept that the bot plays, under **Server settings → Integrations → Bots**.
- **"This link leads to a web page":** the bot needs the address of the sound itself. On many pages you get it with a right-click on the player or the download button.
- **"This link leads into a private network":** the host is in your own network. If that is meant, add it to `links.trustedHosts`.
- **A station with an `http://` address is refused:** add its host and port to `links.trustedHosts`, for example `"radio.example.com:8000"`. Very old SHOUTcast stations that answer `ICY 200 OK` in place of HTTP do not work.
- **An MP4 or M4A file from the web cannot be read:** its index is at the end, so it cannot be played while it is fetched. `ffmpeg -i in.m4a -c copy -movflags +faststart out.m4a` moves the index to the front. In your library such a file works as it is.
- **A new file is not found:** the bot looks for new files once in `library.rescanMinutes`, and when it starts. The log says how many files cannot be read as sound.
- **A site stopped working:** update yt-dlp. With Docker that means building the image again with `--no-cache`.
- **The music stopped after a restart:** that is meant. `/resume` goes on with the queue.
- **The bot left in the middle of the queue:** nobody listened for a minute, or a moderator removed it. The queue is kept, and `/resume` brings it back.
- **The log says that Stellarr refuses the credential (4401) or that another connection took over (4001):** the credential was replaced, or a second process uses it. Put the right one in and start the bot again.
- **The bot cannot reach the public address of an instance in the same network:** the router does not send such traffic back. Add `--add-host=chat.example.com:<address of the server in your network>` to `docker run`, or `extra_hosts` in Compose.

[All bots](../README.md) · [Writing a bot](https://arkazzae.github.io/Stellarr/sdk/bots) · [Contribution guide](../CONTRIBUTING.md)
