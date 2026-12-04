import mongoose from 'mongoose';

const { Schema } = mongoose;

const roomSchema = new Schema({
  code: { type: String, required: true, uppercase: true, trim: true, minlength: 6, maxlength: 6 },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  budget: { type: String, default: null, maxlength: 30 },
  drawStartedAt: { type: Date, default: null },
  revision: { type: Number, default: 0 }
}, { timestamps: true });
roomSchema.index({ code: 1 }, { unique: true });

const participantSchema = new Schema({
  roomId: { type: Schema.Types.ObjectId, ref: 'Room', required: true },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  normalizedName: { type: String, required: true, lowercase: true, trim: true },
  sessionHash: { type: String, required: true, unique: true },
  recoveryHash: { type: String, required: true, unique: true },
  isHost: { type: Boolean, default: false }
}, { timestamps: true });
participantSchema.index({ roomId: 1, normalizedName: 1 }, { unique: true });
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
export const Participant = mongoose.models.Participant || mongoose.model('Participant', participantSchema);
export const Assignment = mongoose.models.Assignment || mongoose.model('Assignment', assignmentSchema);

export async function connectDatabase(uri) {
  await mongoose.connect(uri);
  await Promise.all([Room.init(), Participant.init(), Assignment.init()]);
  return mongoose.connection;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}

export function isDuplicateKeyError(error) {
  return error?.code === 11000;
}
