import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, type LucideIcon } from 'lucide-react';

type RowProps = {
  icon: LucideIcon;
  title: string;
  summary?: ReactNode;
  value?: ReactNode;
  danger?: boolean;
} & ({ to: string; onClick?: never } | { to?: never; onClick: () => void });

export default function SettingsRow({ icon: Icon, title, summary, value, danger, to, onClick }: RowProps) {
  const className = 'settings-link' + (danger ? ' phase-negative' : '');
  const content = <>
    <span className="settings-icon"><Icon size={19} aria-hidden="true" /></span>
    <span className="settings-link-copy"><strong>{title}</strong>{summary && <small>{summary}</small>}</span>
    {value != null && <span className="settings-value">{value}</span>}
    <ChevronRight size={17} aria-hidden="true" className="settings-chevron" />
  </>;

  return to ? <Link to={to} className={className}>{content}</Link>
    : <button type="button" className={className} onClick={onClick}>{content}</button>;
}
