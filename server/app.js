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
import { Assignment, isDuplicateKeyError, Participant, Room } from './database.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NAME_MAX = 40;
const ROOM_MAX = 60;

const cleanName = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const makeCode = () => Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const makeSecret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const normalizeRecovery = (value) => typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : '';

function hash(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function failure(res, status, message) {
  return res.status(status).json({ error: message });
}

function validateParticipantName(value) {
  const name = cleanName(value);
  return name.length >= 1 && name.length <= NAME_MAX ? name : null;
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

async function publicRoom(room, participant) {
  const participants = await Participant.find({ roomId: room._id })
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
    participantCount: participants.length,
    currentParticipantId: participant._id.toString(),
    recipientName
  };
}

async function roomUpdate(room) {
  const participants = await Participant.find({ roomId: room._id })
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
  app.use(cors({ origin: clientUrl }));
  app.use(express.json({ limit: '16kb' }));
  const server = http.createServer(app);
  const io = new Server(server, { serveClient: false, cors: { origin: clientUrl } });

  const createLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a little before trying again.' }
  });
  const recoveryLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many recovery attempts. Please wait a little before trying again.' }
  });

  const participantFor = async (roomId, token) => {
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
    return Participant.findOne({ roomId, sessionHash: hash(token, sessionSecret) });
  };
  const disconnectParticipant = (participantId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.participantId === participantId.toString()) socket.disconnect(true);
    }
  };
  const authenticated = async (req, res, room) => {
    const authorization = req.get('authorization') || '';
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization);
    const participant = match && room ? await participantFor(room._id, match[1]) : null;
    if (!participant) {
      failure(res, 401, 'Your session could not be verified. Recover your room to continue.');
      return null;
    }
    return participant;
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  app.post('/api/rooms', createLimit, async (req, res) => {
    const name = validateParticipantName(req.body?.name);
    const roomName = cleanName(req.body?.roomName);
    const budget = req.body?.budget == null ? null : cleanName(String(req.body.budget));
    if (!name) return failure(res, 400, 'Enter a name between 1 and 40 characters.');
    if (!roomName || roomName.length > ROOM_MAX) return failure(res, 400, 'Enter a room name up to 60 characters.');
    if (budget && budget.length > 30) return failure(res, 400, 'Keep the gift budget under 30 characters.');

    let code;
    for (let attempts = 0; attempts < 10; attempts += 1) {
      const candidate = makeCode();
      if (!await Room.exists({ code: candidate })) {
        code = candidate;
        break;
      }
    }
    if (!code) return failure(res, 503, 'We could not make a room code right now. Please try again.');

    const sessionToken = makeSecret();
    const recoveryCode = crypto.randomBytes(16).toString('hex').toUpperCase();
    try {
      const created = await inTransaction(async (session) => {
        const [room] = await Room.create([{ code, name: roomName, budget: budget || null }], { session });
        const [participant] = await Participant.create([{
          roomId: room._id,
          name,
          normalizedName: name.toLowerCase(),
          sessionHash: hash(sessionToken, sessionSecret),
          recoveryHash: hash(normalizeRecovery(recoveryCode), sessionSecret),
          isHost: true
        }], { session });
        return participant;
      });
      return res.status(201).json({
        code, sessionToken, recoveryCode, participantId: created._id.toString()
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return failure(res, 409, 'Someone in this room is already using that name.');
      }
      throw error;
    }
  });

  app.post('/api/rooms/:code/join', createLimit, async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room. Double-check the code.');
    if (room.drawStartedAt) return failure(res, 409, 'The draw has started, so this room is closed to new participants.');
    const name = validateParticipantName(req.body?.name);
    if (!name) return failure(res, 400, 'Enter a name between 1 and 40 characters.');
    const sessionToken = makeSecret();
    const recoveryCode = crypto.randomBytes(16).toString('hex').toUpperCase();
    try {
      const participant = await inTransaction(async (session) => {
        const roomUpdateResult = await Room.updateOne(
          { _id: room._id, drawStartedAt: null },
          { $inc: { revision: 1 } },
          { session }
        );
        if (roomUpdateResult.modifiedCount !== 1) {
          throw Object.assign(new Error('The draw has started, so this room is closed to new participants.'), { status: 409 });
        }
        const [created] = await Participant.create([{
          roomId: room._id,
          name,
          normalizedName: name.toLowerCase(),
          sessionHash: hash(sessionToken, sessionSecret),
          recoveryHash: hash(normalizeRecovery(recoveryCode), sessionSecret)
        }], { session });
        return created;
      });
      io.to(room.code).emit('room:updated', await roomUpdate(room));
      return res.status(201).json({ code: room.code, sessionToken, recoveryCode, participantId: participant._id.toString() });
    } catch (error) {
      if (error.status === 409) return failure(res, 409, error.message);
      if (isDuplicateKeyError(error)) {
        return failure(res, 409, 'Someone in this room is already using that name.');
      }
      throw error;
    }
  });

  app.post('/api/recover', recoveryLimit, async (req, res) => {
    const room = await findRoom(req.body?.code);
    const recoveryCode = normalizeRecovery(req.body?.recoveryCode);
    if (!room || !/^[A-F0-9]{32}$/.test(recoveryCode)) {
      return failure(res, 401, 'That recovery code and room code did not match.');
    }
    const participant = await Participant.findOne({
      roomId: room._id,
      recoveryHash: hash(recoveryCode, sessionSecret)
    });
    if (!participant) return failure(res, 401, 'That recovery code and room code did not match.');
    const sessionToken = makeSecret();
    participant.sessionHash = hash(sessionToken, sessionSecret);
    await participant.save();
    disconnectParticipant(participant._id);
    return res.json({ code: room.code, sessionToken, participantId: participant._id.toString() });
  });

  app.get('/api/rooms/:code', async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const participant = await authenticated(req, res, room);
    if (!participant) return;
    return res.json(await publicRoom(room, participant));
  });

  app.delete('/api/rooms/:code/participants/:participantId', async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const host = await authenticated(req, res, room);
    if (!host) return;
    if (!host.isHost) return failure(res, 403, 'Only the host can remove participants.');
    if (room.drawStartedAt) return failure(res, 409, 'Participants cannot be removed after the draw.');
    let removedId;
    try {
      removedId = await inTransaction(async (session) => {
        const target = await Participant.findOne({
          _id: req.params.participantId,
          roomId: room._id,
          isHost: false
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
        return target._id;
      });
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }
    disconnectParticipant(removedId);
    io.to(room.code).emit('room:updated', await roomUpdate(room));
    return res.json({ ok: true });
  });

  app.post('/api/rooms/:code/start', async (req, res) => {
    const room = await findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const host = await authenticated(req, res, room);
    if (!host) return;
    if (!host.isHost) return failure(res, 403, 'Only the host can start the draw.');

    try {
      await inTransaction(async (session) => {
        const participants = await Participant.find({ roomId: room._id })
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
        const assignments = createAssignments(participants.map((participant) => participant._id.toString()));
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

  io.use((socket, next) => {
    Promise.resolve().then(async () => {
      const room = await findRoom(socket.handshake.auth?.code);
      const participant = room && await participantFor(room._id, socket.handshake.auth?.token);
      if (!participant) throw new Error('Session verification failed.');
      socket.data.roomCode = room.code;
      socket.data.participantId = participant._id.toString();
    }).then(() => next(), next);
  });

  io.on('connection', (socket) => {
    socket.join(socket.data.roomCode);
    findRoom(socket.data.roomCode)
      .then(async (room) => socket.emit('room:updated', await roomUpdate(room)))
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
