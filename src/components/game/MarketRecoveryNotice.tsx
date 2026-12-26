'use client';

import { AlertTriangle } from 'lucide-react';

function formatGenerationTimestamp(value: unknown, locale: string): string | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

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
    AUCTION_SELLER_ROSTER_INVALID: {
      ru: 'Ростер продавца повреждён. Передача игрока и снятие блокировки остановлены до безопасной сверки.',
      en: 'The seller roster is malformed. Player transfer and reservation release are paused for safe reconciliation.',
    },
    AUCTION_SELLER_PLAYER_DUPLICATE: {
      ru: 'Игрок несколько раз указан в основном ростере продавца. Передача остановлена до сверки.',
      en: 'The player appears more than once in the seller roster. Transfer is paused for reconciliation.',
    },
    AUCTION_BUYER_ROSTER_INVALID: {
      ru: 'Ростер покупателя повреждён. Эскроу сохранено до безопасной сверки.',
      en: 'The buyer roster is malformed. Escrow is preserved for safe reconciliation.',
    },
    AUCTION_TRANSFER_HISTORY_ALREADY_EXISTS: {
      ru: 'История передачи для этого лота уже существует. Автоматическая передача остановлена до сверки.',
      en: 'Transfer history already exists for this lot. Automatic settlement is paused for reconciliation.',
    },
    AUCTION_REFUND_LEDGER_ALREADY_EXISTS: {
      ru: 'Возврат по этому лоту уже записан в финансовом журнале. Повторное начисление заблокировано.',
      en: 'A refund for this lot already exists in the economy ledger. A duplicate credit is blocked.',
    },
    AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS: {
      ru: 'Расчёт по этому лоту уже записан в финансовом журнале. Повторное списание или зачисление заблокировано.',
      en: 'A settlement receipt for this lot already exists in the economy ledger. Duplicate debits or credits are blocked.',
    },
  };
  const unknownRecoveryCause = {
    ru: 'Причина остановки аукциона не распознана. Лот и финансовые записи сохранены для безопасной сверки.',
    en: 'The auction recovery reason is not recognized. The lot and financial records are preserved for safe reconciliation.',
  };
  const recoveryCause = (recoveryCauses[String(agent?.recoveryReason || '')] ||
    unknownRecoveryCause)[isRussian ? 'ru' : 'en'];
  const description = audience === 'buyer'
    ? (isRussian
      ? `${recoveryCause} Автоматический возврат не выполняется; запись эскроу сохранена для безопасной сверки.`
      : `${recoveryCause} No automatic refund is issued; the escrow record is preserved for safe reconciliation.`)
    : (isRussian
      ? `${recoveryCause} Игрок не будет передан автоматически; лот ожидает безопасной сверки.`
      : `${recoveryCause} The player will not transfer automatically while the lot awaits safe reconciliation.`);
  const locale = isRussian ? 'ru-RU' : 'en-US';
  const bidderExpectedGeneration = formatGenerationTimestamp(agent?.recoveryExpectedBidderGenerationMs, locale);
  const bidderObservedGeneration = formatGenerationTimestamp(agent?.recoveryObservedBidderGenerationMs, locale);
  const sellerGeneration = formatGenerationTimestamp(agent?.recoverySellerGenerationMs, locale);
  const generationDiagnostics: string[] = [];
  if (bidderExpectedGeneration || bidderObservedGeneration) {
    const missing = isRussian ? 'не указано' : 'not recorded';
    generationDiagnostics.push(isRussian
      ? `Поколение покупателя — в лоте: ${bidderExpectedGeneration || missing}; в профиле: ${bidderObservedGeneration || missing}.`
      : `Buyer generation — lot: ${bidderExpectedGeneration || missing}; profile: ${bidderObservedGeneration || missing}.`);
  }
  if (sellerGeneration) {
    generationDiagnostics.push(isRussian
      ? `Поколение продавца в лоте: ${sellerGeneration}.`
      : `Seller generation recorded in the lot: ${sellerGeneration}.`);
  }
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-black uppercase tracking-wide text-amber-200">{title}</p>
        <p className="text-xs leading-relaxed text-white/75">{description}</p>
        {generationDiagnostics.length > 0 ? (
          <div className="space-y-0.5 text-[10px] leading-relaxed text-white/55">
            {generationDiagnostics.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        ) : null}
        {amountLabel ? <p className="text-xs font-bold text-white/90">{amountLabel}</p> : null}
        <p className="text-[9px] font-bold uppercase tracking-widest text-white/45">
          {isRussian ? `Лот: ${String(agent?.id || '—')}` : `Lot: ${String(agent?.id || '—')}`}
        </p>
      </div>
    </div>
  );
}
