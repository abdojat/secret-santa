import { useCallback, useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';

const SESSION_KEY = 'secret-santa-session';
const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

async function request(url, options = {}) {
  const response = await fetch(`${API_URL}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...options.headers
    },
    body: options.data ? JSON.stringify(options.data) : options.body
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Something went wrong. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function getSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function routeTo(path) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function Logo({ small = false }) {
  return (
    <a className={`brand ${small ? 'brand-small' : ''}`} href="/" onClick={(event) => {
      event.preventDefault();
      routeTo('/');
    }} aria-label="Secret Santa home">
      <span className="brand-mark" aria-hidden="true">🎁</span>
      <span>secret<span className="brand-santa">santa</span></span>
    </a>
  );
}

function Snow() {
  return <div className="snow" aria-hidden="true">{Array.from({ length: 14 }, (_, index) =>
    <i key={index} style={{ '--i': index }} />
  )}</div>;
}

function ErrorMessage({ children }) {
  return children ? <p className="error-message" role="alert">{children}</p> : null;
}

function Modal({ title, children, onClose, className = '' }) {
  useEffect(() => {
    const handleKeyDown = (event) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <button className="icon-button modal-close" type="button" aria-label="Close dialog" onClick={onClose}>×</button>
        <h2 id="modal-title">{title}</h2>
        {children}
      </section>
    </div>
  );
}

function Home({ onJoinSession, initialJoinCode = '' }) {
  const [dialog, setDialog] = useState(initialJoinCode ? 'join' : '');
  const [name, setName] = useState('');
  const [roomName, setRoomName] = useState('');
  const [budget, setBudget] = useState('');
  const [roomCode, setRoomCode] = useState(initialJoinCode);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recovery, setRecovery] = useState(null);
  const [pendingSession, setPendingSession] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copyState, setCopyState] = useState('');

  const openDialog = (type) => {
    setError('');
    setDialog(type);
  };
  const closeDialog = () => {
    setDialog('');
    setError('');
  };
  const begin = async (type) => {
    setBusy(true);
    setError('');
    try {
      const result = type === 'create'
        ? await request('/api/rooms', { method: 'POST', data: { name, roomName, budget: budget || null } })
        : await request(`/api/rooms/${encodeURIComponent(roomCode.trim())}/join`, { method: 'POST', data: { name } });
      const session = { code: result.code, token: result.sessionToken, participantId: result.participantId };
      saveSession(session);
      setPendingSession(session);
      setRecovery(result.recoveryCode);
      setDialog('recovery-note');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };
  const recover = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await request('/api/recover', {
        method: 'POST',
        data: { code: roomCode.trim(), recoveryCode }
      });
      const session = { code: result.code, token: result.sessionToken, participantId: result.participantId };
      saveSession(session);
      onJoinSession(session);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };
  const copyRecovery = async () => {
    await navigator.clipboard.writeText(recovery);
    setCopyState('Copied!');
    window.setTimeout(() => setCopyState(''), 1600);
  };
  const finishEntry = () => {
    closeDialog();
    onJoinSession(pendingSession);
  };

  return (
    <main className="home-page">
      <Snow />
      <header className="home-header"><Logo /></header>
      <section className="hero">
        <div className="hero-art" aria-hidden="true">
          <span className="star star-one">✳</span><span className="star star-two">✦</span>
          <span className="hero-tree">🌲</span>
          <span className="hero-gift gift-left">🎁</span>
          <span className="hero-gift gift-right">🎁</span>
          <span className="hero-sparkle sparkle-one">✦</span><span className="hero-sparkle sparkle-two">✧</span>
        </div>
        <p className="eyebrow"><span /> THE MOST WONDERFUL LITTLE TRADITION <span /></p>
        <h1>Give a little<br /><span>holiday magic.</span></h1>
        <p className="hero-copy">Gather your favorite people, draw a name, and make someone’s season a little brighter.</p>
        <div className="home-actions">
          <button className="button button-red button-large" onClick={() => openDialog('create')}>
            <span className="button-icon">＋</span> Create a Room
          </button>
          <button className="button button-outline button-large" onClick={() => openDialog('join')}>
            <span className="button-icon">↗</span> Join a Room
          </button>
        </div>
        <button className="recover-link" onClick={() => openDialog('recover')}>
          Already have a room? <span>Recover my session</span>
        </button>
      </section>
      <footer className="home-footer"><span>MADE FOR MERRY MOMENTS</span><span className="footer-snow">❄ &nbsp; ❄ &nbsp; ❄</span><span>NO ACCOUNTS. JUST MAGIC.</span></footer>

      {dialog === 'create' && <Modal title="Start a little tradition" onClose={closeDialog}>
        <p className="modal-intro">Make a room, invite your people, and let the merry begin.</p>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); begin('create'); }}>
          <label>Your name<input autoFocus maxLength="40" required value={name} onChange={(event) => setName(event.target.value)} placeholder="What should we call you?" /></label>
          <label>Room name<input maxLength="60" required value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="e.g. The Cousins' Christmas" /></label>
          <label>Gift budget <span className="optional">(optional)</span><input maxLength="30" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder="e.g. $25" /></label>
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-red button-full" disabled={busy}>{busy ? 'Making your room…' : 'Create my room'} <span>→</span></button>
        </form>
      </Modal>}

      {dialog === 'join' && <Modal title="Come on in!" onClose={closeDialog}>
        <p className="modal-intro">Grab your invitation code and join the fun.</p>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); begin('join'); }}>
          <label>Your name<input autoFocus maxLength="40" required value={name} onChange={(event) => setName(event.target.value)} placeholder="What should we call you?" /></label>
          <label>Room code<input className="code-input" maxLength="6" required value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase())} placeholder="SANTA6" /></label>
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-green button-full" disabled={busy}>{busy ? 'Joining…' : 'Join the room'} <span>→</span></button>
        </form>
      </Modal>}

      {dialog === 'recover' && <Modal title="Welcome back!" onClose={closeDialog}>
        <p className="modal-intro">Use the private recovery code you saved to return to your room.</p>
        <form className="form-stack" onSubmit={recover}>
          <label>Room code<input autoFocus className="code-input" maxLength="6" required value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase())} placeholder="SANTA6" /></label>
          <label>Private recovery code<input className="recovery-input" required value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} placeholder="Paste your 32-character code" autoComplete="off" /></label>
          <p className="privacy-note">🔒 Your recovery code is private. Anyone with it can access your Secret Santa session.</p>
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-green button-full" disabled={busy}>{busy ? 'Finding your room…' : 'Recover my room'} <span>→</span></button>
        </form>
      </Modal>}

      {dialog === 'recovery-note' && <Modal title="Keep your way back" onClose={finishEntry} className="recovery-modal">
        <p className="modal-intro">Save this private recovery code somewhere safe. It’s the only way to get back in from another device.</p>
        <div className="recovery-code">{recovery?.match(/.{1,4}/g)?.join(' ')}</div>
        <button className="button button-outline button-full copy-button" onClick={copyRecovery}>{copyState || 'Copy recovery code'} <span>▣</span></button>
        <p className="privacy-note">🔒 Keep this code secret. Anyone who has it can access your session.</p>
        <button className="button button-red button-full" onClick={finishEntry}>I’ve saved it — let’s go <span>→</span></button>
      </Modal>}
    </main>
  );
}

function Room({ session, onLeave }) {
  const [room, setRoom] = useState(null);
  const [error, setError] = useState('');
  const [showStart, setShowStart] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const isHost = room?.currentParticipantId === room?.hostId;
  const inviteUrl = useMemo(() => `${window.location.origin}/room/${session.code}`, [session.code]);

  const refresh = useCallback(async () => {
    const data = await request(`/api/rooms/${session.code}`, { token: session.token });
    setRoom(data);
    setError('');
  }, [session]);

  useEffect(() => {
    refresh().catch((loadError) => setError(loadError.message));
    const socket = API_URL
      ? io(API_URL, { auth: { code: session.code, token: session.token } })
      : io({ auth: { code: session.code, token: session.token } });
    socket.on('room:updated', () => refresh().catch((loadError) => setError(loadError.message)));
    socket.on('draw:started', () => refresh().catch((loadError) => setError(loadError.message)));
    socket.on('connect_error', () => setError('Live updates paused. Reconnecting…'));
    socket.on('connect', () => refresh().catch((loadError) => setError(loadError.message)));
    return () => socket.disconnect();
  }, [session, refresh]);

  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1600);
    } catch {
      setError('Could not copy to clipboard. You can select and copy the link instead.');
    }
  };
  const remove = async (participantId) => {
    setBusy(true);
    try {
      await request(`/api/rooms/${session.code}/participants/${participantId}`, {
        method: 'DELETE', token: session.token
      });
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };
  const startDraw = async () => {
    setBusy(true);
    try {
      await request(`/api/rooms/${session.code}/start`, { method: 'POST', token: session.token });
      setShowStart(false);
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
      setShowStart(false);
    } finally {
      setBusy(false);
    }
  };

  if (error && !room) return <main className="room-loading"><Logo /><p className="room-error" role="alert">{error}</p><button className="button button-red" onClick={onLeave}>Back to home</button></main>;
  if (!room) return <main className="room-loading"><Logo /><div className="loading-gift">🎁</div><p>Gathering the merry little details…</p></main>;

  return (
    <main className="room-page">
      <Snow />
      <header className="room-header"><Logo small /><button className="text-button" onClick={onLeave}>← Home</button></header>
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
              <p className="recipient-name">{room.recipientName || 'Your lucky someone'}</p>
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
                  <span className="participant-name">{participant.name}{participant.id === room.currentParticipantId && <small className="you-tag">YOU</small>}</span>
                  {participant.isHost && <span className="host-pill">✦ HOST</span>}
                  {isHost && !participant.isHost && <button className="remove-button" disabled={busy} onClick={() => remove(participant.id)} aria-label={`Remove ${participant.name}`}>×</button>}
                </li>
              ))}
            </ul>
            <div className="participants-foot">
              {isHost ? <>
                <p className="draw-hint">{room.participantCount < 3 ? `Just ${3 - room.participantCount} more ${room.participantCount === 2 ? 'person' : 'people'} needed to begin.` : 'Everyone’s here? Start the draw when you’re ready.'}</p>
                <button className="button button-red button-full draw-button" disabled={room.participantCount < 3 || busy} onClick={() => setShowStart(true)}>
                  Start Secret Santa <span>✦</span>
                </button>
              </> : <p className="draw-hint guest-hint">The host will start the draw once everyone’s here. You can leave this tab open!</p>}
            </div>
          </section>
        )}
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <p className="room-footnote">A little secret, a lot of joy. <span>❄</span></p>
      </div>

      {showStart && <Modal title="Ready to make magic?" onClose={() => setShowStart(false)}>
        <div className="confirm-gift">🎁</div>
        <p className="modal-intro">Starting the draw is permanent. Once it’s done, nobody new can join and names can’t be changed. Everyone will privately see who they’re gifting.</p>
        <div className="confirm-actions"><button className="button button-outline button-full" onClick={() => setShowStart(false)}>Not quite yet</button><button className="button button-red button-full" disabled={busy} onClick={startDraw}>{busy ? 'Making magic…' : 'Yes, start the draw'} <span>→</span></button></div>
      </Modal>}
    </main>
  );
}

export default function App() {
  const [pathname, setPathname] = useState(window.location.pathname);
  const [session, setSession] = useState(null);
  const [checked, setChecked] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const existing = getSession();
    if (!existing) {
      setChecked(true);
      return;
    }
    request(`/api/rooms/${existing.code}`, { token: existing.token }).then(() => {
      setSession(existing);
      if (window.location.pathname === '/') routeTo(`/room/${existing.code}`);
      setChecked(true);
    }).catch((error) => {
      if (error.status === 401) {
        localStorage.removeItem(SESSION_KEY);
        setNotice('Your saved session needs to be recovered with your private recovery code.');
      } else {
        setSession(existing);
        setNotice('Your session is still saved. We could not reach the room just now.');
      }
      setChecked(true);
    });
  }, []);

  const enterRoom = (nextSession) => {
    setSession(nextSession);
    setNotice('');
    routeTo(`/room/${nextSession.code}`);
  };
  const leave = () => {
    localStorage.removeItem(SESSION_KEY);
    setSession(null);
    routeTo('/');
  };

  if (!checked) return <main className="room-loading"><Logo /><div className="loading-gift">🎁</div><p>Unwrapping your room…</p></main>;
  const routeCode = pathname.match(/^\/room\/([A-Za-z0-9]{6})\/?$/)?.[1]?.toUpperCase();
  if (routeCode && session?.code === routeCode) return <Room key={session.code} session={session} onLeave={leave} />;
  if (routeCode) {
    if (session) {
      routeTo(`/room/${session.code}`);
      return <main className="room-loading"><Logo /><p>Returning you to your saved room…</p></main>;
    }
    return <><Home initialJoinCode={routeCode} onJoinSession={enterRoom} />{notice && <div className="notice-toast" role="status">{notice}</div>}</>;
  }
  return <><Home onJoinSession={enterRoom} />{notice && <div className="notice-toast" role="status">{notice}</div>}</>;
}
