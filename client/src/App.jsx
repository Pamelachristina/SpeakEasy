import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { LANGUAGES, findLanguage } from './languages';
import { canRecord, speak, startRecording, stopSpeaking, toWav, unlockSpeech } from './audio';
import PasscodeScreen from './components/PasscodeScreen';
import ShowOverlay from './components/ShowOverlay';
import { CopyIcon, ExpandIcon, MicIcon, SendIcon, SpeakerIcon, StopIcon, SwapIcon, TrashIcon } from './components/Icons';

const STORAGE_KEY = 'speakeasy.state.v2';
const MAX_SAVED_MESSAGES = 100;

function loadSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

export default function App() {
  const saved = useRef(loadSaved()).current;
  const [phase, setPhase] = useState('loading'); // loading | locked | ready | unreachable
  const [features, setFeatures] = useState({ translate: true, transcribe: true, suggest: true });
  const [mine, setMine] = useState(saved.mine || 'en');
  const [theirs, setTheirs] = useState(saved.theirs || 'es');
  const [messages, setMessages] = useState(saved.messages || []);
  const [autoSpeak, setAutoSpeak] = useState(saved.autoSpeak ?? true);
  const [recording, setRecording] = useState(null); // 'me' | 'them' | null
  const [busy, setBusy] = useState(null); // 'me' | 'them' | null
  const [suggestions, setSuggestions] = useState([]);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [draftSpeaker, setDraftSpeaker] = useState('me');
  const [showing, setShowing] = useState(null);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const recorderRef = useRef(null);
  const listEndRef = useRef(null);

  const me = findLanguage(mine);
  const them = findLanguage(theirs);
  const langFor = (speaker) => (speaker === 'me' ? me : them);

  // ---- startup: check the server, and whether a passcode is needed ----
  const checkServer = useCallback(async () => {
    setPhase('loading');
    try {
      const status = await api.status();
      setFeatures(status.features);
      if (status.passcodeRequired) {
        try {
          await api.checkPasscode(undefined);
        } catch (err) {
          if (err.status === 401) return setPhase('locked');
          throw err;
        }
      }
      setPhase('ready');
    } catch {
      setPhase('unreachable');
    }
  }, []);

  useEffect(() => {
    checkServer();
  }, [checkServer]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ mine, theirs, autoSpeak, messages: messages.slice(-MAX_SAVED_MESSAGES) })
      );
    } catch {
      /* storage full or private mode: nothing to do */
    }
  }, [mine, theirs, autoSpeak, messages]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, suggestions.length, busy]);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  const handleApiError = (err) => {
    if (err.status === 401) return setPhase('locked');
    setError(err.message);
  };

  // ---- the core: someone said something, translate it and read it aloud ----
  const say = async (speaker, text) => {
    const from = langFor(speaker);
    const to = langFor(speaker === 'me' ? 'them' : 'me');
    setBusy(speaker);
    setError('');
    if (speaker === 'me') setSuggestions([]);
    try {
      const translation = await api.translate(text, from.code, to.code);
      const message = {
        id: Date.now() + Math.random().toString(36).slice(2, 6),
        speaker,
        original: text,
        translation,
        from: from.code,
        to: to.code,
      };
      setMessages((prev) => [...prev, message]);
      if (autoSpeak) speak(translation, to.speech);
      if (speaker === 'them' && features.suggest) {
        api
          .suggest(translation, me.name, them.name)
          .then(setSuggestions)
          .catch(() => setSuggestions([]));
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(null);
    }
  };

  const toggleMic = async (speaker) => {
    unlockSpeech();
    stopSpeaking();
    setError('');

    if (recording === speaker) {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecording(null);
      const blob = await rec?.stop();
      if (!blob) return setError('That was too short. Tap the mic, speak, then tap again to finish.');
      setBusy(speaker);
      try {
        const lang = langFor(speaker);
        const wav = await toWav(blob);
        const text = await api.transcribe(wav, lang.stt || lang.speech);
        if (!text) {
          setBusy(null);
          return setError("Didn't catch that. Try again a little closer to the phone.");
        }
        await say(speaker, text);
      } catch (err) {
        setBusy(null);
        handleApiError(err);
      }
      return;
    }

    if (recorderRef.current) {
      await recorderRef.current.cancel();
      recorderRef.current = null;
    }
    try {
      recorderRef.current = await startRecording({
        onAutoStop: () => toggleMicRef.current(speaker),
      });
      setRecording(speaker);
    } catch (err) {
      setRecording(null);
      setError(
        err.name === 'NotAllowedError'
          ? 'SpeakEasy needs the microphone. On iPhone: Settings › Safari › Microphone › Allow, then try again.'
          : "Couldn't start the microphone."
      );
    }
  };
  const toggleMicRef = useRef(toggleMic);
  toggleMicRef.current = toggleMic;

  const sendDraft = (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    unlockSpeech();
    setDraft('');
    say(draftSpeaker, text);
  };

  const swapLanguages = () => {
    setMine(theirs);
    setTheirs(mine);
    setSuggestions([]);
  };

  const clearConversation = () => {
    if (messages.length && !window.confirm('Clear this conversation?')) return;
    setMessages([]);
    setSuggestions([]);
    setError('');
  };

  const copy = (text) => navigator.clipboard?.writeText(text).catch(() => {});

  // ---- screens ----
  if (phase === 'loading') {
    return <main className="center-screen" aria-busy="true"><div className="spinner" /></main>;
  }
  if (phase === 'unreachable') {
    return (
      <main className="center-screen">
        <h1>Can't reach SpeakEasy</h1>
        <p>{online ? 'The server may be waking up. This can take up to a minute.' : "You're offline."}</p>
        <button type="button" className="primary" onClick={checkServer}>
          Try again
        </button>
      </main>
    );
  }
  if (phase === 'locked') {
    return <PasscodeScreen onUnlocked={checkServer} />;
  }

  const micDisabled = !canRecord() || !features.transcribe || !online;

  return (
    <div className="app">
      <header className="topbar">
        <LanguageSelect id="mine" label="I speak" value={mine} onChange={setMine} />
        <button type="button" className="icon-button" onClick={swapLanguages} aria-label="Swap languages">
          <SwapIcon />
        </button>
        <LanguageSelect id="theirs" label="They speak" value={theirs} onChange={setTheirs} />
      </header>

      {!online && <div className="banner">You're offline. Translation needs a connection.</div>}

      <main className="conversation" aria-live="polite">
        {messages.length === 0 && (
          <div className="empty">
            <p className="empty-title">Tap a mic and start talking</p>
            <p>
              Use <strong>{me.name}</strong> for you and <strong>{them.native}</strong> for the other person. SpeakEasy
              translates and reads it out loud.
            </p>
          </div>
        )}

        {messages.map((m) => {
          const to = findLanguage(m.to);
          const from = findLanguage(m.from);
          return (
            <article key={m.id} className={`bubble ${m.speaker}`}>
              <p className="translation" lang={to.speech} dir={to.rtl ? 'rtl' : 'auto'}>
                {m.translation}
              </p>
              <p className="original" lang={from.speech} dir={from.rtl ? 'rtl' : 'auto'}>
                {m.original}
              </p>
              <div className="bubble-actions">
                <button type="button" onClick={() => speak(m.translation, to.speech)} aria-label="Play out loud">
                  <SpeakerIcon width={18} height={18} />
                </button>
                <button type="button" onClick={() => setShowing(m)} aria-label="Show large">
                  <ExpandIcon width={18} height={18} />
                </button>
                <button type="button" onClick={() => copy(m.translation)} aria-label="Copy translation">
                  <CopyIcon width={18} height={18} />
                </button>
              </div>
            </article>
          );
        })}

        {busy && (
          <div className={`bubble ${busy} pending`} aria-label="Translating">
            <span className="dots"><i /><i /><i /></span>
          </div>
        )}

        {suggestions.length > 0 && !busy && (
          <div className="suggestions">
            <p className="suggestions-label">You could say</p>
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                className="chip"
                onClick={() => {
                  unlockSpeech();
                  say('me', s);
                }}
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <div ref={listEndRef} />
      </main>

      <footer className="controls">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <form className="type-row" onSubmit={sendDraft}>
          <button
            type="button"
            className={`who ${draftSpeaker}`}
            onClick={() => setDraftSpeaker((s) => (s === 'me' ? 'them' : 'me'))}
            aria-label={`Typing as ${draftSpeaker === 'me' ? 'me' : 'them'}. Tap to switch.`}
          >
            {langFor(draftSpeaker).code.split('-')[0].toUpperCase()}
          </button>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={draftSpeaker === 'me' ? `Type in ${me.name}…` : `Their words, in ${them.name}…`}
            lang={langFor(draftSpeaker).speech}
            enterKeyHint="send"
            aria-label="Type a message"
          />
          <button type="submit" className="icon-button send" disabled={!draft.trim() || Boolean(busy)} aria-label="Translate">
            <SendIcon />
          </button>
        </form>

        <div className="mics">
          {['me', 'them'].map((speaker) => {
            const lang = langFor(speaker);
            const active = recording === speaker;
            return (
              <button
                key={speaker}
                type="button"
                className={`mic ${speaker}${active ? ' recording' : ''}`}
                onClick={() => toggleMic(speaker)}
                disabled={micDisabled || (Boolean(busy) && !active)}
                aria-pressed={active}
              >
                {active ? <StopIcon width={30} height={30} /> : <MicIcon width={30} height={30} />}
                <span className="mic-label">{active ? 'Tap to finish' : lang.native}</span>
              </button>
            );
          })}
        </div>

        <div className="footer-row">
          <label className="toggle">
            <input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} />
            Read translations aloud
          </label>
          <button type="button" className="text-button" onClick={clearConversation} disabled={!messages.length}>
            <TrashIcon width={16} height={16} /> Clear
          </button>
        </div>
      </footer>

      {showing && (
        <ShowOverlay
          message={showing}
          language={findLanguage(showing.to)}
          onSpeak={() => speak(showing.translation, findLanguage(showing.to).speech)}
          onClose={() => setShowing(null)}
        />
      )}
    </div>
  );
}

function LanguageSelect({ id, label, value, onChange }) {
  return (
    <div className="lang-select">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
    </div>
  );
}
