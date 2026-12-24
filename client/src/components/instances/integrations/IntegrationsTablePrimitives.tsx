import type { ReactNode } from 'react';
import { AppIcon } from '../../AppIcon';
import type { AppIconName } from '../../../lib/appIcons';
import { FccSwitch } from '../../FccSwitch';

export interface SettingsTableProps {
  title: string;
  titleId: string;
  titleMeta?: ReactNode;
  icon?: AppIconName;
  sectionId?: string;
  className?: string;
  children: ReactNode;
}

export function SettingsTable({
  title,
  titleId,
  titleMeta,
  icon,
  sectionId,
  className,
  children,
}: SettingsTableProps) {
  const sectionClass =
    'settings-table-section' + (className ? ' ' + className : '');
  return (
    <section className={sectionClass} id={sectionId} aria-labelledby={titleId}>
      <h3 id={titleId} className="settings-table-section__title">
        <span
          className="settings-table-section__title-text"
          style={
            icon
              ? { display: 'inline-flex', alignItems: 'center', gap: 6 }
              : undefined
          }
        >
          {icon ? <AppIcon name={icon} size={16} /> : null}
          {title}
        </span>
        {titleMeta ? (
          <span className="settings-table-section__title-meta">
            {titleMeta}
          </span>
        ) : null}
      </h3>
      <table className="settings-table">
        <tbody>{children}</tbody>
      </table>
    </section>
  );
}

export interface SettingsCheckRowProps {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  silent?: boolean;
  onSilentChange?: () => void;
  silentTitle?: string;
}

export function SettingsCheckRow({
  label,
  hint,
  htmlFor,
  checked,
  onChange,
  silent,
  onSilentChange,
  silentTitle,
}: SettingsCheckRowProps) {
  return (
    <tr className="settings-table__row settings-table__row--inline-check">
      <td colSpan={2} className="settings-table__inline-cell">
        <div className="integrations-event-row-content">
          <FccSwitch
            id={htmlFor}
            className="settings-table__inline-check"
            labelClassName="settings-table__inline-check-label"
            checked={checked}
            onChange={onChange}
            label={label}
          />
          {onSilentChange && checked && (
            <button
              type="button"
              className={`btn btn--compact integrations-silent-btn ${
                silent ? 'integrations-silent-btn--active' : ''
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onSilentChange();
              }}
              title={silentTitle}
              aria-label={silentTitle}
            >
              <AppIcon
                name={silent ? 'notifications_off' : 'notifications'}
                size={14}
              />
            </button>
          )}
        </div>
        {hint ? <span className="settings-table__hint">{hint}</span> : null}
      </td>
    </tr>
  );
}
