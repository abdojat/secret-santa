import { randomInt } from 'node:crypto';

export function secureShuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function createAssignments(participantIds) {
  if (!Array.isArray(participantIds) || participantIds.length < 3) {
    throw new Error('At least three participants are required.');
  }

  if (new Set(participantIds.map(String)).size !== participantIds.length || participantIds.some(id => !['string', 'number'].includes(typeof id) || !String(id).trim())) {
    throw new Error('Participant IDs must be unique nonempty strings or numbers.');
  }

  while (true) {
    const recipients = secureShuffle(participantIds);
    if (recipients.every((recipient, index) => recipient !== participantIds[index])) {
      return participantIds.map((giver, index) => ({
        giverId: giver,
        recipientId: recipients[index]
      }));
    }
  }
}
