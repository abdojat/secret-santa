import crypto from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import { createAssignments } from './draw.js';
import { Assignment, isDuplicateKeyError, Participant, Room, Session, User } from './database.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NAME_MAX = 40;
const ROOM_MAX = 60;
const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,24}$/;
const SESSION_DAYS = 30;
const SESSION_COOKIE = 'secret_santa_session';
const CSRF_COOKIE = 'secret_santa_csrf';
const scrypt = promisify(crypto.scrypt);

const cleanName = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const makeCode = () => Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const makeSecret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

function hash(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

async function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

async function verifyPassword(password, encoded) {
  const [, saltText, keyText] = encoded.split('$');
  const expected = Buffer.from(keyText, 'base64url');
  const actual = await scrypt(password, Buffer.from(saltText, 'base64url'), expected.length, {
    N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024
  });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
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

function failure(res, status, message) {
  return res.status(status).json({ error: message });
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
  return Room.findOne({ code: String(code || '').toUpperCase() });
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
  const participants = await Participant.find({ roomId: room._id, userId: { $ne: null } })
    .sort({ createdAt: 1 })
    .select('_id name isHost')
    .lean();
  const host = participants.find((entry) => entry.isHost);
  return {
    code: room.code,
    name: room.name,
    budget: room.budget,
    drawStarted: Boolean(room.drawStartedAt),
    hostId: host?._id.toString() ?? null,
    participants: participants.map((entry) => ({
      id: entry._id.toString(),
      name: entry.name,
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
  app.use(express.json({ limit: '16kb' }));
  const server = http.createServer(app);
  const io = new Server(server, {
    serveClient: false,
    cors: { origin: clientUrl, credentials: true }
  });
  const cookieSecure = production;
  const sessionDurationMs = SESSION_DAYS * 24 * 60 * 60 * 1000;

  const loginLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a little before trying again.' }
  });
  const signupLimit = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many sign-up attempts. Please wait before trying again.' }
  });
  const roomLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many room requests. Please wait a little before trying again.' }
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
  const requireCsrf = (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const csrf = req.get('x-csrf-token');
    const origin = req.get('origin');
    if ((origin && origin !== clientUrl) || !csrf || csrf !== cookies[CSRF_COOKIE]) {
      return failure(res, 403, 'This request could not be verified. Refresh the page and try again.');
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
  const disconnectSessionSockets = (sessionId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.sessionId === sessionId.toString()) socket.disconnect(true);
    }
  };
  const disconnectRoomMember = (roomCode, userId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.roomCode === roomCode && socket.data.userId === userId.toString()) {
        socket.disconnect(true);
      }
    }
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/auth/csrf', (req, res) => {
    const existing = parseCookies(req.headers.cookie)[CSRF_COOKIE];
    const token = existing && /^[A-Za-z0-9_-]{32,128}$/.test(existing) ? existing : makeSecret();
    if (existing !== token) res.append('Set-Cookie', cookie(CSRF_COOKIE, token, { secure: cookieSecure }));
    return res.json({ csrfToken: token });
  });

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
      const user = await User.create({
        displayName,
        username,
        normalizedUsername: username.toLowerCase(),
        passwordHash: await passwordHash(password)
      });
      const token = makeSecret();
      const expiresAt = new Date(Date.now() + sessionDurationMs);
      const session = await Session.create({
        userId: user._id,
        tokenHash: hash(token, sessionSecret),
        expiresAt
      });
      res.append('Set-Cookie', cookie(SESSION_COOKIE, token, {
        secure: cookieSecure,
        maxAge: SESSION_DAYS * 24 * 60 * 60
      }));
      return res.status(201).json({ user: publicUser(user), expiresAt });
    } catch (error) {
      if (isDuplicateKeyError(error)) return failure(res, 409, 'That username is already taken.');
      throw error;
    }
  });

  app.post('/api/auth/login', requireCsrf, loginLimit, async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const user = USERNAME_PATTERN.test(username)
      ? await User.findOne({ normalizedUsername: username })
      : null;
    const valid = user
      ? await verifyPassword(password, user.passwordHash)
      : await verifyPassword(password || 'invalid-password', 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    if (!user || !valid) return failure(res, 401, 'The username or password is incorrect.');

    const token = makeSecret();
    const expiresAt = new Date(Date.now() + sessionDurationMs);
    const session = await Session.create({
      userId: user._id,
      tokenHash: hash(token, sessionSecret),
      expiresAt
    });
    res.append('Set-Cookie', cookie(SESSION_COOKIE, token, {
      secure: cookieSecure,
      maxAge: SESSION_DAYS * 24 * 60 * 60
    }));
    return res.json({ user: publicUser(user), expiresAt, sessionId: session._id.toString() });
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
    const memberships = await Participant.find({ userId: req.auth.user._id }).sort({ createdAt: -1 }).lean();
    const rooms = await Promise.all(memberships.map(async (membership) => {
      const room = await Room.findById(membership.roomId).lean();
      if (!room) return null;
      const participantCount = await Participant.countDocuments({ roomId: room._id, userId: { $ne: null } });
      return {
        code: room.code,
        name: room.name,
        participantCount,
        isHost: membership.isHost,
        drawStarted: Boolean(room.drawStartedAt),
        lastOpenedAt: membership.lastOpenedAt || null
      };
    }));
    return res.json({ rooms: rooms.filter(Boolean) });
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
          return failure(res, 409, 'You are already in this room.');
        }
        throw error;
      }
    }
    return failure(res, 503, 'We could not make a room code right now. Please try again.');
  });

  app.get('/api/rooms/:code/preview', async (req, res) => {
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
      if (error.status === 409) return failure(res, 409, error.message);
      if (isDuplicateKeyError(error) && await Participant.exists({ roomId: room._id, userId: req.auth.user._id })) {
        return res.json({ code: room.code, joined: true });
      }
      throw error;
    }
    const updatedRoom = await findRoom(room.code);
    io.to(room.code).emit('room:updated', await roomUpdate(updatedRoom));
    return res.status(201).json({ code: room.code, joined: true });
  });

  app.get('/api/rooms/:code', requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    await Participant.updateOne({ _id: participant._id }, { $set: { lastOpenedAt: new Date() } });
    const participants = await Participant.find({ roomId: room._id, userId: { $ne: null } })
      .sort({ createdAt: 1 })
      .select('_id name isHost')
      .lean();
    let recipientName = null;
    if (room.drawStartedAt) {
      const assignment = await Assignment.findOne({ giverId: participant._id }).select('recipientId').lean();
      if (assignment) {
        const recipient = await Participant.findById(assignment.recipientId).select('name').lean();
        recipientName = recipient?.name ?? null;
      }
    }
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
        isHost: entry.isHost
      })),
      participantCount: participants.length,
      currentParticipantId: participant._id.toString(),
      recipientName
    });
  });

  app.post('/api/rooms/:code/leave', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    if (participant.isHost) return failure(res, 403, 'The host cannot leave their room. They can delete it instead.');
    if (room.drawStartedAt) return failure(res, 409, 'You cannot leave after the draw starts because it would invalidate the assignments.');
    try {
      await inTransaction(async (session) => {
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
      if (error.status === 409) return failure(res, 409, error.message);
      throw error;
    }
    disconnectRoomMember(room.code, req.auth.user._id);
    const updatedRoom = await findRoom(room.code);
    io.to(room.code).emit('room:updated', await roomUpdate(updatedRoom));
    return res.json({ ok: true });
  });

  app.delete('/api/rooms/:code', requireCsrf, requireAuth, requireRoomMember, async (req, res) => {
    const { room, participant } = req;
    if (!participant.isHost) return failure(res, 403, 'Only the host can delete this room.');
    try {
      await inTransaction(async (session) => {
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
    io.to(room.code).emit('room:deleted', { code: room.code });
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
    const startedRoom = await findRoom(room.code);
    io.to(room.code).emit('draw:started', { code: room.code });
    io.to(room.code).emit('room:updated', await roomUpdate(startedRoom));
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
    const updatedRoom = await findRoom(room.code);
    io.to(room.code).emit('room:updated', await roomUpdate(updatedRoom));
    return res.json({ ok: true });
  });

  app.post('/api/rooms/:code/link-legacy', requireCsrf, requireAuth, async (req, res) => {
    const room = await findRoom(req.params.code);
    const legacyToken = req.body?.legacyToken;
    if (!room || typeof legacyToken !== 'string' || legacyToken.length < 32 || legacyToken.length > 128) {
      return failure(res, 404, 'We could not verify an existing room session.');
    }
    try {
      const linked = await Participant.findOneAndUpdate(
        {
          roomId: room._id,
          userId: null,
          sessionHash: hash(legacyToken, sessionSecret)
        },
        {
          $set: { userId: req.auth.user._id, name: req.auth.user.displayName },
          $unset: { sessionHash: 1, recoveryHash: 1, normalizedName: 1 }
        },
        { returnDocument: 'after', runValidators: true }
      );
      if (!linked) return failure(res, 404, 'We could not verify an existing room session.');
    } catch (error) {
      if (isDuplicateKeyError(error)) return failure(res, 409, 'This account is already a member of that room.');
      throw error;
    }
    io.to(room.code).emit('room:updated', await roomUpdate(room));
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
    const sessionTimer = setInterval(async () => {
      const valid = await Session.exists({
        _id: socket.data.sessionId,
        expiresAt: { $gt: new Date() }
      }).catch(() => null);
      if (!valid) socket.disconnect(true);
    }, 60 * 1000);
    // Node timers support at most 2^31 - 1 ms; a 30-day session exceeds that limit.
    let expiryTimer;
    const scheduleExpiry = () => {
      const remaining = socket.data.expiresAt.getTime() - Date.now();
      if (remaining <= 0) return socket.disconnect(true);
      expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2 ** 31 - 1));
    };
    scheduleExpiry();
    socket.on('disconnect', () => {
      clearInterval(sessionTimer);
      clearTimeout(expiryTimer);
    });
    findRoom(socket.data.roomCode)
      .then(async (room) => {
        if (!room) return socket.disconnect(true);
        return socket.emit('room:updated', await roomUpdate(room));
      })
      .catch((error) => {
        console.error('Unable to load room state for socket:', error);
        socket.disconnect(true);
      });
  });

  if (production) {
    const clientDist = path.resolve('dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('*splat', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
    }
  }

  app.use((error, _req, res, _next) => {
    console.error('Request failed:', error);
    if (res.headersSent) return;
    return failure(res, 500, 'The request could not be completed. Please try again.');
  });

  return {
    app,
    server,
    io,
    listen(port = Number(process.env.PORT)) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.once('listening', () => resolve(server.address()));
        server.listen(port);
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
