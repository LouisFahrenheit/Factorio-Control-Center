import { useMemo, useState } from 'react';
import { AppIcon } from '../AppIcon';
import { RefreshButton } from '../RefreshButton';
import { SearchField } from '../SearchField';
import { WebUserEditorModal } from '../instances/WebUserEditorModal';
import { useWebUsers } from '../../hooks/useWebUsers';
import { listUserInstanceLabels, roleLabel } from '../../lib/webUserUtils';
import type { AuthUser } from '../../types/instance';

interface MobileUsersPanelProps {
  enabled: boolean;
  currentUser: AuthUser;
  t: (key: string, ...args: (string | number)[]) => string;
}

export function MobileUsersPanel({
  enabled,
  currentUser,
  t,
}: MobileUsersPanelProps) {
  const webUsers = useWebUsers(enabled, t);
  const [search, setSearch] = useState('');

  const currentUsername = String(currentUser.username || '').toLowerCase();

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return webUsers.users;
    return webUsers.users.filter((u) => {
      const uname = String(u.username || '').toLowerCase();
      const role = roleLabel(u.role, t).toLowerCase();
      return uname.includes(q) || role.includes(q);
    });
  }, [webUsers.users, search, t]);

  return (
    <>
      <section className="mobile-section">
        <div className="mobile-section__head mobile-section__head--servers">
          <h2 className="mobile-section__title mobile-servers-heading__title">
            {t('instances_tab_access')}
          </h2>
          <div className="mobile-section-tools">
            <div
              className="instance-servers-toolbar mobile-toolbar"
              role="toolbar"
              aria-label={t('instances_tab_access')}
            >
              <div className="instance-servers-toolbar__segment">
                <button
                  type="button"
                  className="instance-servers-toolbar__btn"
                  title={t('web_user_create_title')}
                  aria-label={t('web_user_create_title')}
                  onClick={webUsers.openCreate}
                >
                  <AppIcon name="person_add" size={18} />
                </button>
                <span className="mobile-toolbar-divider" aria-hidden="true" />
                <RefreshButton
                  className="instance-servers-toolbar__btn"
                  size={18}
                  title={t('mobile_refresh_btn')}
                  aria-label={t('mobile_refresh_btn')}
                  loading={webUsers.loading}
                  onClick={() => void webUsers.refresh()}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="mobile-section__body mobile-users-body">
          {webUsers.users.length >= 4 && (
            <SearchField
              className="mobile-users-search"
              autoComplete="off"
              spellCheck={false}
              value={search}
              placeholder={t('search_placeholder')}
              aria-label={t('search_placeholder')}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}

          {webUsers.loadError ? (
            <p className="mobile-empty" role="alert">
              {webUsers.loadError}
            </p>
          ) : webUsers.loading && !webUsers.users.length ? (
            <p className="mobile-empty">{t('tab_data_loading')}</p>
          ) : !filteredUsers.length ? (
            <p className="mobile-empty">{t('web_users_search_no_results')}</p>
          ) : (
            <div className="mobile-server-list">
              {filteredUsers.map((u) => {
                const uname = String(u.username || '');
                const isEnabled = u.enabled !== false;
                const isSelf = uname.toLowerCase() === currentUsername;
                const lastAdmin = webUsers.isLastEnabledAdmin(uname);
                const disableLocked = isSelf || lastAdmin;
                const instanceLabels = listUserInstanceLabels(
                  u.instance_ids,
                  webUsers.accessInstances,
                  t,
                );
                const serversText =
                  instanceLabels.length > 0 ? instanceLabels.join(', ') : '—';

                return (
                  <article key={uname} className="mobile-server-row">
                    <div className="mobile-server-row__head">
                      <button
                        type="button"
                        className="mobile-server-row__identity mobile-server-row__identity--btn"
                        onClick={() => webUsers.openEdit(u)}
                      >
                        <span
                          className={
                            'instance-run-dot' +
                            (isEnabled ? ' instance-run-dot--on' : '')
                          }
                          aria-hidden="true"
                        />
                        <span className="mobile-server-row__name">{uname}</span>
                        {u.twoFactorEnabled ? (
                          <AppIcon
                            name="2fa"
                            size={16}
                            className="mobile-user-2fa-icon"
                            title={t('web_2fa_enabled_badge')}
                          />
                        ) : null}
                      </button>

                      <div
                        className="mobile-server-row__actions"
                        role="group"
                        aria-label={uname}
                      >
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn"
                          title={t('maintenance_menu_edit')}
                          aria-label={t('maintenance_menu_edit')}
                          onClick={() => webUsers.openEdit(u)}
                        >
                          <AppIcon name="edit" size={17} />
                        </button>
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn"
                          disabled={disableLocked}
                          title={
                            isEnabled
                              ? t('maintenance_menu_deactivate')
                              : t('maintenance_menu_activate')
                          }
                          aria-label={
                            isEnabled
                              ? t('maintenance_menu_deactivate')
                              : t('maintenance_menu_activate')
                          }
                          onClick={() =>
                            void webUsers.setEnabled(uname, !isEnabled)
                          }
                        >
                          <AppIcon name="mode_off_on" size={17} />
                        </button>
                        <button
                          type="button"
                          className="instance-servers-toolbar__btn instance-servers-toolbar__btn--danger"
                          disabled={disableLocked}
                          title={t('delete_btn')}
                          aria-label={t('delete_btn')}
                          onClick={() => void webUsers.deleteUser(uname)}
                        >
                          <AppIcon name="delete" size={17} />
                        </button>
                      </div>
                    </div>

                    <div className="mobile-server-row__details">
                      <span className="mobile-detail">
                        <strong>{roleLabel(u.role, t)}</strong>
                      </span>
                      <span className="mobile-detail mobile-user-servers">
                        <span className="mobile-detail__label">
                          {serversText}
                        </span>
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <WebUserEditorModal webUsers={webUsers} t={t} />
    </>
  );
}
