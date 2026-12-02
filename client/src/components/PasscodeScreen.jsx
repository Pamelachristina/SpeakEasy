import { useState } from 'react';
import { api, setPasscode } from '../api';

export default function PasscodeScreen({ onUnlocked }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!value.trim()) return;
    setChecking(true);
    setError('');
    try {
      await api.checkPasscode(value.trim());
      setPasscode(value.trim());
      onUnlocked();
    } catch (err) {
      setError(err.status === 401 ? "That passcode didn't work." : err.message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <main className="passcode">
      <img src="/icons/icon.svg" alt="" width="72" height="72" />
      <h1>SpeakEasy</h1>
      <p>Enter your passcode to start. You'll only need to do this once on this phone.</p>
      <form onSubmit={submit}>
        <label htmlFor="passcode" className="visually-hidden">
          Passcode
        </label>
        <input
          id="passcode"
          type="password"
          autoComplete="current-password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Passcode"
          autoFocus
        />
        <button type="submit" className="primary" disabled={checking || !value.trim()}>
          {checking ? 'Checking…' : 'Unlock'}
        </button>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
