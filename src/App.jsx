import { useCallback, useEffect, useState } from 'react';
import Home from './pages/Home';
import Room from './pages/Room';
import { ErrorMessage } from './components/Common';
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom';
import { request } from './api/client';
import { AuthProvider, useAuth } from './auth/AuthProvider';

function Experience() {
  const { user, status, error: authError, authenticate, logout, retry } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState([]);
  const [roomsAccount, setRoomsAccount] = useState(null);
  const [roomsError, setRoomsError] = useState('');
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [invitation, setInvitation] = useState(null);
  const [member, setMember] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [version, setVersion] = useState(0);
  const [routeVersion, setRouteVersion] = useState(0);
  const routeCode = pathname.match(/^\/room\/([A-Za-z0-9]{6})\/?$/)?.[1]?.toUpperCase();
  const refreshRooms = useCallback(() => { setVersion(value => value + 1); }, []);
  const home = useCallback(message => { if (typeof message === 'string') setNotice(message); navigate('/'); refreshRooms(); }, [navigate, refreshRooms]);
  useEffect(() => {
    const controller = new AbortController();
    setRooms([]); setRoomsError('');
    if (!user) return () => controller.abort();
    setRoomsLoading(true);
    request('/api/rooms/mine', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) { setRooms(data.rooms); setRoomsAccount(user.id); }
    }).catch(error => { if (!controller.signal.aborted) setRoomsError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setRoomsLoading(false); });
    return () => controller.abort();
  }, [user?.id, version, pathname]);
  useEffect(() => {
    const controller = new AbortController();
    setMember(null); setInvitation(routeCode ? { code: routeCode } : null);
    if (!routeCode || status === 'initializing') return () => controller.abort();
    request(`/api/rooms/${routeCode}/preview`, { signal: controller.signal }).then(preview => {
      if (controller.signal.aborted) return;
      setInvitation({ code: routeCode, preview }); setMember(user && preview.isMember ? `${user.id}:${routeCode}` : null);
    }).catch(error => { if (!controller.signal.aborted) setInvitation({ code: routeCode, error: error.message, state: error.status === 404 ? 'invalid' : error.status === 409 ? 'closed' : 'failure' }); });
    return () => controller.abort();
  }, [routeCode, user?.id, status, routeVersion]);
  useEffect(() => {
    const focus = () => { if (document.visibilityState === 'visible') refreshRooms(); };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => { window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); };
  }, [refreshRooms]);
  const join = async code => {
    if (!/^[A-Za-z0-9]{6}$/.test(code)) throw new Error('Enter a six-character room code.');
    if (busy) return;
    setBusy(true);
    try { await request(`/api/rooms/${code}/join`, { method: 'POST' }); navigate(`/room/${code}`); setRouteVersion(value => value + 1); refreshRooms(); }
    finally { setBusy(false); }
  };
  const create = async data => { const result = await request('/api/rooms', { method: 'POST', data }); navigate(`/room/${result.code}`); refreshRooms(); };
  if (status === 'initializing') return <main className="room-loading">Unwrapping your rooms...</main>;
  if (status === 'failure') return <main className="room-loading"><ErrorMessage>{authError}</ErrorMessage><button onClick={retry}>Retry connection</button></main>;
  if (pathname !== '/' && !routeCode) return <main className="room-loading"><p>Invalid invitation URL.</p><button onClick={() => home()}>Back to home</button></main>;
  if (routeCode && user && member === `${user.id}:${routeCode}` && invitation?.code === routeCode) return <Room key={`${user.id}:${routeCode}`} code={routeCode} onHome={home} refreshRooms={refreshRooms} onLogout={logout} />;
  return <Home key={user?.id || 'visitor'} navigate={navigate} user={user} rooms={roomsAccount === user?.id ? rooms : []}
    invitation={routeCode ? (invitation?.code === routeCode ? invitation : { code: routeCode }) : null} busy={busy}
    notice={notice || authError || roomsError || (roomsLoading ? 'Loading your rooms...' : '')}
    onRetryInvitation={() => setRouteVersion(value => value + 1)} onAuth={authenticate} onJoinRoom={join} onCreateRoom={create} onLogout={logout}
    onOpenRoom={code => navigate(`/room/${code}`)} onRefreshRooms={refreshRooms} lastRoomCode={roomsAccount === user?.id ? rooms[0]?.code : null} />;
}
export default function App() {
  return <BrowserRouter><AuthProvider><Experience /></AuthProvider></BrowserRouter>;
}
