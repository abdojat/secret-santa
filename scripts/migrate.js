import 'dotenv/config';
import mongoose from 'mongoose';
import { Participant, Room, User, Session, Assignment, removeLegacyParticipantIndexes, legacyParticipantIndexes } from '../server/database.js';
const apply = process.argv.includes('--apply');
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required.');
try {
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
  const indexes = await Participant.collection.indexes().catch(error => {
    if (error.codeName === 'NamespaceNotFound') return [];
    throw error;
  });
  const obsolete = legacyParticipantIndexes(indexes);
  const duplicates = await Participant.aggregate([
    { $match: { userId: { $type: 'objectId' } } }, { $group: { _id: { roomId: '$roomId', userId: '$userId' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } }, { $count: 'groups' }
  ]);
  console.log({ mode: apply ? 'apply' : 'dry-run', obsoleteIndexes: obsolete.map(index => index.name), duplicateMembershipGroups: duplicates[0]?.groups || 0,
    unlinkedParticipants: await Participant.countDocuments({ userId: null }) });
  if (duplicates.length) throw new Error('Duplicate memberships require a reviewed manual repair. No indexes changed.');
  if (apply) {
    await removeLegacyParticipantIndexes();
    for (const model of [Room, User, Session, Participant, Assignment]) await model.createIndexes();
    console.log('Index migration complete. No documents modified.');
  }
} catch (error) {
  console.error('Migration failed. Check connectivity, permissions, duplicate memberships and index compatibility.', { type: error.name });
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
