'use client';

import { AlertTriangle } from 'lucide-react';

type MarketRecoveryNoticeProps = {
  agent: any;
  audience: 'buyer' | 'seller';
  language: string;
};

export function MarketRecoveryNotice({ agent, audience, language }: MarketRecoveryNoticeProps) {
  const isRussian = language === 'ru';
  const currency = agent?.recoveryCurrency === 'crystals'
    ? 'crystals'
    : agent?.recoveryCurrency === 'credits'
      ? 'credits'
      : null;
  const amount = Number(agent?.recoveryEscrowAmount ?? agent?.escrowedAmount ?? 0);
  const amountLabel = currency && Number.isSafeInteger(amount) && amount > 0
    ? `${amount.toLocaleString(isRussian ? 'ru-RU' : 'en-US')} ${currency === 'crystals'
      ? (isRussian ? 'кристаллов' : 'crystals')
      : (isRussian ? 'кредитов' : 'credits')}`
    : null;
  const title = audience === 'buyer'
    ? (isRussian ? 'Возврат эскроу ожидает восстановления' : 'Escrow recovery is pending')
    : (isRussian ? 'Аукцион остановлен для сверки' : 'Auction paused for reconciliation');
  const recoveryCauses: Record<string, { ru: string; en: string }> = {
    AUCTION_EXPIRY_INVALID: {
      ru: 'Срок аукциона повреждён или не распознан.',
      en: 'The auction expiry is malformed or could not be read.',
    },
    BIDDER_PROFILE_MISSING: {
      ru: 'Профиль прежнего покупателя недоступен.',
      en: 'The original bidder profile is unavailable.',
    },
    BIDDER_ID_MISSING: {
      ru: 'Не удалось определить владельца эскроу.',
      en: 'The escrow owner could not be identified.',
    },
    BIDDER_CLUB_GENERATION_CHANGED: {
      ru: 'Поколение клуба покупателя изменилось.',
      en: 'The bidder club generation changed.',
    },
    BIDDER_GENERATION_UNVERIFIABLE: {
      ru: 'В старой записи ставки нет подтверждённого поколения клуба покупателя.',
      en: 'The legacy bid has no verifiable bidder club generation.',
    },
    AUCTION_PRICE_INVALID: {
      ru: 'Цена лота повреждена или не прошла проверку.',
      en: 'The lot price is malformed or failed validation.',
    },
    UNSUPPORTED_AUCTION_CURRENCY: {
      ru: 'В лоте указана неподдерживаемая валюта.',
      en: 'The lot uses an unsupported currency.',
    },
    AUCTION_ESCROW_AMOUNT_INVALID: {
      ru: 'Сохранённая сумма эскроу повреждена.',
      en: 'The recorded escrow amount is malformed.',
    },
    AUCTION_ESCROW_CURRENCY_MISMATCH: {
      ru: 'Валюта эскроу не совпадает с валютой лота.',
      en: 'The escrow currency does not match the lot currency.',
    },
    AUCTION_ESCROW_AMOUNT_MISMATCH: {
      ru: 'Сумма эскроу не совпадает с зафиксированной ставкой.',
      en: 'The escrow amount does not match the recorded bid.',
    },
  };
  const recoveryCause = (recoveryCauses[String(agent?.recoveryReason || '')] ||
    recoveryCauses.BIDDER_CLUB_GENERATION_CHANGED)[isRussian ? 'ru' : 'en'];
  const description = audience === 'buyer'
    ? (isRussian
      ? `${recoveryCause} Автоматический возврат не выполняется; запись эскроу сохранена для безопасной сверки.`
      : `${recoveryCause} No automatic refund is issued; the escrow record is preserved for safe reconciliation.`)
    : (isRussian
      ? `${recoveryCause} Игрок не будет передан автоматически; лот ожидает безопасной сверки.`
      : `${recoveryCause} The player will not transfer automatically while the lot awaits safe reconciliation.`);
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-black uppercase tracking-wide text-amber-200">{title}</p>
        <p className="text-xs leading-relaxed text-white/75">{description}</p>
        {amountLabel ? <p className="text-xs font-bold text-white/90">{amountLabel}</p> : null}
        <p className="text-[9px] font-bold uppercase tracking-widest text-white/45">
          {isRussian ? `Лот: ${String(agent?.id || '—')}` : `Lot: ${String(agent?.id || '—')}`}
        </p>
      </div>
    </div>
  );
}
