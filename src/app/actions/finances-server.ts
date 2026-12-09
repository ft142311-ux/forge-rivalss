'use server';

/**
 * @fileOverview Серверный модуль финансов на базе Admin SDK.
 */

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { FinancialOpSchema } from '@/app/lib/validation-schemas';
import { logger } from '@/app/lib/logger';
import { requireServerActor } from '@/lib/server-auth';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';

function readFinancialBalance(value: unknown) {
  if (typeof value === 'string' && value.trim().length === 0) throw new Error('INVALID_BALANCE');
  const balance = value === undefined || value === null
    ? 0
    : (typeof value === 'number' || typeof value === 'string') ? Number(value) : NaN;
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('INVALID_BALANCE');
  return balance;
}

/**
 * Выполняет финансовую операцию с постоянным ключом идемпотентности,
 * scoped к пользователю. Баланс, receipt и economy ledger фиксируются атомарно.
 */
export async function processFinancialOperation(idToken: string, data: unknown) {
  const { uid: userId } = await requireServerActor(idToken);
  const validation = FinancialOpSchema.safeParse(data);
  if (!validation.success) return { success: false, error: 'INVALID_INPUT' };

  const { idempotencyKey, amount, type, description } = validation.data;
  // This server action is callable by an authenticated client. Currency credits
  // must come from authoritative domain actions, never a generic client amount.
  if (amount >= 0) return { success: false, error: 'FINANCIAL_DEBIT_REQUIRED' };
  const db = getAdminDb();

  try {
    return await db.runTransaction(async (transaction) => {
      await assertStagingSeasonOneResetNotInProgress(transaction, db);
      const receiptRef = db.collection('system_v1').doc(`financial_op_${userId}_${idempotencyKey}`);
      const playerRef = db.collection('players_v14').doc(userId);
      const ledgerRef = db.collection('economy_transactions').doc(`financial_${userId}_${idempotencyKey}`);

      const receiptSnap = await transaction.get(receiptRef);
      if (receiptSnap.exists) {
        const receipt = receiptSnap.data() || {};
        if (receipt.amount !== amount || receipt.type !== type) {
          throw new Error('IDEMPOTENCY_KEY_REUSED');
        }
        logger.warn('Idempotency match detected. Skipping operation.', { userId, idempotencyKey });
        return { success: true, alreadyProcessed: true };
      }

      const playerSnap = await transaction.get(playerRef);
      if (!playerSnap.exists) throw new Error('PLAYER_NOT_FOUND');

      const player = playerSnap.data() || {};
      const balanceBefore = readFinancialBalance(player[type]);
      if (!Number.isSafeInteger(balanceBefore) || balanceBefore < 0) throw new Error('INVALID_BALANCE');
      if (amount < 0 && balanceBefore < Math.abs(amount)) throw new Error('INSUFFICIENT_FUNDS');

      const balanceAfter = balanceBefore + amount;
      if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error('INVALID_BALANCE');

      transaction.update(playerRef, {
        [type]: balanceAfter,
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.create(ledgerRef, {
        userId,
        amount,
        currency: type,
        type: 'FINANCIAL_OPERATION',
        description: description || 'Financial operation',
        balanceBefore,
        balanceAfter,
        idempotencyKey,
        timestamp: FieldValue.serverTimestamp(),
      });
      transaction.create(receiptRef, {
        userId,
        amount,
        type,
        ledgerId: ledgerRef.id,
        processedAt: FieldValue.serverTimestamp(),
      });

      return { success: true };
    });
  } catch (error: any) {
    logger.error('Financial operation failed', error, { userId, idempotencyKey });
    return { success: false, error: error?.message || 'FINANCIAL_OPERATION_FAILED' };
  }
}


const FINANCE_LEDGER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Read the authenticated manager's actual credit/crystal ledger for the last seven days. */
export async function getMyFinanceLedgerAction(idToken: string) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const windowStart = Timestamp.fromMillis(Date.now() - FINANCE_LEDGER_WINDOW_MS);

  try {
    const snapshot = await db.collection('economy_transactions')
      .where('userId', '==', uid)
      .where('timestamp', '>=', windowStart)
      .orderBy('timestamp', 'desc')
      .limit(500)
      .get();

    const transactions = snapshot.docs.flatMap((document: any) => {
      const value = document.data() || {};
      const amount = value.amount;
      const currency = value.currency;
      const rawTimestamp = value.timestamp;
      const date = rawTimestamp && typeof rawTimestamp.toDate === 'function'
        ? rawTimestamp.toDate()
        : rawTimestamp instanceof Date
          ? rawTimestamp
          : typeof rawTimestamp === 'string'
            ? new Date(rawTimestamp)
            : typeof rawTimestamp === 'number'
              ? new Date(rawTimestamp)
              : null;
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) ||
          (currency !== 'credits' && currency !== 'crystals') ||
          !(date instanceof Date) || !Number.isFinite(date.getTime())) return [];

      return [{
        id: document.id,
        amount,
        currency,
        type: typeof value.type === 'string' ? value.type.slice(0, 80) : 'UNKNOWN',
        description: typeof value.description === 'string' ? value.description.slice(0, 180) : '',
        referenceId: typeof value.referenceId === 'string' ? value.referenceId.slice(0, 180) : '',
        timestamp: date.toISOString(),
      }];
    });

    return { success: true, transactions, truncated: snapshot.size === 500 };
  } catch (error: any) {
    console.error('[FINANCE LEDGER] Read failed', {
      code: String(error?.code || 'UNKNOWN').slice(0, 80),
    });
    return {
      success: false,
      error: 'FINANCE_HISTORY_UNAVAILABLE',
      transactions: [],
      truncated: false,
    };
  }
}
