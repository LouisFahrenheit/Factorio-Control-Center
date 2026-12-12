import {
  IconDownload,
  IconExternalLink,
  IconMessages,
} from '@tabler/icons-react';
import { getModPortalUrl } from '../../lib/modUtils';
import type { GlobalChatInstanceStatus } from '../../types/globalChat';

interface GlobalChatModPromoBannerProps {
  statuses?: GlobalChatInstanceStatus[];
  onInstallClick: () => void;
  t: (key: string, ...args: (string | number)[]) => string;
}

const MOD_PORTAL_URL = getModPortalUrl('fcc-global-chat');

export function GlobalChatModPromoBanner({
  statuses,
  onInstallClick,
  t,
}: GlobalChatModPromoBannerProps) {
  if (!statuses) return null;
  const hasAnyInstalled = statuses.some((s) => s.state === 'installed');
  if (hasAnyInstalled) return null;

  return (
    <div className="global-chat-promo-banner">
      <div className="global-chat-promo-banner__left">
        <div className="global-chat-promo-banner__icon">
          <IconMessages size={20} />
        </div>
        <div className="global-chat-promo-banner__text">
          <div className="global-chat-promo-banner__title-row">
            <span className="global-chat-promo-banner__title">
              {t('global_chat_mod_promo_title')}
            </span>
            <span className="global-chat-promo-banner__badge">
              {t('global_chat_mod_promo_badge')}
            </span>
          </div>
          <span className="global-chat-promo-banner__desc">
            {t('global_chat_mod_promo_desc')}
          </span>
        </div>
      </div>

      <div className="global-chat-promo-banner__actions">
        <a
          href={MOD_PORTAL_URL}
          target="_blank"
          rel="noopener noreferrer"
          title={t('global_chat_mod_promo_tip')}
          className="global-chat-promo-banner__portal-link"
        >
          <span>{t('global_chat_install_portal_link')}</span>
          <IconExternalLink size={13} />
        </a>
        <button
          type="button"
          className="global-chat-promo-banner__cta"
          onClick={onInstallClick}
        >
          <IconDownload size={14} />
          <span>{t('global_chat_install_btn')}</span>
        </button>
      </div>
    </div>
  );
}
