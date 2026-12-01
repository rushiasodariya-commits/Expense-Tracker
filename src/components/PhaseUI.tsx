import { ArrowLeftRight, Coffee, CarFront, Ellipsis, Gamepad2, GraduationCap, ShoppingBag, ShoppingCart, Tag, Users, Utensils } from 'lucide-react';
import { createElement } from 'react';
import { getCategoryIcon } from '../lib/constants';
import { formatCurrency } from '../lib/utils';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { readNote } from '../lib/ledger';
import type { LogicalPosting } from '../lib/transactions';

const suggested = [
  ['Food', Utensils], ['Travel', CarFront], ['Snacks', Coffee], ['Shopping', ShoppingBag],
  ['College', GraduationCap], ['Grocery', ShoppingCart], ['Fun', Gamepad2], ['Other', Ellipsis],
] as const;

export function CategoryIcon({ name, icon, id }: { name?: string | null; icon?: string | null; id?: string | null }) {
  const color = useOwnerPreferences().categoryColors?.[id ?? ''];
  const Icon = suggested.find(([label]) => label.toLowerCase() === name?.toLowerCase())?.[1]
    ?? getCategoryIcon(icon) ?? Tag;
  return createElement(Icon, { size: 20, strokeWidth: 1.75, 'aria-hidden': true, style: color ? { color } : undefined });
}

export function PostingRow({ group, currency, onOpen }: { group: LogicalPosting; currency: string; onOpen: () => void }) {
  const { masked } = useOwnerPreferences();
  const row = group.representative;
  const transfer = group.type === 'Transfer';
  const friend = ['Settlement', 'Loan', 'Shared expense', 'Write-off'].includes(group.type);
  const incoming = row.type === 'income' || row.type === 'transfer_in';
  const description = [...new Set(group.legs.map(leg => leg.account_name).filter(Boolean))].join(transfer ? ' → ' : ' + ');
  const method = readNote(row.note).fields.method?.[0];
  const tone = friend ? 'friend' : /food|snack/i.test(row.category_name ?? '') ? 'food' : /travel/i.test(row.category_name ?? '') ? 'travel' : '';
  return (
    <button type="button" className="phase-tx" onClick={onOpen}>
      <span className={`phase-tx-icon ${tone}`}>
        {transfer ? <ArrowLeftRight size={19} aria-hidden="true" /> : friend ? <Users size={19} aria-hidden="true" /> : <CategoryIcon name={row.category_name} icon={row.category_icon} id={row.category_id} />}
      </span>
      <span className="phase-grow">
        <span className="phase-tx-name">{group.title}</span>
        <span className="phase-muted phase-tx-description">{[transfer || friend || group.type === 'Refund' ? group.type : row.category_name ?? group.type, method || description].filter(Boolean).join(' · ')}</span>
      </span>
      <span className={`phase-money ${incoming ? 'phase-positive' : ''}`}>
        {masked ? '••••' : `${transfer && group.legs.length === 2 ? '⇄ ' : incoming ? '+' : '−'}${formatCurrency(group.amount, currency, true)}`}
      </span>
    </button>
  );
}
