import mongoose from 'mongoose';

mongoose.set('bufferTimeoutMS', 1000);
const { Schema } = mongoose;

const roomSchema = new Schema({
  code: { type: String, required: true, uppercase: true, trim: true, minlength: 6, maxlength: 6 },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  budget: { type: String, default: null, maxlength: 30 },
  drawStartedAt: { type: Date, default: null },
  revision: { type: Number, default: 0 }
}, { timestamps: true });
roomSchema.index({ code: 1 }, { unique: true });

const userSchema = new Schema({
  displayName: { type: String, required: true, trim: true, maxlength: 40 },
  username: { type: String, required: true, trim: true, maxlength: 24 },
  normalizedUsername: { type: String, required: true, lowercase: true, trim: true, maxlength: 24 },
  passwordHash: { type: String, required: true }
}, { timestamps: true });
userSchema.index({ normalizedUsername: 1 }, { unique: true });

const sessionSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true }
}, { timestamps: true });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1, expiresAt: 1 });

const participantSchema = new Schema({
  roomId: { type: Schema.Types.ObjectId, ref: 'Room', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  normalizedName: { type: String, lowercase: true, trim: true },
  isHost: { type: Boolean, default: false },
  lastOpenedAt: { type: Date, default: null },
  sessionHash: { type: String, select: false },
  recoveryHash: { type: String, select: false }
}, { timestamps: true });
participantSchema.index(
  { roomId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { userId: { $type: 'objectId' } } }
);
participantSchema.index({ roomId: 1, createdAt: 1 });

const assignmentSchema = new Schema({
  roomId: { type: Schema.Types.ObjectId, ref: 'Room', required: true },
  giverId: { type: Schema.Types.ObjectId, ref: 'Participant', required: true },
  recipientId: { type: Schema.Types.ObjectId, ref: 'Participant', required: true }
}, { timestamps: true });
assignmentSchema.index({ roomId: 1, giverId: 1 }, { unique: true });
assignmentSchema.index({ roomId: 1, recipientId: 1 }, { unique: true });
assignmentSchema.pre('validate', function validateNoSelfAssignment() {
  if (this.giverId?.equals(this.recipientId)) {
    this.invalidate('recipientId', 'A participant cannot be assigned to themselves.');
  }
});

export const Room = mongoose.models.Room || mongoose.model('Room', roomSchema);
export const User = mongoose.models.User || mongoose.model('User', userSchema);
export const Session = mongoose.models.Session || mongoose.model('Session', sessionSchema);
export const Participant = mongoose.models.Participant || mongoose.model('Participant', participantSchema);
export const Assignment = mongoose.models.Assignment || mongoose.model('Assignment', assignmentSchema);

export function legacyParticipantIndexes(indexes) {
  return indexes.filter(index => {
    if (!index.unique) return false;
    const keys = Object.keys(index.key).sort().join(',');
    return ['sessionHash', 'recoveryHash', 'normalizedName,roomId'].includes(keys);
  });
}
export async function removeLegacyParticipantIndexes() {
  let indexes;
  try { indexes = await Participant.collection.indexes(); }
  catch (error) { if (error.codeName === 'NamespaceNotFound') return; throw error; }
  for (const index of legacyParticipantIndexes(indexes)) {
    try { await Participant.collection.dropIndex(index.name); }
    catch (error) { if (!['IndexNotFound', 'NamespaceNotFound'].includes(error.codeName)) throw error; }
  }
}

export async function connectDatabase(uri) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, maxPoolSize: 10, autoIndex: process.env.NODE_ENV !== 'production' });
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  assertTransactionSupport(topology);
  await Promise.all([Room.init(), User.init(), Session.init()]);
  await Promise.all([Participant.init(), Assignment.init()]);
  return mongoose.connection;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}

export function isDuplicateKeyError(error) {
  return error?.code === 11000;
}

export function assertTransactionSupport(topology) {
  if (typeof topology?.setName === 'string' || topology?.msg === 'isdbgrid') return;
  const error = new Error('MongoDB must be configured as a replica set or sharded cluster because this application requires transactions.');
  error.name = 'MongoTransactionSupportError';
  throw error;
}
