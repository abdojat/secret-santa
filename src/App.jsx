import { useCallback, useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';

const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const LAST_ROOM_KEY = 'secret-santa-last-room';
let csrfToken = '';

async function ensureCsrf() {
  const response = await fetch(`${API_URL}/api/auth/csrf`, { credentials: 'include' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.csrfToken) throw new Error('Could not verify this browser session. Refresh and try again.');
  csrfToken = data.csrfToken;
}

async function request(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !csrfToken) await ensureCsrf();
  const response = await fetch(`${API_URL}${url}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(!['GET', 'HEAD', 'OPTIONS'].includes(method) ? { 'X-CSRF-Token': csrfToken } : {}),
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

function routeTo(path) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function Logo({ small = false, onHome }) {
  return (
    <a className={`brand ${small ? 'brand-small' : ''}`} href="/" onClick={(event) => {
      event.preventDefault();
      onHome();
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

function Home({
  user, rooms, invitation, busy, notice, onAuth, onJoinRoom, onCreateRoom, onLogout, onOpenRoom, onRefreshRooms, lastRoomCode
}) {
  const [dialog, setDialog] = useState('');
  const [authMode, setAuthMode] = useState('login');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [roomName, setRoomName] = useState('');
  const [budget, setBudget] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const openAuth = (mode) => {
    setError('');
    setAuthMode(mode);
    setDialog('auth');
  };
  const submitAuth = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onAuth(authMode, { displayName, username, password, confirmPassword });
      setDialog('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };
  const create = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onCreateRoom({ roomName, budget: budget || null });
      setDialog('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };
  const join = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onJoinRoom(roomCode.trim().toUpperCase());
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setSaving(false);
    }
  };
  const closeDialog = () => {
    setDialog('');
    setError('');
  };
  const lastRoom = rooms.find((room) => room.code === lastRoomCode);

  return (
    <main className="home-page">
      <Snow />
      <header className="home-header">
        <Logo onHome={() => routeTo('/')} />
        {user && <div className="account-menu">
          <span className="account-label">{user.displayName}<small>@{user.username}</small></span>
          <button type="button" className="text-button" onClick={async () => {
            setError('');
            try {
              await onLogout();
            } catch (requestError) {
              setError(requestError.message);
            }
          }}>Log out</button>
        </div>}
      </header>
      {notice && <div className="notice-toast" role="status">{notice}</div>}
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
        <p className="hero-copy">{user
          ? `Welcome, ${user.displayName}! Gather your favorite people and make someone’s season brighter.`
          : 'Gather your favorite people, draw a name, and make someone’s season a little brighter.'}</p>

        {invitation && <section className="invitation-card" aria-live="polite">
          <p className="detail-label">YOU’RE INVITED</p>
          {invitation.error ? <>
            <h2>Invitation unavailable</h2>
            <p className="modal-intro">{invitation.error}</p>
            <button type="button" className="button button-outline" onClick={() => routeTo('/')}>Back to home</button>
          </> : invitation.preview ? <>
            <h2>{invitation.preview.name}</h2>
            <p className="modal-intro">Room code: <b>{invitation.preview.code}</b></p>
            {user
              ? <button type="button" className="button button-green" disabled={busy} onClick={async () => {
                setError('');
                try {
                  await onJoinRoom(invitation.preview.code);
                } catch (requestError) {
                  setError(requestError.message);
                }
              }}>
                {busy ? 'Joining…' : 'Join Room'} <span>→</span>
              </button>
              : <div className="home-actions">
                <button type="button" className="button button-red" onClick={() => openAuth('login')}>Log in to join</button>
                <button type="button" className="button button-outline" onClick={() => openAuth('signup')}>Sign up</button>
              </div>}
          </> : <p className="modal-intro">Checking your invitation…</p>}
        </section>}

        {user && !invitation && <div className="home-actions">
          <button className="button button-red button-large" onClick={() => setDialog('create')}>
            <span className="button-icon">＋</span> Create a Room
          </button>
          <button className="button button-outline button-large" onClick={() => {
            setRoomCode('');
            setDialog('join');
          }}>
            <span className="button-icon">↗</span> Join a Room
          </button>
        </div>}
        {!user && !invitation && <div className="home-actions">
          <button className="button button-red button-large" onClick={() => openAuth('login')}>Log in</button>
          <button className="button button-outline button-large" onClick={() => openAuth('signup')}>Sign up</button>
        </div>}
      </section>

      {user && !invitation && <section className="my-rooms">
        <div className="section-heading">
          <div><p className="detail-label">YOUR HOLIDAY GATHERINGS</p><h2>My Rooms</h2></div>
          <button type="button" className="text-button" onClick={onRefreshRooms}>Refresh</button>
        </div>
        {lastRoom && <button className="continue-room" onClick={() => onOpenRoom(lastRoom.code)}>Continue: {lastRoom.name} <span>→</span></button>}
        {rooms.length ? <div className="room-grid">{rooms.map((room) => <article className="my-room-card" key={room.code}>
          <div className="my-room-heading"><h3>{room.name}</h3><span className="room-code">{room.code}</span></div>
          <p>{room.participantCount} {room.participantCount === 1 ? 'participant' : 'participants'} · {room.isHost ? 'Host' : 'Member'}</p>
          <p className="room-status">{room.drawStarted ? '🎁 Draw started' : '❄ Draw not started'}</p>
          <button className="button button-green button-full" onClick={() => onOpenRoom(room.code)}>Open Room <span>→</span></button>
        </article>)}</div> : <p className="empty-rooms">Your rooms will appear here. Create a room or join with an invitation code.</p>}
      </section>}
      <footer className="home-footer"><span>MADE FOR MERRY MOMENTS</span><span className="footer-snow">❄ &nbsp; ❄ &nbsp; ❄</span><span>{user ? 'SHARE THE HOLIDAY MAGIC' : 'A LITTLE MAGIC STARTS HERE'}</span></footer>

      {dialog === 'auth' && <Modal title={authMode === 'signup' ? 'Create your account' : 'Welcome back!'} onClose={closeDialog}>
        <p className="modal-intro">{authMode === 'signup'
          ? 'Create an account to keep all your Secret Santa rooms together.'
          : 'Log in to pick up right where the holiday magic left off.'}</p>
        <form className="form-stack" onSubmit={submitAuth}>
          {authMode === 'signup' && <label>Display name<input autoFocus maxLength="40" required value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" placeholder="What should we call you?" /></label>}
          <label>Username<input autoFocus={authMode === 'login'} maxLength="24" required value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" placeholder="Your username" /></label>
          <label>Password<input type="password" minLength="8" maxLength="128" required value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} placeholder="At least 8 characters" /></label>
          {authMode === 'signup' && <label>Confirm password<input type="password" minLength="8" maxLength="128" required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" placeholder="Enter your password again" /></label>}
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-red button-full" disabled={saving}>{saving ? 'Please wait…' : authMode === 'signup' ? 'Create account' : 'Log in'} <span>→</span></button>
        </form>
        <p className="auth-switch">{authMode === 'signup' ? 'Already have an account?' : 'New to Secret Santa?'}{' '}
          <button type="button" onClick={() => { setError(''); setAuthMode(authMode === 'signup' ? 'login' : 'signup'); }}>
            {authMode === 'signup' ? 'Log in' : 'Sign up'}
          </button>
        </p>
      </Modal>}
      {dialog === 'create' && <Modal title="Start a little tradition" onClose={closeDialog}>
        <p className="modal-intro">We’ll use your account name as the host. Invite your people and let the merry begin.</p>
        <form className="form-stack" onSubmit={create}>
          <label>Room name<input autoFocus maxLength="60" required value={roomName} onChange={(event) => setRoomName(event.target.value)} placeholder="e.g. The Cousins' Christmas" /></label>
          <label>Gift budget <span className="optional">(optional)</span><input maxLength="30" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder="e.g. $25" /></label>
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-red button-full" disabled={saving}>{saving ? 'Making your room…' : 'Create my room'} <span>→</span></button>
        </form>
      </Modal>}
      {dialog === 'join' && <Modal title="Come on in!" onClose={closeDialog}>
        <p className="modal-intro">Enter your invitation code. We’ll use your account name for the participant list.</p>
        <form className="form-stack" onSubmit={join}>
          <label>Room code<input autoFocus className="code-input" maxLength="6" required value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase())} placeholder="SANTA6" /></label>
          <ErrorMessage>{error}</ErrorMessage>
          <button className="button button-green button-full" disabled={saving}>{saving ? 'Joining…' : 'Join the room'} <span>→</span></button>
        </form>
      </Modal>}
    </main>
  );
}

function Room({ code, onHome, refreshRooms }) {
  const [room, setRoom] = useState(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const isHost = room?.currentParticipantId === room?.hostId;
  const inviteUrl = useMemo(() => `${window.location.origin}/room/${code}`, [code]);

  const refresh = useCallback(async () => {
    const data = await request(`/api/rooms/${code}`);
    setRoom(data);
    setError('');
  }, [code]);

  useEffect(() => {
    let active = true;
    refresh().catch((loadError) => { if (active) setError(loadError.message); });
    const socket = io(API_URL || window.location.origin, {
      withCredentials: true,
      auth: { code }
    });
    socket.on('room:updated', () => refresh().catch((loadError) => setError(loadError.message)));
    socket.on('draw:started', () => refresh().catch((loadError) => setError(loadError.message)));
    socket.on('room:deleted', () => onHome());
    socket.on('connect_error', () => setError('Live updates paused. Reconnecting…'));
    socket.on('connect', () => refresh().catch((loadError) => setError(loadError.message)));
    return () => {
      active = false;
      socket.disconnect();
    };
  }, [code, onHome, refresh]);

  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1600);
    } catch {
      setError('Could not copy to clipboard. You can select and copy the link instead.');
    }
  };
  const runAction = async (action, success) => {
    setBusy(true);
    try {
      await action();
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

  if (error && !room) return <main className="room-loading"><Logo onHome={onHome} /><p className="room-error" role="alert">{error}</p><button className="button button-red" onClick={onHome}>Back to home</button></main>;
  if (!room) return <main className="room-loading"><Logo onHome={onHome} /><div className="loading-gift">🎁</div><p>Gathering the merry little details…</p></main>;

  return (
    <main className="room-page">
      <Snow />
      <header className="room-header"><Logo small onHome={onHome} /><button className="text-button" onClick={onHome}>← Back to Home</button></header>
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
                  {isHost && !participant.isHost && <button className="remove-button" disabled={busy} onClick={() => runAction(() => request(`/api/rooms/${code}/participants/${participant.id}`, { method: 'DELETE' }))} aria-label={`Remove ${participant.name}`}>×</button>}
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
        {error && <ErrorMessage>{error}</ErrorMessage>}
        <div className="room-actions">
          {isHost
            ? <button className="button button-danger" onClick={() => setConfirm('delete')}>Delete Room</button>
            : <button className="button button-danger" disabled={room.drawStarted} onClick={() => setConfirm('leave')}>Leave Room</button>}
          {room.drawStarted && !isHost && <p className="draw-hint">Leaving is disabled after the draw starts because it would invalidate the assignments.</p>}
        </div>
        <p className="room-footnote">A little secret, a lot of joy. <span>❄</span></p>
      </div>

      {confirm === 'start' && <Modal title="Ready to make magic?" onClose={() => setConfirm('')}>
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

export default function App() {
  const [pathname, setPathname] = useState(window.location.pathname);
  const [user, setUser] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState(null);
  const [activeRoomCode, setActiveRoomCode] = useState('');
  const [lastRoomCode, setLastRoomCode] = useState(localStorage.getItem(LAST_ROOM_KEY) || '');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
      setActiveRoomCode('');
      setInvitation(null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshRooms = useCallback(async () => {
    if (!user) {
      setRooms([]);
      return;
    }
    const result = await request('/api/rooms/mine');
    setRooms(result.rooms);
  }, [user]);

  const resolveInvitation = useCallback(async (code, currentUser) => {
    if (!code) return;
    setInvitation({ code });
    if (currentUser) {
      try {
        await request(`/api/rooms/${code}`);
        setActiveRoomCode(code);
        localStorage.setItem(LAST_ROOM_KEY, code);
        setLastRoomCode(code);
        return;
      } catch (error) {
        if (error.status !== 403) {
          setInvitation({ code, error: error.message });
          return;
        }
      }
    }
    try {
      const preview = await request(`/api/rooms/${code}/preview`);
      setInvitation({ code, preview });
    } catch (error) {
      setInvitation({ code, error: error.message });
    }
  }, []);

  const linkLegacySession = async () => {
    let legacy;
    try {
      legacy = JSON.parse(localStorage.getItem('secret-santa-session') || 'null');
    } catch (error) {
      console.error('Could not read the saved legacy room session:', error);
      setNotice('A previous room session could not be read. You can still use your account to join rooms.');
      return;
    }
    if (!legacy?.code || !legacy?.token) return;
    try {
      await request(`/api/rooms/${encodeURIComponent(legacy.code)}/link-legacy`, {
        method: 'POST', data: { legacyToken: legacy.token }
      });
      localStorage.removeItem('secret-santa-session');
    } catch (error) {
      setNotice(`Could not link the previous room session: ${error.message}`);
    }
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await ensureCsrf();
        const account = await request('/api/auth/me');
        if (!alive) return;
        setUser(account.user);
        if (account.user) {
          await linkLegacySession();
        }
      } catch {
        if (alive) setUser(null);
      } finally {
        if (alive) setChecked(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  const routeCode = pathname.match(/^\/room\/([A-Za-z0-9]{6})\/?$/)?.[1]?.toUpperCase();
  useEffect(() => {
    if (!checked) return;
    setActiveRoomCode('');
    if (routeCode) {
      resolveInvitation(routeCode, user);
    } else {
      setInvitation(null);
    }
  }, [checked, routeCode, user, resolveInvitation]);

  useEffect(() => {
    if (user && checked && !routeCode) refreshRooms().catch(() => {});
  }, [user, checked, routeCode, refreshRooms]);

  const navigateHome = useCallback(() => {
    setActiveRoomCode('');
    setInvitation(null);
    routeTo('/');
  }, []);
  const authenticate = async (mode, fields) => {
    const result = await request(`/api/auth/${mode}`, {
      method: 'POST',
      data: mode === 'signup'
        ? fields
        : { username: fields.username, password: fields.password }
    });
    setUser(result.user);
    await linkLegacySession();
    if (routeCode) await resolveInvitation(routeCode, result.user);
    else await refreshRooms();
  };
  const logout = async () => {
    await request('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setRooms([]);
    setActiveRoomCode('');
    navigateHome();
  };
  const openRoom = useCallback((code) => {
    localStorage.setItem(LAST_ROOM_KEY, code);
    setLastRoomCode(code);
    setInvitation(null);
    setActiveRoomCode(code);
    if (window.location.pathname !== `/room/${code}`) routeTo(`/room/${code}`);
  }, []);
  const joinRoom = async (code) => {
    setBusy(true);
    try {
      await request(`/api/rooms/${code}/join`, { method: 'POST' });
      await refreshRooms();
      openRoom(code);
    } finally {
      setBusy(false);
    }
  };
  const createRoom = async (data) => {
    const result = await request('/api/rooms', { method: 'POST', data });
    await refreshRooms();
    openRoom(result.code);
  };

  if (!checked) return <main className="room-loading"><Logo onHome={navigateHome} /><div className="loading-gift">🎁</div><p>Unwrapping your rooms…</p></main>;
  if (routeCode && activeRoomCode === routeCode) {
    return <Room key={routeCode} code={routeCode} onHome={navigateHome} refreshRooms={refreshRooms} />;
  }
  return <Home
    user={user}
    rooms={rooms}
    invitation={routeCode ? invitation : null}
    busy={busy}
    notice={notice}
    onAuth={authenticate}
    onJoinRoom={joinRoom}
    onCreateRoom={createRoom}
    onLogout={logout}
    onOpenRoom={openRoom}
    onRefreshRooms={refreshRooms}
    lastRoomCode={lastRoomCode}
  />;
}
