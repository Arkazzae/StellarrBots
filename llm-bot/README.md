# LLM Bot

The LLM Bot answers questions in Stellarr channels with a language model. This is what it takes to run it with Google Gemini and the command `/ask`.

| Command | What it does |
| --- | --- |
| `/ask` with `question:` | Asks the model. Everybody in the channel sees the question and the answer. |
| `/ask` with `model:` | Asks another model of your configuration, by its name there |
| `/ask-reset` | Makes the bot forget what was asked in this channel |

## Set it up

You need Stellarr 0.8.0 or later, a key from Google and the bot's credential from Stellarr. Get a copy of the repository, and make two folders that Git ignores:

```sh
git clone https://github.com/Arkazzae/StellarrBots.git
cd StellarrBots/llm-bot
mkdir -p config secrets
cp config.example.json config/config.json
```

1. **The key.** Create one in [Google AI Studio](https://aistudio.google.com/apikey) and save it as the only line of `secrets/gemini_key`.
2. **The model.** `config/config.json` already names one. Put your time zone in too, because the model is told what time it is.

   ```json
   {
     "models": [{ "name": "gemini", "provider": "gemini", "model": "gemini-helium", "thinking": "low" }],
     "timeZone": "Europe/London"
   }
   ```

3. **A trial without Stellarr.** This asks the model once and prints the answer as it would be posted:

   ```sh
   docker build -t llm-bot .
   docker run --rm -v "$PWD/config:/config:ro" -v "$PWD/secrets:/run/secrets:ro" \
     -e GEMINI_API_KEY_FILE=/run/secrets/gemini_key \
     llm-bot node src/main.js --try "Why is the sky blue?"
   ```

4. **The bot in Stellarr.** The instance owner opens **Cockpit → Bots → Admit a bot**, picks [`stellarr.bot.json`](stellarr.bot.json) and copies the credential, which Stellarr shows only once. Save it as the only line of `secrets/bot_token`.
5. **Start it.** Stellarr offers a bot for installation only after it has connected once.

   ```sh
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

6. **Install it.** The server owner opens **Server settings → Integrations → Bots**, chooses **Install** and picks the same channels in both lists: **Channels for commands**, where `/ask` works, and **Channels for messages of its own**. The second list is for answers that take longer than the 15 seconds of a command, or that do not fit into one message.

The container runs as user 1000 and has to be able to read `config` and `secrets`.
