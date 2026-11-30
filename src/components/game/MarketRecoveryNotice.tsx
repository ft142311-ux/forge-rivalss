'use client';

import { AlertTriangle } from 'lucide-react';

type MarketRecoveryNoticeProps = {
  agent: any;
  audience: 'buyer' | 'seller';
  language: string;
};

export function MarketRecoveryNotice({ agent, audience, language }: MarketRecoveryNoticeProps) {
  const isRussian = language === 'ru';
  const currency = agent?.recoveryCurrency === 'crystals' ? 'crystals' : 'credits';
  const amount = Number(agent?.recoveryEscrowAmount ?? agent?.escrowedAmount ?? 0);
  const amountLabel = Number.isSafeInteger(amount) && amount > 0
    ? `${amount.toLocaleString(isRussian ? 'ru-RU' : 'en-US')} ${currency === 'crystals'
      ? (isRussian ? 'кристаллов' : 'crystals')
      : (isRussian ? 'кредитов' : 'credits')}`
    : null;
  const title = audience === 'buyer'
    ? (isRussian ? 'Возврат эскроу ожидает восстановления' : 'Escrow recovery is pending')
    : (isRussian ? 'Аукцион остановлен для сверки' : 'Auction paused for reconciliation');
  const description = audience === 'buyer'
    ? (isRussian
      ? 'Поколение клуба покупателя изменилось. Средства сохранены в эскроу и не зачислены в новый клуб. Лот изолирован до безопасного восстановления.'
      : 'The bidder club generation changed. Funds remain in escrow and were not credited to the recreated club. The lot is isolated pending safe recovery.')
    : (isRussian
      ? 'Поколение клуба покупателя изменилось. Игрок не будет передан автоматически; лот ожидает безопасной сверки эскроу.'
      : 'The bidder club generation changed. The player will not transfer automatically while the escrow is being safely reconciled.');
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
