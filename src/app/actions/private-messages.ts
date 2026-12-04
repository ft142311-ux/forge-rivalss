'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';

/** Creates a private message with identity and time-limited VIP status from trusted profiles. */
export async function sendPrivateMessageAction(idToken: string, receiverIdValue: string, rawText: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const receiverId = String(receiverIdValue || '').trim();
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!receiverId || receiverId.length > 128 || receiverId === uid) throw new Error('INVALID_MESSAGE_RECIPIENT');
    if (!text || text.length > 2000) throw new Error('INVALID_MESSAGE_TEXT');

    const db = getAdminDb();
    const senderRef = db.collection('players_v14').doc(uid);
    const receiverRef = db.collection('players_v14').doc(receiverId);
    const messageRef = db.collection('private_messages_v3').doc();

    await db.runTransaction(async (tx) => {
      const [senderSnap, receiverSnap] = await Promise.all([
        tx.get(senderRef),
        tx.get(receiverRef),
      ]);
      if (!senderSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      if (!receiverSnap.exists) throw new Error('MESSAGE_RECIPIENT_NOT_FOUND');

      const sender = senderSnap.data() || {};
      const receiver = receiverSnap.data() || {};
      const senderName = typeof sender.displayName === 'string' && sender.displayName.trim()
        ? sender.displayName.trim().slice(0, 80)
        : 'Manager';
      const senderClubName = typeof sender.clubName === 'string' && sender.clubName.trim()
        ? sender.clubName.trim().slice(0, 80)
        : senderName;
      const senderClubLogo = typeof sender.clubLogo === 'string'
        ? sender.clubLogo.slice(0, 2048)
        : '';
      const receiverName = typeof receiver.displayName === 'string' && receiver.displayName.trim()
        ? receiver.displayName.trim().slice(0, 80)
        : 'Manager';
      const now = Date.now();

      tx.create(messageRef, {
        senderId: uid,
        senderName,
        senderClubName,
        senderClubLogo,
        senderIsPremium: resolveClubEntitlements(sender, now).isVip,
        receiverId,
        receiverName,
        participants: [uid, receiverId],
        text,
        createdAt: FieldValue.serverTimestamp(),
        read: false,
      });
    });

    return { success: true as const, messageId: messageRef.id };
  } catch (error: any) {
    return {
      success: false as const,
      error: String(error?.message || 'PRIVATE_MESSAGE_SEND_FAILED').slice(0, 100),
    };
  }
}
