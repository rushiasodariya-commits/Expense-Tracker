import { ArrowDownLeft, ArrowLeftRight, CircleHelp, Coffee, CarFront, Ellipsis, Gamepad2, GraduationCap, RotateCcw, ShoppingBag, ShoppingCart, Tag, Users, Utensils } from 'lucide-react';
import { createElement } from 'react';
import { getCategoryIcon } from '../lib/constants';
import { formatCurrency } from '../lib/utils';
import { useOwnerPreferences } from '../lib/ownerPreferences';
import { readNote } from '../lib/ledger';
import { postingTitle, type LogicalPosting } from '../lib/transactions';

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
  const { fields } = readNote(row.note);
  const title = postingTitle(group);
  const badges = group.badges.filter(badge => badge !== group.type && badge !== 'Split');
  const method = fields.method?.[0];
  const creditAgainstExpense = ['Refund', 'Reimbursement', 'Reversal'].includes(group.type);
  const unresolved = group.type === 'Unresolved';
  const movement = row.type === 'transfer_out' || row.type === 'transfer_in';
  const icon = creditAgainstExpense ? RotateCcw : unresolved ? CircleHelp : movement ? ArrowLeftRight : friend ? Users : incoming ? ArrowDownLeft : null;
  const accent = unresolved ? 'deferred' : movement ? 'movement' : incoming ? 'credit' : undefined;
  const tone = friend ? 'friend' : /food|snack/i.test(row.category_name ?? '') ? 'food' : /travel/i.test(row.category_name ?? '') ? 'travel' : '';
  return (
    <button type="button" className="phase-tx" onClick={onOpen}>
      <span className={`phase-tx-icon ${tone}`} data-tone={accent}>
        {icon ? createElement(icon, { size: 19, 'aria-hidden': true }) : <CategoryIcon name={row.category_name} icon={row.category_icon} id={row.category_id} />}
      </span>
      <span className="phase-grow">
        <span className="phase-tx-name" title={title}>{title}</span>
        <span className="phase-muted phase-tx-description">{[group.personalShare !== undefined ? 'Split' : movement || friend || creditAgainstExpense ? group.type : row.category_name ?? group.type,
          method || description].filter(label => label && label !== title).join(' · ')}
          {!!badges.length && <span className="phase-tx-badge"> · {badges.join(' · ')}</span>}
        </span>
      </span>
      <span className={`phase-money ${incoming ? 'phase-positive' : ''}`}>
          {masked ? '••••' : `${transfer && group.legs.length === 2 ? '⇄ ' : group.personalShare !== undefined ? '' : incoming ? '+' : '−'}${formatCurrency(group.amount, currency, true)}`}
          {!masked && group.personalShare !== undefined && <small className="phase-muted split-tx-share">Your share {formatCurrency(group.personalShare, currency, true)}</small>}
          {!masked && !!group.outstanding?.receive && <small className="phase-muted split-tx-share">Receive {formatCurrency(group.outstanding.receive, currency, true)}</small>}
          {!masked && !!group.outstanding?.pay && <small className="phase-muted split-tx-share">Pay {formatCurrency(group.outstanding.pay, currency, true)}</small>}
      </span>
    </button>
  );
}
