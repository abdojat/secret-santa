import { CURRENT_HASH, passwordHash, verifyPassword } from './services/password.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { createAssignments } from './draw.js';
import { Assignment, isDuplicateKeyError, legacyParticipantIndexes, Participant, Room, Session, User } from './database.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NAME_MAX = 40;
const ROOM_MAX = 60;
const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,24}$/;
const SESSION_DAYS = 30;
const SESSION_COOKIE = 'secret_santa_session';

const cleanName = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const makeCode = () => Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const makeSecret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

function hash(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function equalText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return ['', ''];
    const key = part.slice(0, separator).trim();
    try {
      return [key, decodeURIComponent(part.slice(separator + 1).trim())];
    } catch {
      return [key, ''];
    }
  }).filter(([key]) => key));
}

function cookie(name, value, { secure, httpOnly = true, maxAge } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;
}

function failure(res, status, message, code = ({400:'INVALID_REQUEST',401:'SESSION_INVALID',403:'FORBIDDEN',404:'NOT_FOUND',409:'CONFLICT',413:'PAYLOAD_TOO_LARGE',429:'RATE_LIMITED',503:'UNAVAILABLE'})[status] || 'INTERNAL_ERROR') {
  return res.status(status).json({ error: message, code });
}

function validDisplayName(value) {
  const name = cleanName(value);
  return name.length >= 1 && name.length <= NAME_MAX ? name : null;
}

function publicUser(user) {
  return {
    id: user._id.toString(),
    displayName: user.displayName,
    username: user.username
  };
}

async function findRoom(code) {
  return /^[A-Za-z0-9]{6}$/.test(String(code || '')) ? Room.findOne({ code: String(code).toUpperCase() }) : null;
}

async function inTransaction(operation) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await operation(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function roomUpdate(room) {
  if (!room) return null;
  const participants = await Participant.find({ roomId: room._id, userId: { $ne: null } })
    .sort({ createdAt: 1 })
    .select('_id name isHost userId').populate('userId', 'username')
    .lean();
  const host = participants.find((entry) => entry.isHost);
  return {
    code: room.code,
    revision: room.revision,
    name: room.name,
    budget: room.budget,
    drawStarted: Boolean(room.drawStartedAt),
    hostId: host?._id.toString() ?? null,
    participants: participants.map((entry) => ({
      id: entry._id.toString(),
      name: entry.name,
      username: entry.userId?.username || null,
      isHost: entry.isHost
    })),
    participantCount: participants.length
  };
}

export function createApplication({ clientUrl, sessionSecret, production = process.env.NODE_ENV === 'production' } = {}) {
  if (!clientUrl || !sessionSecret) {
    throw new Error('CLIENT_URL and SESSION_SECRET must be provided to create the application.');
  }
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', production ? 1 : false);
  app.use(cors({ origin: clientUrl, credentials: true }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" });
    if (production) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  const server = http.createServer(app);
  const io = new Server(server, {
    serveClient: false,
    maxHttpBufferSize: 16384,
    allowRequest: (req, callback) => callback(null, !req.headers.origin || req.headers.origin === clientUrl),
    cors: { origin: clientUrl, credentials: true }
  });
  io.engine.use((req, _res, next) => {
    if (req.headers.origin && req.headers.origin !== clientUrl) return next(new Error('Origin rejected.'));
    next();
  });
  const cookieSecure = production;
  const sessionDurationMs = SESSION_DAYS * 24 * 60 * 60 * 1000;

  const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { code: 'RATE_LIMITED', error: 'Too many attempts. Please wait a little before trying again.' }
  });
  const signupLimit = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { code: 'RATE_LIMITED', error: 'Too many sign-up attempts. Please wait before trying again.' }
  });
  const roomLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { code: 'RATE_LIMITED', error: 'Too many room requests. Please wait a little before trying again.' }
  });

  const getAuth = async (request) => {
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (!token || token.length < 32 || token.length > 128) return null;
    const session = await Session.findOne({
      tokenHash: hash(token, sessionSecret),
      expiresAt: { $gt: new Date() }
    });
    if (!session) return null;
    const user = await User.findById(session.userId);
    if (!user) return null;
    return { user, session, token };
  };
  const requireAuth = async (req, res, next) => {
    try {
      req.auth = await getAuth(req);
      if (!req.auth) return failure(res, 401, 'Please log in to continue.');
      return next();
    } catch (error) {
      return next(error);
    }
  };
  // Signed, time-limited, session-bound tokens need no racing cookie initialization.
  const csrfFor = (req, sessionToken) => {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const binding = sessionToken || parseCookies(req.headers.cookie)[SESSION_COOKIE] || 'anonymous';
    return `${timestamp}.${hash(`csrf:${binding}:${timestamp}`, sessionSecret)}`;
  };
  const requireCsrf = (req, res, next) => {
    const csrf = req.get('x-csrf-token') || '';
    const [timestamp, signature] = csrf.split('.');
    const age = Date.now() / 1000 - Number(timestamp);
    const binding = parseCookies(req.headers.cookie)[SESSION_COOKIE] || 'anonymous';
    if ((req.get('origin') && req.get('origin') !== clientUrl) || !/^\d{10}$/.test(timestamp || '') || age < -30 || age > 3600 ||
        !equalText(signature, hash(`csrf:${binding}:${timestamp}`, sessionSecret))) {
      return failure(res, 403, 'This request could not be verified. Please try again.', 'CSRF_INVALID');
    }
    return next();
  };
  const requireRoomMember = async (req, res, next) => {
    try {
      const room = await findRoom(req.params.code);
      if (!room) return failure(res, 404, 'We could not find that room.');
      const participant = await Participant.findOne({ roomId: room._id, userId: req.auth.user._id });
      if (!participant) return failure(res, 403, 'You are not a member of this room.');
      req.room = room;
      req.participant = participant;
      return next();
    } catch (error) {
      return next(error);
    }
  };
  const authorizeMutation = async (req, session, memberRequired = true) => {
    const validSession = await Session.exists({ _id: req.auth.session._id, userId: req.auth.user._id,
      expiresAt: { $gt: new Date() } }).session(session);
    if (!validSession) throw Object.assign(new Error('Please log in again.'), { status: 401 });
    const room = await Room.findById(req.room?._id).session(session);
    if (!room) throw Object.assign(new Error('This room was deleted.'), { status: 404 });
    if (memberRequired && !await Participant.exists({ _id: req.participant._id,
      roomId: room._id, userId: req.auth.user._id }).session(session)) {
      throw Object.assign(new Error('Your membership was revoked.'), { status: 403 });
    }
    return room;
  };
  const emit = (target, event, payload) => {
    try { target.emit(event, payload); } catch { console.warn('Realtime notification unavailable.'); }
  };
  const disconnectSessionSockets = (sessionId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.sessionId === sessionId.toString()) { emit(socket, 'session:revoked'); socket.disconnect(true); }
    }
  };
  const disconnectRoomMember = (roomCode, userId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.roomCode === roomCode && socket.data.userId === userId.toString()) {
        emit(socket, 'room:membership-revoked', { code: roomCode });
        socket.disconnect(true);
      }
    }
  };

  const previewLimit = rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { code: 'RATE_LIMITED', error: 'Too many requests. Please wait a moment.' } });
  const notify = async (code) => {
    // Notifications are best effort after commit. Clients always revalidate on reconnect/focus.
    try {
      const state = await roomUpdate(await findRoom(code));
      if (state) io.to(code).emit('room:updated', state);
    } catch { console.warn('Room notification unavailable.'); }
  };
  const issueSession = async (req, userId, transaction) => {
    const previousToken = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const old = previousToken ? await Session.findOneAndDelete({ tokenHash: hash(previousToken, sessionSecret) }, { session: transaction }) : null;
    const token = makeSecret();
    const expiresAt = new Date(Date.now() + sessionDurationMs);
    const [session] = await Session.create([{ userId, tokenHash: hash(token, sessionSecret), expiresAt }], { session: transaction });
    return { token, expiresAt, session, old };
  };
  app.get('/api/health', async (_req, res) => {
    try {
      if (mongoose.connection.readyState !== 1) return res.status(503).json({ ok: false });
      await mongoose.connection.db.admin().ping({ timeoutMS: 2000 });
      return res.json({ ok: true });
    } catch { return res.status(503).json({ ok: false }); }
  });
  app.get('/api/auth/csrf', (req, res) => res.json({ csrfToken: csrfFor(req) }));

  app.post('/api/auth/signup', requireCsrf, signupLimit, async (req, res) => {
    const displayName = validDisplayName(req.body?.displayName);
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = req.body?.password;
    const confirmPassword = req.body?.confirmPassword;
    if (!displayName) return failure(res, 400, 'Enter a display name between 1 and 40 characters.');
    if (!USERNAME_PATTERN.test(username)) return failure(res, 400, 'Username must be 3–24 letters, numbers, or underscores.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return failure(res, 400, 'Password must be between 8 and 128 characters.');
    }
    if (confirmPassword !== password) return failure(res, 400, 'Passwords do not match.');
    try {
      const encodedPassword = await passwordHash(password);
      const { user, browser } = await inTransaction(async transaction => {
        const [user] = await User.create([{ displayName, username, normalizedUsername: username.toLowerCase(),
          passwordHash: encodedPassword }], { session: transaction });
        const browser = await issueSession(req, user._id, transaction);
        return { user, browser };
      });
      const { token, expiresAt, old } = browser;
      if (old) disconnectSessionSockets(old._id);
      res.append('Set-Cookie', cookie(SESSION_COOKIE, token, {
        secure: cookieSecure,
        maxAge: SESSION_DAYS * 24 * 60 * 60
      }));
      return res.status(201).json({ user: publicUser(user), expiresAt, csrfToken: csrfFor(req, token) });
    } catch (error) {
      if (isDuplicateKeyError(error)) return failure(res, 409, 'That username is already taken.');
      throw error;
    }
  });

  app.post('/api/auth/login', requireCsrf, loginLimit, async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || password.length > 128) return failure(res, 401, 'The username or password is incorrect.', 'INVALID_CREDENTIALS');
    const user = USERNAME_PATTERN.test(username)
      ? await User.findOne({ normalizedUsername: username })
      : null;
    const valid = user
      ? await verifyPassword(password, user.passwordHash)
      : await verifyPassword(password || 'invalid-password', `${CURRENT_HASH}AAAAAAAAAAAAAAAAAAAAAA$${'A'.repeat(86)}`);
    if (!user || !valid) return failure(res, 401, 'The username or password is incorrect.', 'INVALID_CREDENTIALS');

    if (!user.passwordHash.startsWith(CURRENT_HASH)) {
      user.passwordHash = await passwordHash(password);
      await user.save();
    }
    const { token, expiresAt, session, old } = await inTransaction(transaction => issueSession(req, user._id, transaction));
    if (old) disconnectSessionSockets(old._id);
    res.append('Set-Cookie', cookie(SESSION_COOKIE, token, {
      secure: cookieSecure,
      maxAge: SESSION_DAYS * 24 * 60 * 60
    }));
    return res.json({ user: publicUser(user), expiresAt, csrfToken: csrfFor(req, token), sessionId: session._id.toString() });
  });

  app.post('/api/auth/logout', requireCsrf, async (req, res) => {
    const auth = await getAuth(req);
    if (auth) {
      await Session.deleteOne({ _id: auth.session._id });
      disconnectSessionSockets(auth.session._id);
    }
    res.append('Set-Cookie', cookie(SESSION_COOKIE, '', {
      secure: cookieSecure,
      maxAge: 0
    }));
    return res.json({ ok: true });
  });

  app.get('/api/auth/me', async (req, res, next) => {
    try {
      const auth = await getAuth(req);
      if (!auth) return res.json({ user: null });
      return res.json({ user: publicUser(auth.user), expiresAt: auth.session.expiresAt });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/rooms/mine', requireAuth, async (req, res) => {
    const rooms = await Participant.aggregate([
      { $match: { userId: req.auth.user._id } },
      { $sort: { lastOpenedAt: -1, createdAt: -1 } },
      { $lookup: { from: Room.collection.name, localField: 'roomId', foreignField: '_id', as: 'room' } },
      { $unwind: '$room' },
      { $lookup: { from: Participant.collection.name, let: { roomId: '$roomId' }, pipeline: [
        { $match: { $expr: { $eq: ['$roomId', '$$roomId'] }, userId: { $ne: null } } }, { $count: 'count' }
      ], as: 'members' } },
      { $project: { _id: 0, code: '$room.code', name: '$room.name', isHost: 1,
        drawStarted: { $ne: ['$room.drawStartedAt', null] }, lastOpenedAt: { $ifNull: ['$lastOpenedAt', null] },
        participantCount: { $ifNull: [{ $arrayElemAt: ['$members.count', 0] }, 0] } } }
    ]);
    return res.json({ rooms });
  });

  app.post('/api/rooms', requireCsrf, requireAuth, roomLimit, async (req, res) => {
    const roomName = cleanName(req.body?.roomName);
    const budget = req.body?.budget == null ? null : cleanName(String(req.body.budget));
    if (!roomName || roomName.length > ROOM_MAX) return failure(res, 400, 'Enter a room name up to 60 characters.');
    if (budget && budget.length > 30) return failure(res, 400, 'Keep the gift budget under 30 characters.');

    for (let attempts = 0; attempts < 10; attempts += 1) {
      const code = makeCode();
      try {
        await inTransaction(async (session) => {
          const [room] = await Room.create([{ code, name: roomName, budget: budget || null }], { session });
          await Participant.create([{
            roomId: room._id,
            userId: req.auth.user._id,
            name: req.auth.user.displayName,
            isHost: true
          }], { session });
        });
        return res.status(201).json({ code });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          if (await Room.exists({ code })) continue;
        }
        throw error;
      }
    }
    return failure(res, 503, 'We could not make a room code right now. Please try again.');
  });

  app.get('/api/rooms/:code/preview', previewLimit, async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room. Double-check the invitation.');
    const auth = await getAuth(req);
    if (auth && await Participant.exists({ roomId: room._id, userId: auth.user._id })) {
      return res.json({ code: room.code, name: room.name, isMember: true });
    }
    if (room.drawStartedAt) return failure(res, 409, 'This Secret Santa draw has already started and is closed to new members.');
    return res.json({ code: room.code, name: room.name, budget: room.budget, isMember: false });
  });

  app.post('/api/rooms/:code/join', requireCsrf, requireAuth, roomLimit, async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const existing = await Participant.findOne({ roomId: room._id, userId: req.auth.user._id });
    if (existing) return res.json({ code: room.code, joined: true });
    try {
      await inTransaction(async (session) => {
        await authorizeMutation({ ...req, room }, session, false);
        const roomUpdateResult = await Room.updateOne(
          { _id: room._id, drawStartedAt: null },
          { $inc: { revision: 1 } },
          { session }
        );
        if (roomUpdateResult.modifiedCount !== 1) {
          throw Object.assign(new Error('The draw has started, so this room is closed to new participants.'), { status: 409 });
        }
        await Participant.create([{
          roomId: room._id,
          userId: req.auth.user._id,
          name: req.auth.user.displayName
        }], { session });
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      if (isDuplicateKeyError(error) && await Participant.exists({ roomId: room._id, userId: req.auth.user._id })) {
        return res.json({ code: room.code, joined: true });
      }
      throw error;
    }
    await notify(room.code);
    return res.status(201).json({ code: room.code, joined: true });
  });

  app.get('/api/rooms/:code', requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    await Participant.updateOne({ _id: participant._id }, { $set: { lastOpenedAt: new Date() } });
    const participants = await Participant.find({ roomId: room._id, userId: { $ne: null } })
      .sort({ createdAt: 1 })
      .select('_id name isHost userId').populate('userId', 'username')
      .lean();
    let recipientName = null;
    let recipientUsername = null;
    let recipientIdentifier = null;
    if (room.drawStartedAt) {
      const assignment = await Assignment.findOne({ roomId: room._id, giverId: participant._id }).select('recipientId').lean();
      if (assignment && !assignment.recipientId.equals(participant._id)) {
        const recipient = await Participant.findOne({ _id: assignment.recipientId, roomId: room._id }).select('name userId').populate('userId', 'username').lean();
        recipientName = recipient?.name ?? null;
        recipientUsername = recipient?.userId?.username ?? null;
        recipientIdentifier = recipient ? recipientUsername || `legacy:${recipient._id}` : null;
      }
    }
    if (!await Participant.exists({ _id: participant._id, userId: req.auth.user._id })) return failure(res, 403, 'Your membership was revoked.');
    if (!await Room.exists({ _id: room._id })) return failure(res, 404, 'This room was deleted.');
    const host = participants.find((entry) => entry.isHost);
    return res.json({
      code: room.code,
      name: room.name,
      budget: room.budget,
      drawStarted: Boolean(room.drawStartedAt),
      hostId: host?._id.toString() ?? null,
      participants: participants.map((entry) => ({
        id: entry._id.toString(),
        name: entry.name,
        username: entry.userId?.username || null,
        isHost: entry.isHost
      })),
      participantCount: participants.length,
      currentParticipantId: participant._id.toString(),
      recipientName, recipientUsername, recipientIdentifier,
      legacyParticipantCount: await Participant.countDocuments({ roomId: room._id, userId: null }),
      assignmentError: room.drawStartedAt && !recipientName ? 'Your assignment is unavailable. Retry or contact the host; do not redraw.' : null,
      revision: room.revision
    });
  });

  app.post('/api/rooms/:code/leave', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    if (participant.isHost) return failure(res, 403, 'The host cannot leave their room. They can delete it instead.');
    if (room.drawStartedAt) return failure(res, 409, 'You cannot leave after the draw starts because it would invalidate the assignments.');
    try {
      await inTransaction(async (session) => {
        await authorizeMutation(req, session);
        const roomUpdateResult = await Room.updateOne(
          { _id: room._id, drawStartedAt: null },
          { $inc: { revision: 1 } },
          { session }
        );
        if (roomUpdateResult.modifiedCount !== 1) {
          throw Object.assign(new Error('You cannot leave after the draw starts because it would invalidate the assignments.'), { status: 409 });
        }
        await Participant.deleteOne({ _id: participant._id, userId: req.auth.user._id }, { session });
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }
    disconnectRoomMember(room.code, req.auth.user._id);
    await notify(room.code);
    return res.json({ ok: true });
  });

  app.delete('/api/rooms/:code', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    if (!participant.isHost) return failure(res, 403, 'Only the host can delete this room.');
    try {
      await inTransaction(async (session) => {
        await authorizeMutation(req, session);
        const locked = await Room.updateOne(
          { _id: room._id, revision: room.revision },
          { $inc: { revision: 1 } },
          { session }
        );
        if (locked.modifiedCount !== 1) throw Object.assign(new Error('The room changed while you were deleting it. Please try again.'), { status: 409 });
        await Assignment.deleteMany({ roomId: room._id }, { session });
        await Participant.deleteMany({ roomId: room._id }, { session });
        await Room.deleteOne({ _id: room._id }, { session });
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }
    emit(io.to(room.code), 'room:deleted', { code: room.code });
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.roomCode === room.code) socket.disconnect(true);
    }
    return res.json({ ok: true });
  });

  app.post('/api/rooms/:code/start', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant: host } = req;
    if (!host.isHost) return failure(res, 403, 'Only the host can start the draw.');
    try {
      await inTransaction(async (session) => {
        await authorizeMutation(req, session);
        const legacyCount = await Participant.countDocuments({
          roomId: room._id, $or: [{ userId: null }, { userId: { $exists: false } }]
        }).session(session);
        if (legacyCount) {
          throw Object.assign(new Error('Some existing participants have not linked their accounts yet.'), { status: 409 });
        }
        const participants = await Participant.find({ roomId: room._id, userId: { $ne: null } })
          .sort({ createdAt: 1 })
          .select('_id')
          .session(session)
          .lean();
        if (participants.length < 3) {
          throw Object.assign(new Error('At least three participants are needed to start the draw.'), { status: 400 });
        }
        const roomUpdateResult = await Room.updateOne(
          { _id: room._id, drawStartedAt: null },
          { $set: { drawStartedAt: new Date() }, $inc: { revision: 1 } },
          { session }
        );
        if (roomUpdateResult.modifiedCount !== 1) {
          throw Object.assign(new Error('The draw has already started.'), { status: 409 });
        }
        const assignments = createAssignments(participants.map((entry) => entry._id.toString()));
        await Assignment.create(assignments.map(({ giverId, recipientId }) => ({
          roomId: room._id,
          giverId,
          recipientId
        })), { session, ordered: true });
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }

    emit(io.to(room.code), 'draw:started', { code: room.code });
    await notify(room.code);
    return res.json({ ok: true });
  });

  app.delete('/api/rooms/:code/participants/:participantId', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant: host } = req;
    if (!host.isHost) return failure(res, 403, 'Only the host can remove participants.');
    if (room.drawStartedAt) return failure(res, 409, 'Participants cannot be removed after the draw.');
    if (!mongoose.isValidObjectId(req.params.participantId)) return failure(res, 404, 'That participant cannot be removed.');
    let removedUserId;
    try {
      removedUserId = await inTransaction(async (session) => {
        await authorizeMutation(req, session);
        const target = await Participant.findOne({
          _id: req.params.participantId,
          roomId: room._id,
          isHost: false,
          userId: { $ne: null }
        }).session(session);
        if (!target) throw Object.assign(new Error('That participant cannot be removed.'), { status: 404 });
        const roomUpdateResult = await Room.updateOne(
          { _id: room._id, drawStartedAt: null },
          { $inc: { revision: 1 } },
          { session }
        );
        if (roomUpdateResult.modifiedCount !== 1) {
          throw Object.assign(new Error('Participants cannot be removed after the draw.'), { status: 409 });
        }
        await target.deleteOne({ session });
        return target.userId;
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }
    disconnectRoomMember(room.code, removedUserId);
    await notify(room.code);
    return res.json({ ok: true });
  });

  app.post('/api/rooms/:code/link-legacy', requireCsrf, requireAuth, roomLimit, async (req, res) => {
    const room = await findRoom(req.params.code);
    const legacyToken = req.body?.legacyToken;
    if (!room || typeof legacyToken !== 'string' || legacyToken.length < 32 || legacyToken.length > 128) {
      return failure(res, 404, 'We could not verify an existing room session.');
    }
    try {
      await inTransaction(async (session) => {
        await authorizeMutation({ ...req, room }, session, false);
        const locked = await Room.updateOne({ _id: room._id }, { $inc: { revision: 1 } }, { session });
        if (!locked.modifiedCount) throw Object.assign(new Error('This room was deleted.'), { status: 404 });
        const linked = await Participant.findOneAndUpdate({ roomId: room._id, userId: null,
          sessionHash: hash(legacyToken, sessionSecret) },
          { $set: { userId: req.auth.user._id, name: req.auth.user.displayName },
            $unset: { sessionHash: 1, recoveryHash: 1, normalizedName: 1 } },
          { session, returnDocument: 'after', runValidators: true });
        if (!linked) throw Object.assign(new Error('We could not verify an existing room session.'), { status: 404 });
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      if (isDuplicateKeyError(error)) return failure(res, 409, 'This account is already a member of that room.');
      throw error;
    }
    await notify(room.code);
    return res.json({ code: room.code, linked: true });
  });

  io.use((socket, next) => {
    Promise.resolve().then(async () => {
      const token = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE];
      if (!token || token.length < 32 || token.length > 128) {
        console.error('Socket authentication rejected a missing session cookie.');
        throw new Error('Please log in to connect.');
      }
      const session = await Session.findOne({
        tokenHash: hash(token, sessionSecret),
        expiresAt: { $gt: new Date() }
      });
      if (!session) {
        console.error('Socket authentication rejected an invalid or expired session.');
        throw new Error('Please log in to connect.');
      }
      const user = await User.findById(session.userId);
      const room = await findRoom(socket.handshake.auth?.code);
      const participant = user && room && await Participant.findOne({ roomId: room._id, userId: user._id });
      if (!participant) throw new Error('Room access could not be verified.');
      socket.data.roomCode = room.code;
      socket.data.userId = user._id.toString();
      socket.data.sessionId = session._id.toString();
      socket.data.participantId = participant._id.toString();
      socket.data.expiresAt = session.expiresAt;
    }).then(() => next(), next);
  });

  io.on('connection', (socket) => {
    socket.join(socket.data.roomCode);
    const revalidate = async () => {
      try {
        const valid = await Session.exists({ _id: socket.data.sessionId, expiresAt: { $gt: new Date() } });
        if (!valid) { emit(socket, 'session:revoked'); return socket.disconnect(true); }
        const member = await Participant.exists({ _id: socket.data.participantId, userId: socket.data.userId });
        if (!member) { socket.emit('room:membership-revoked', { code: socket.data.roomCode }); return socket.disconnect(true); }
      } catch { socket.disconnect(true); } // An outage is not a session-revocation event.
    };
    const sessionTimer = setInterval(revalidate, 15000);
    revalidate(); // Close the handshake/revocation race after the socket has joined.
    // Node timers support at most 2^31 - 1 ms; a 30-day session exceeds that limit.
    let expiryTimer;
    const scheduleExpiry = () => {
      const remaining = socket.data.expiresAt.getTime() - Date.now();
      if (remaining <= 0) { emit(socket, 'session:revoked'); return socket.disconnect(true); }
      expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2 ** 31 - 1));
    };
    socket.on('disconnect', () => {
      clearInterval(sessionTimer);
      clearTimeout(expiryTimer);
    });
    scheduleExpiry();
    findRoom(socket.data.roomCode)
      .then(async (room) => {
        if (!room) return socket.disconnect(true);
        if (!await Participant.exists({ _id: socket.data.participantId, userId: socket.data.userId })) return socket.disconnect(true);
        return socket.emit('room:updated', await roomUpdate(room));
      })
      .catch((error) => {
        console.warn('Unable to load room state for socket.');
        socket.disconnect(true);
      });
  });

  app.use('/api', (_req, res) => failure(res, 404, 'API endpoint not found.'));

  if (production) {
    const clientDist = path.resolve('dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('*splat', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
    }
  }

  app.use((error, _req, res, _next) => {
    console.error('Request failed.', { type: error.name, code: error.code === 11000 ? 'DUPLICATE_KEY' : undefined });
    if (res.headersSent) return;
    if (error.type === 'entity.parse.failed') return failure(res, 400, 'Invalid JSON body.');
    if (error.type === 'entity.too.large') return failure(res, 413, 'Request body is too large.');
    if (error.status) return failure(res, error.status, error.message, error.code);
    if (isDuplicateKeyError(error)) {
      if (legacyParticipantIndexes([{ unique: true, key: error.keyPattern || {} }]).length) return failure(res, 503,
        'The database needs an index update before this room action can complete. Please contact the organizer.', 'DATABASE_INDEX_UPDATE_REQUIRED');
      return failure(res, 409, 'This change conflicts with existing data. Refresh and try again.');
    }
    if (/Mongo|Mongoose/.test(error.name)) return failure(res, 503, 'Database temporarily unavailable. Please try again.');
    return failure(res, 500, 'The request could not be completed. Please try again.');
  });

  return {
    app,
    server,
    io,
    listen(port = Number(process.env.PORT), host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.once('listening', () => resolve(server.address()));
        server.listen(port, host);
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        io.close(async (error) => {
          try {
            if (error) throw error;
            await mongoose.disconnect();
            resolve();
          } catch (closeError) {
            reject(closeError);
          }
        });
      });
    }
  };
}
