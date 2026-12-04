import LegacyMigration from '../components/LegacyMigration';
import { useState } from 'react';
import { Logo, Snow, Modal, ErrorMessage } from '../components/Common';
export default function Home({
  navigate, onRetryInvitation,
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
    setPassword(''); setConfirmPassword('');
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
      setPassword(''); setConfirmPassword('');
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
    setPassword(''); setConfirmPassword('');
    setDialog('');
    setError('');
  };
  const lastRoom = rooms.find((room) => room.code === lastRoomCode);

  return (
    <main className="home-page">
      <Snow />
      <header className="home-header">
        <Logo onHome={() => navigate('/')} />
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
      <ErrorMessage>{error}</ErrorMessage>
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
            <h2>Invitation unavailable</h2><button className="text-button" onClick={onRetryInvitation}>Retry invitation</button>
            <p className="modal-intro">{invitation.error}</p>
            <button type="button" className="button button-outline" onClick={() => navigate('/')}>Back to home</button>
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
          <ErrorMessage>{error}</ErrorMessage>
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
      {user && !invitation && <LegacyMigration user={user} onComplete={onRefreshRooms} />}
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
          <button type="button" onClick={() => { setError(''); setPassword(''); setConfirmPassword(''); setAuthMode(authMode === 'signup' ? 'login' : 'signup'); }}>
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
