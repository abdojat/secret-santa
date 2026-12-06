import 'dotenv/config';
import mongoose from 'mongoose';
import { Participant, inspectDatabaseIndexes, prepareDatabaseIndexes } from '../server/database.js';
const apply = process.argv.includes('--apply');
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required.');
try {
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
  const report = await inspectDatabaseIndexes();
  console.log({ mode: apply ? 'apply' : 'dry-run', ...report,
    unlinkedParticipants: await Participant.countDocuments({ userId: null }) });
  if (report.duplicateGroups.length) throw new Error('Duplicate records require a reviewed manual repair. No indexes changed.');
  if (apply) {
    await prepareDatabaseIndexes();
    console.log('Index migration complete. No documents modified.');
  }
} catch (error) {
  console.error('Migration failed. Check connectivity, permissions, duplicate memberships and index compatibility.', { type: error.name });
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
