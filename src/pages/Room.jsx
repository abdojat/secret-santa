import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { API_URL, request } from '../api/client';
import { Logo, Snow, Modal, ErrorMessage } from '../components/Common';
export default function Room({ code, onHome, refreshRooms, onLogout }) {
  const [room, setRoom] = useState(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const isHost = room?.currentParticipantId === room?.hostId;
  const inviteUrl = useMemo(() => `${window.location.origin}/room/${code}`, [code]);

  const alive = useRef(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const data = await request(`/api/rooms/${code}`);
      if (alive.current && id === sequence.current) {
        setRoom(previous => !previous || data.revision >= previous.revision ? data : previous);
        setError('');
      }
    } catch (error) {
      if (!alive.current || id !== sequence.current) return;
      if ([401, 403, 404].includes(error.status)) {
        setRoom(null);
        if (error.status !== 401) onHome(error.status === 404 ? 'This room was deleted.' : 'Your room membership was revoked.');
      }
      setError(error.message);
    }
  }, [code, onHome]);
  useEffect(() => {
    alive.current = true;
    refresh();
    let reconnectTimer;
    const socket = io(API_URL || window.location.origin, { withCredentials: true, auth: { code } });
    const revoked = () => { setRoom(null); onHome('Your room membership was revoked.'); };
    socket.on('room:updated', refresh);
    socket.on('room:deleted', () => { setRoom(null); onHome('This room was deleted.'); });
    socket.on('room:membership-revoked', revoked);
    socket.on('session:revoked', () => window.dispatchEvent(new Event('session-invalid')));
    socket.on('connect_error', () => { setError('Live updates paused. Reconnecting...'); refresh(); });
    socket.on('connect', refresh);
    socket.on('disconnect', reason => {
      refresh();
      if (reason === 'io server disconnect') reconnectTimer = setTimeout(() => { if (alive.current) socket.connect(); }, 3000);
    });
    const visible = () => { if (document.visibilityState === 'visible') { refresh(); if (!socket.connected) socket.connect(); } };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => { alive.current = false; clearTimeout(reconnectTimer); ++sequence.current; socket.removeAllListeners(); socket.disconnect(); window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
  }, [code, onHome, refresh]);

  const copyTimer = useRef();
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(''), 1600);
    } catch {
      setError('Could not copy to clipboard. You can select and copy the link instead.');
    }
  };
  const runAction = async (action, success) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      await refresh();
      await refreshRooms();
      if (success) onHome();
      else setConfirm('');
    } catch (requestError) {
      setError(requestError.message);
      setConfirm('');
    } finally {
      setBusy(false);
    }
  };
  const startDraw = () => runAction(
    () => request(`/api/rooms/${code}/start`, { method: 'POST' }),
    false
  );

  if (error && !room) return <main className="room-loading"><Logo onHome={onHome} /><p className="room-error" role="alert">{error}</p><button className="button button-red" onClick={() => onHome()}>Back to home</button></main>;
  if (!room) return <main className="room-loading"><Logo onHome={onHome} /><div className="loading-gift">🎁</div><p>Gathering the merry little details…</p></main>;

  return (
    <main className="room-page">
      <Snow />
      <header className="room-header"><Logo small onHome={onHome} /><button className="text-button" onClick={() => onHome()}>← Back to Home</button><button className="text-button" onClick={() => onLogout().catch(error => setError(error.message))}>Log out</button></header>
      <div className="room-content">
        <div className="room-topline"><span className="live-dot" /> YOUR SECRET SANTA ROOM</div>
        <h1 className="room-title">{room.name}</h1>
        <section className="invite-card">
          <div className="room-code-block"><span className="detail-label">ROOM CODE</span><div className="room-code">{room.code}<button className="icon-button" aria-label="Copy room code" onClick={() => copy(room.code, 'Code copied!')}>▣</button></div></div>
          <div className="invite-divider" />
          <div className="invite-link-block"><span className="detail-label">INVITE YOUR PEOPLE</span><button className="invite-link" onClick={() => copy(inviteUrl, 'Link copied!')}>{inviteUrl}<span>{copied || 'Copy link'}</span></button></div>
          {room.budget && <div className="budget-tag"><span>✦</span> Gift budget: <b>{room.budget}</b></div>}
        </section>

        {room.drawStarted ? (
          <section className="reveal-card">
            {!revealed ? <>
              <p className="reveal-kicker">THE DRAW IS COMPLETE</p>
              <h2>Your Secret Santa<br />is ready!</h2>
              <p className="reveal-copy">Your surprise is tucked inside. Click the present when you’re ready.</p>
              <button className="present-button" aria-label="Open your Secret Santa present" onClick={() => setRevealed(true)}>
                <span className="present-sparkle sparkle-a">✦</span><span className="present-emoji">🎁</span><span className="present-sparkle sparkle-b">✧</span>
              </button>
              <span className="present-hint">TAP TO OPEN</span>
            </> : <>
              <div className="confetti" aria-hidden="true">{Array.from({ length: 22 }, (_, i) => <i key={i} style={{ '--i': i }} />)}</div>
              <p className="reveal-kicker">A LITTLE HOLIDAY MAGIC</p>
              <h2 className="reveal-recipient-label">You are the Secret Santa for…</h2>
              <p className="recipient-name">{room.recipientName || room.assignmentError}</p><p>{room.recipientUsername ? `@${room.recipientUsername}` : room.recipientIdentifier}</p>
              <p className="reveal-copy">Let the thoughtful plotting begin. Shhh… it’s a secret!</p>
              <button className="button button-outline hide-button" onClick={() => setRevealed(false)}>Hide recipient <span>↗</span></button>
            </>}
          </section>
        ) : (
          <section className="participants-card">
            <div className="participants-heading">
              <div><p className="detail-label">THE GIFT-GIVERS</p><h2>Who's in?</h2></div>
              <span className="participant-count">{room.participantCount} <small>{room.participantCount === 1 ? 'person' : 'people'}</small></span>
            </div>
            <ul className="participant-list">
              {room.participants.map((participant, index) => (
                <li key={participant.id}>
                  <span className={`avatar avatar-${index % 5}`}>{participant.name.slice(0, 1).toUpperCase()}</span>
                  <span className="participant-name">{participant.name}<small className="participant-username">@{participant.username || "legacy"}</small>{participant.id === room.currentParticipantId && <small className="you-tag">YOU</small>}</span>
                  {participant.isHost && <span className="host-pill">✦ HOST</span>}
                  {isHost && !participant.isHost && <button className="remove-button" disabled={busy} onClick={() => setConfirm(participant)} aria-label={`Remove ${participant.name}`}>×</button>}
                </li>
              ))}
            </ul>
            <div className="participants-foot">
              {isHost ? <>
                <p className="draw-hint">{room.participantCount < 3 ? `Just ${3 - room.participantCount} more ${room.participantCount === 2 ? 'person' : 'people'} needed to begin.` : 'Everyone’s here? Start the draw when you’re ready.'}</p>
                <button className="button button-red button-full draw-button" disabled={room.participantCount < 3 || busy} onClick={() => setConfirm('start')}>
                  Start Secret Santa <span>✦</span>
                </button>
              </> : <p className="draw-hint guest-hint">The host will start the draw once everyone’s here. You can leave this tab open!</p>}
            </div>
          </section>
        )}
        {room.legacyParticipantCount > 0 && <p className="draw-hint">{room.legacyParticipantCount} old memberships need an explicit account transfer using their original browser credentials. Existing records and assignments are preserved.</p>}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <div className="room-actions">
          {isHost
            ? <button className="button button-danger" onClick={() => setConfirm('delete')}>Delete Room</button>
            : <button className="button button-danger" disabled={room.drawStarted} onClick={() => setConfirm('leave')}>Leave Room</button>}
          {room.drawStarted && !isHost && <p className="draw-hint">Leaving is disabled after the draw starts because it would invalidate the assignments.</p>}
        </div>
        <p className="room-footnote">A little secret, a lot of joy. <span>❄</span></p>
      </div>

      {confirm && typeof confirm === 'object' && <Modal title="Remove participant?" onClose={() => setConfirm('')}>
        <p>Remove {confirm.name} (@{confirm.username}) from this room?</p>
        <button className="button button-danger" disabled={busy} onClick={() => runAction(() => request(`/api/rooms/${code}/participants/${confirm.id}`, { method: 'DELETE' }))}>Remove participant</button>
      </Modal>}
      {confirm === 'start'  && <Modal title="Ready to make magic?" onClose={() => setConfirm('')}>
        <div className="confirm-gift">🎁</div>
        <p className="modal-intro">Starting the draw is permanent. Once it’s done, nobody new can join and names can’t be changed. Everyone will privately see who they’re gifting.</p>
        <div className="confirm-actions"><button className="button button-outline button-full" onClick={() => setConfirm('')}>Not quite yet</button><button className="button button-red button-full" disabled={busy} onClick={startDraw}>{busy ? 'Making magic…' : 'Yes, start the draw'} <span>→</span></button></div>
      </Modal>}
      {confirm === 'leave' && <Modal title="Leave this room?" onClose={() => setConfirm('')}>
        <p className="modal-intro">You’ll be removed from this room and it will disappear from My Rooms. You can rejoin before the draw starts.</p>
        <div className="confirm-actions"><button className="button button-outline button-full" onClick={() => setConfirm('')}>Stay in room</button><button className="button button-danger button-full" disabled={busy} onClick={() => runAction(() => request(`/api/rooms/${code}/leave`, { method: 'POST' }), true)}>{busy ? 'Leaving…' : 'Leave Room'}</button></div>
      </Modal>}
      {confirm === 'delete' && <Modal title="Permanently delete this room?" onClose={() => setConfirm('')}>
        <p className="modal-intro">This will permanently delete the room, all participant memberships, and every Secret Santa assignment. This action cannot be undone. Your account will not be deleted.</p>
        <div className="confirm-actions"><button className="button button-outline button-full" onClick={() => setConfirm('')}>Keep room</button><button className="button button-danger button-full" disabled={busy} onClick={() => runAction(() => request(`/api/rooms/${code}`, { method: 'DELETE' }), true)}>{busy ? 'Deleting…' : 'Delete Room'}</button></div>
      </Modal>}
    </main>
  );
}
