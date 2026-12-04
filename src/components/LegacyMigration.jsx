import { useState } from 'react';
import { request } from '../api/client';
import { Modal, ErrorMessage } from './Common';
export default function LegacyMigration({ user, onComplete }) {
  const [legacy, setLegacy] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inspect = async () => {
    setError('');
    try {
      const saved = JSON.parse(localStorage.getItem('secret-santa-session') || 'null');
      if (!/^[A-Za-z0-9]{6}$/.test(saved?.code || '') || typeof saved?.token !== 'string') throw new Error('No valid legacy room credential was found in this browser.');
      setLegacy(saved);
    } catch (error) { setError(error.message); }
  };
  const transfer = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await request(`/api/rooms/${legacy.code}/link-legacy`, { method: 'POST', data: { legacyToken: legacy.token } });
      localStorage.removeItem('secret-santa-session'); setLegacy(null); onComplete();
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  };
  return <div className="legacy-migration"><button className="text-button" onClick={inspect}>Transfer an old browser room</button>
    {!legacy && <ErrorMessage>{error}</ErrorMessage>}
    {legacy && <Modal title="Transfer legacy membership?" onClose={() => { if (!busy) { setLegacy(null); setError(''); } }}>
      <p>Transfer the old membership for room {legacy.code} to {user.displayName} (@{user.username})? Only continue if this original browser credential belongs to you. This preserves the participant and any existing assignment.</p>
      <ErrorMessage>{error}</ErrorMessage><button className="button button-red" disabled={busy} onClick={transfer}>Confirm transfer to @{user.username}</button>
    </Modal>}
  </div>;
}
