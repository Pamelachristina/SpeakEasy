# SpeakEasy

A pocket translator for real conversations. Each person taps their own mic and speaks; SpeakEasy translates what they said and reads it out loud. After the other person talks, it suggests a few things you could say back.

It's a web app you install on your phone's home screen. It works on iPhone and Android.

Started at MIT hacks.

## How it works

```
 Phone (installed web app)                 Your server (one small Node app)
 ┌────────────────────────────┐   HTTPS    ┌──────────────────────────────────┐
 │ React app, cached offline  │ ─────────▶ │ /api/turn: one round trip        │
 │ Records audio, sends WAV   │ ◀ stream ─ │   Google Speech-to-Text          │
 │ Plays the voice it gets    │            │   → Google Translate             │
 │                            │            │   → Google Text-to-Speech        │
 │                            │            │ /api/suggest → Claude API        │
 └────────────────────────────┘            │ + serves the app itself          │
                                           │ API keys live here only          │
                                           └──────────────────────────────────┘
```

- **One address.** The server hands out the app and answers the API, so there's no CORS setup and no `localhost` URLs baked into the app.
- **Keys stay on the server** as environment variables. Nothing secret is in the app or the repo.
- **Passcode + rate limit.** Set `APP_PASSCODE` so only you can use your keys. Each device is limited to 60 requests a minute.
- **Voice input works on iPhone.** The app records audio, converts it to WAV on the phone, and the server transcribes it with Google Speech-to-Text, instead of relying on the browser's built-in speech recognition, which iPhone doesn't support well (especially from the home screen).
- **Reply suggestions come from Claude** (`claude-opus-5-5` at low effort, with JSON output). If Claude ever declines a request, the API automatically retries it on a fallback model (`fallbacks: "default"`).
- **One round trip per turn.** `/api/turn` transcribes, translates and voices a turn in a single request, streaming each result back as soon as it's ready, so the words show up before the voice does. The server logs how long each step took (`[turn] transcribe …ms, translate …ms, speak …ms`).
- **Natural voices.** Read-aloud uses Google's Chirp 3 HD voices (pick female or male in the app). The phone's own voice is a setting, and the automatic backup if the natural voice fails.

## Put it on your phone

### 1. Get your keys

- **Claude** (reply suggestions): create an API key at console.anthropic.com under *API Keys*. Add a little credit under *Billing*.
- **Google Cloud** (translation and voice): in console.cloud.google.com, enable the *Cloud Translation API*, the *Cloud Speech-to-Text API* and the *Cloud Text-to-Speech API*. Then create one API key under *APIs & Services › Credentials*, and restrict it to those three APIs.

### 2. Host it (free) on Render

1. Sign in at render.com with GitHub.
2. **New › Blueprint**, and pick this repository. Render reads `render.yaml`.
3. Fill in `APP_PASSCODE`, `ANTHROPIC_API_KEY` and `GOOGLE_API_KEY` when asked.
4. Wait for the deploy, then open the `https://speakeasy-….onrender.com` address it gives you.

On the free plan the server sleeps after 15 minutes without use, and the first request afterwards takes up to a minute to wake it. Two ways around that:

- **Free:** at cron-job.org, create a job that opens `https://<your-app>.onrender.com/api/status` every 10 minutes. One always-on service fits in Render's free monthly hours.
- **Paid:** switch the service to Render's *Starter* plan, which never sleeps.

Suggestions use `claude-opus-5-5`. They appear after the translation and never hold it up. To make them come back faster, set `CLAUDE_MODEL=claude-haiku-5-5`.

### 3. Install it

- **iPhone:** open the link in Safari, tap **Share › Add to Home Screen**.
- **Android:** open the link in Chrome, tap **⋮ › Install app**.

Enter your passcode once. Allow the microphone the first time you tap a mic.

## Run it on your computer

```bash
cp server/.env.example server/.env   # then fill in your keys
npm install
npm run install:all
npm run dev
```

Open http://localhost:5173. To try it on your phone over Wi-Fi, use the "Network" address Vite prints. The phone browser will only allow the microphone over HTTPS, so voice input needs the hosted version (or a tunnel such as `npx localtunnel --port 5173`).

For a production-style run: `npm run build && npm start`, then open http://localhost:5000.

You can also keep using a Google service-account file: put it at `credentials/google-cloud-key.json` (git ignores it), or paste its contents into `GOOGLE_CREDENTIALS_JSON`.

## Tests

```bash
npm test
```

## Project layout

```
client/   React app (Vite), PWA manifest and service worker
server/   Express API: app.js (routes), services.js (Claude, Google), server.js (start)
render.yaml  hosting blueprint
```
