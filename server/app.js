import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { createAssignments } from './draw.js';
import { openDatabase } from './database.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const NAME_MAX = 40;
const ROOM_MAX = 60;

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const cleanName = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const makeCode = () => Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
const makeSecret = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const normalizeRecovery = (value) => typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : '';

function failure(res, status, message) {
  return res.status(status).json({ error: message });
}

function validateParticipantName(value) {
  const name = cleanName(value);
  return name.length >= 1 && name.length <= NAME_MAX ? name : null;
}

function publicRoom(db, room, participant) {
  const participants = db.prepare(`
    SELECT id, name, is_host AS isHost
    FROM participants WHERE room_id = ? ORDER BY id
  `).all(room.id);
  const ownAssignment = room.draw_started_at
    ? db.prepare(`
        SELECT recipient.name AS recipientName
        FROM assignments
        JOIN participants recipient ON recipient.id = assignments.recipient_id
        WHERE assignments.giver_id = ?
      `).get(participant.id)?.recipientName ?? null
    : null;
  return {
    code: room.code,
    name: room.name,
    budget: room.budget,
    drawStarted: Boolean(room.draw_started_at),
    hostId: participants.find((entry) => entry.isHost)?.id ?? null,
    participants,
    participantCount: participants.length,
    currentParticipantId: participant.id,
    recipientName: ownAssignment
  };
}

export function createApplication({ dbPath, production = process.env.NODE_ENV === 'production' } = {}) {
  const databasePath = dbPath || path.resolve(process.env.DATA_DIR || './data', 'secret-santa.sqlite');
  const db = openDatabase(databasePath);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  const server = http.createServer(app);
  const io = new Server(server, { serveClient: false });

  const createLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a little before trying again.' }
  });
  const recoveryLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many recovery attempts. Please wait a little before trying again.' }
  });

  const findRoom = (code) => db.prepare('SELECT * FROM rooms WHERE code = ?').get(String(code || '').toUpperCase());
  const participantFor = (roomId, token) => {
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
    return db.prepare('SELECT * FROM participants WHERE room_id = ? AND session_hash = ?').get(roomId, hash(token));
  };
  const disconnectParticipant = (participantId) => {
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.participantId === participantId) socket.disconnect(true);
    }
  };
  const authenticated = (req, res, room) => {
    const authorization = req.get('authorization') || '';
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization);
    const participant = match && room ? participantFor(room.id, match[1]) : null;
    if (!participant) {
      failure(res, 401, 'Your session could not be verified. Recover your room to continue.');
      return null;
    }
    return participant;
  };
  const roomUpdate = (room) => {
    const participants = db.prepare(`
      SELECT id, name, is_host AS isHost FROM participants WHERE room_id = ? ORDER BY id
    `).all(room.id);
    return {
      code: room.code,
      name: room.name,
      budget: room.budget,
      drawStarted: Boolean(room.draw_started_at),
      hostId: participants.find((entry) => entry.isHost)?.id ?? null,
      participants,
      participantCount: participants.length
    };
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  app.post('/api/rooms', createLimit, (req, res) => {
    const name = validateParticipantName(req.body?.name);
    const roomName = cleanName(req.body?.roomName);
    const budget = req.body?.budget == null ? null : cleanName(String(req.body.budget));
    if (!name) return failure(res, 400, 'Enter a name between 1 and 40 characters.');
    if (!roomName || roomName.length > ROOM_MAX) return failure(res, 400, 'Enter a room name up to 60 characters.');
    if (budget && budget.length > 30) return failure(res, 400, 'Keep the gift budget under 30 characters.');

    let code;
    for (let attempts = 0; attempts < 10; attempts += 1) {
      const candidate = makeCode();
      if (!findRoom(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) return failure(res, 503, 'We could not make a room code right now. Please try again.');

    const sessionToken = makeSecret();
    const recoveryCode = crypto.randomBytes(16).toString('hex').toUpperCase();
    const createRoom = db.transaction(() => {
      const result = db.prepare('INSERT INTO rooms (code, name, budget) VALUES (?, ?, ?)').run(code, roomName, budget || null);
      const participant = db.prepare(`
        INSERT INTO participants (room_id, name, session_hash, recovery_hash, is_host)
        VALUES (?, ?, ?, ?, 1)
      `).run(result.lastInsertRowid, name, hash(sessionToken), hash(normalizeRecovery(recoveryCode)));
      return { id: Number(result.lastInsertRowid), participantId: Number(participant.lastInsertRowid) };
    });
    const created = createRoom();
    return res.status(201).json({
      code, sessionToken, recoveryCode, participantId: created.participantId
    });
  });

  app.post('/api/rooms/:code/join', createLimit, (req, res) => {
    const room = findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room. Double-check the code.');
    if (room.draw_started_at) return failure(res, 409, 'The draw has started, so this room is closed to new participants.');
    const name = validateParticipantName(req.body?.name);
    if (!name) return failure(res, 400, 'Enter a name between 1 and 40 characters.');
    const sessionToken = makeSecret();
    const recoveryCode = crypto.randomBytes(16).toString('hex').toUpperCase();
    try {
      const result = db.prepare(`
        INSERT INTO participants (room_id, name, session_hash, recovery_hash)
        VALUES (?, ?, ?, ?)
      `).run(room.id, name, hash(sessionToken), hash(normalizeRecovery(recoveryCode)));
      const participantId = Number(result.lastInsertRowid);
      io.to(room.code).emit('room:updated', roomUpdate(room));
      return res.status(201).json({ code: room.code, sessionToken, recoveryCode, participantId });
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return failure(res, 409, 'Someone in this room is already using that name.');
      }
      throw error;
    }
  });

  app.post('/api/recover', recoveryLimit, (req, res) => {
    const room = findRoom(req.body?.code);
    const recoveryCode = normalizeRecovery(req.body?.recoveryCode);
    if (!room || !/^[A-F0-9]{32}$/.test(recoveryCode)) {
      return failure(res, 401, 'That recovery code and room code did not match.');
    }
    const participant = db.prepare(`
      SELECT * FROM participants WHERE room_id = ? AND recovery_hash = ?
    `).get(room.id, hash(recoveryCode));
    if (!participant) return failure(res, 401, 'That recovery code and room code did not match.');
    const sessionToken = makeSecret();
    db.prepare('UPDATE participants SET session_hash = ? WHERE id = ?').run(hash(sessionToken), participant.id);
    disconnectParticipant(participant.id);
    return res.json({ code: room.code, sessionToken, participantId: participant.id });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const room = findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const participant = authenticated(req, res, room);
    if (!participant) return;
    return res.json(publicRoom(db, room, participant));
  });

  app.delete('/api/rooms/:code/participants/:participantId', (req, res) => {
    const room = findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const host = authenticated(req, res, room);
    if (!host) return;
    if (!host.is_host) return failure(res, 403, 'Only the host can remove participants.');
    if (room.draw_started_at) return failure(res, 409, 'Participants cannot be removed after the draw.');
    const targetId = Number(req.params.participantId);
    const target = db.prepare('SELECT * FROM participants WHERE id = ? AND room_id = ?').get(targetId, room.id);
    if (!target || target.is_host) return failure(res, 404, 'That participant cannot be removed.');
    db.prepare('DELETE FROM participants WHERE id = ?').run(target.id);
    disconnectParticipant(target.id);
    io.to(room.code).emit('room:updated', roomUpdate(room));
    return res.json({ ok: true });
  });

  app.post('/api/rooms/:code/start', (req, res) => {
    const room = findRoom(req.params.code);
    if (!room) return failure(res, 404, 'We could not find that room.');
    const host = authenticated(req, res, room);
    if (!host) return;
    if (!host.is_host) return failure(res, 403, 'Only the host can start the draw.');

    try {
      const draw = db.transaction(() => {
        const freshRoom = findRoom(room.code);
        if (freshRoom.draw_started_at) throw Object.assign(new Error('The draw has already started.'), { status: 409 });
        const participants = db.prepare('SELECT id FROM participants WHERE room_id = ? ORDER BY id').all(room.id);
        if (participants.length < 3) throw Object.assign(new Error('At least three participants are needed to start the draw.'), { status: 400 });
        const assignments = createAssignments(participants.map((participant) => participant.id));
        const insert = db.prepare('INSERT INTO assignments (room_id, giver_id, recipient_id) VALUES (?, ?, ?)');
        for (const assignment of assignments) insert.run(room.id, assignment.giverId, assignment.recipientId);
        db.prepare('UPDATE rooms SET draw_started_at = CURRENT_TIMESTAMP WHERE id = ?').run(room.id);
      });
      draw();
    } catch (error) {
      if (error.status) return failure(res, error.status, error.message);
      throw error;
    }
    const startedRoom = findRoom(room.code);
    io.to(room.code).emit('draw:started', { code: room.code });
    io.to(room.code).emit('room:updated', roomUpdate(startedRoom));
    return res.json({ ok: true });
  });

  io.use((socket, next) => {
    const room = findRoom(socket.handshake.auth?.code);
    const participant = room && participantFor(room.id, socket.handshake.auth?.token);
    if (!participant) return next(new Error('Session verification failed.'));
    socket.data.roomCode = room.code;
    socket.data.participantId = participant.id;
    next();
  });

  io.on('connection', (socket) => {
    socket.join(socket.data.roomCode);
    const room = findRoom(socket.data.roomCode);
    socket.emit('room:updated', roomUpdate(room));
  });

  if (production) {
    const clientDist = path.resolve('dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('*splat', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
    }
  }

  return {
    app, server, io, db,
    listen(port = Number(process.env.PORT) || 3001) {
      return new Promise((resolve) => {
        server.once('listening', () => resolve(server.address()));
        server.listen(port);
      });
    },
    close() {
      return new Promise((resolve) => {
        io.close(() => {
          db.close();
          resolve();
        });
      });
    }
  };
}
