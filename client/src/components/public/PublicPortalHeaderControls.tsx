import { memo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  IconBrandDiscord,
  IconBrandGithub,
  IconBrandTelegram,
  IconCheck,
  IconHelp,
  IconWorld,
} from '@tabler/icons-react';
import {
  formatLanguageDisplayName,
  setLocalLanguageOverride,
} from '../../i18n/locale';
import {
  detectContactLinkKind,
  isSafeContactLink,
  type PublicTranslateFn,
} from './publicServersUtils';

function ContactLinkIcon({ url }: { url: string }) {
  const kind = detectContactLinkKind(url);
  if (kind === 'discord') return <IconBrandDiscord size={18} />;
  if (kind === 'telegram') return <IconBrandTelegram size={18} />;
  if (kind === 'github') return <IconBrandGithub size={18} />;
  return <IconWorld size={18} />;
}

export interface PublicPortalHeaderControlsProps {
  publicPageContactLink: string | null | undefined;
  availableLanguages: string[];
  currentLang: string;
  onReloadLocale: () => Promise<void> | void;
  onOpenHelp: () => void;
  t: PublicTranslateFn;
}

export const PublicPortalHeaderControls = memo(
  function PublicPortalHeaderControls({
    publicPageContactLink,
    availableLanguages,
    currentLang,
    onReloadLocale,
    onOpenHelp,
    t,
  }: PublicPortalHeaderControlsProps) {
    const [showLangDropdown, setShowLangDropdown] = useState(false);

    return (
      <div
        style={{
          position: 'absolute',
          top: '1.25rem',
          right: '1.75rem',
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem',
          zIndex: 50,
        }}
      >
        {publicPageContactLink && isSafeContactLink(publicPageContactLink) && (
          <a
            href={publicPageContactLink}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              background: 'rgba(0, 0, 0, 0.4)',
              border:
                '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
              color: 'var(--accent)',
              cursor: 'pointer',
              width: '32px',
              height: '32px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: '50%',
              transition: 'all 0.2s',
              opacity: 0.8,
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.2)',
              textDecoration: 'none',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.opacity = '1';
              e.currentTarget.style.background =
                'rgba(var(--accent-rgb), 0.15)';
              e.currentTarget.style.borderColor = 'var(--accent)';
              e.currentTarget.style.transform = 'scale(1.05)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.opacity = '0.8';
              e.currentTarget.style.background = 'rgba(0, 0, 0, 0.4)';
              e.currentTarget.style.borderColor =
                'color-mix(in srgb, var(--border) 70%, var(--accent) 15%)';
              e.currentTarget.style.transform = 'scale(1)';
            }}
            title={t('public_page_contact_link')}
          >
            <ContactLinkIcon url={publicPageContactLink} />
          </a>
        )}

        {availableLanguages.length > 1 && (
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              onClick={() => setShowLangDropdown((prev) => !prev)}
              style={{
                background: 'rgba(0, 0, 0, 0.4)',
                border:
                  '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
                color: 'var(--accent)',
                cursor: 'pointer',
                width: '32px',
                height: '32px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '50%',
                transition: 'all 0.2s',
                opacity: 0.8,
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.2)',
                fontFamily: 'inherit',
                fontSize: '0.75rem',
                fontWeight: 700,
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.opacity = '1';
                e.currentTarget.style.background =
                  'rgba(var(--accent-rgb), 0.15)';
                e.currentTarget.style.borderColor = 'var(--accent)';
                e.currentTarget.style.transform = 'scale(1.05)';
              }}
              onMouseLeave={(e) => {
                if (!showLangDropdown) {
                  e.currentTarget.style.opacity = '0.8';
                  e.currentTarget.style.background = 'rgba(0, 0, 0, 0.4)';
                  e.currentTarget.style.borderColor =
                    'color-mix(in srgb, var(--border) 70%, var(--accent) 15%)';
                  e.currentTarget.style.transform = 'scale(1)';
                }
              }}
              title={t('program_language_label')}
            >
              {currentLang.toUpperCase()}
            </button>

            <AnimatePresence>
              {showLangDropdown && (
                <>
                  <div
                    onClick={() => setShowLangDropdown(false)}
                    style={{
                      position: 'fixed',
                      inset: 0,
                      zIndex: 90,
                      cursor: 'default',
                    }}
                  />
                  <motion.div
                    initial={{ opacity: 0, scale: 0.95, y: -5 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95, y: -5 }}
                    transition={{ duration: 0.15 }}
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 0.5rem)',
                      right: 0,
                      zIndex: 100,
                      background: 'rgba(15, 15, 18, 0.95)',
                      backdropFilter: 'blur(12px)',
                      border:
                        '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 20%)',
                      borderRadius: '8px',
                      padding: '0.35rem',
                      minWidth: '120px',
                      boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.2rem',
                    }}
                  >
                    {availableLanguages.map((code) => {
                      const active = code === currentLang;
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() => {
                            if (!active) {
                              setLocalLanguageOverride(code);
                              void onReloadLocale();
                            }
                            setShowLangDropdown(false);
                          }}
                          style={{
                            background: active
                              ? 'rgba(var(--accent-rgb), 0.15)'
                              : 'transparent',
                            border: 'none',
                            borderRadius: '6px',
                            color: active
                              ? 'var(--accent)'
                              : 'var(--text-muted)',
                            cursor: 'pointer',
                            padding: '0.5rem 0.75rem',
                            textAlign: 'left',
                            fontSize: '0.8rem',
                            fontWeight: active ? 600 : 500,
                            transition: 'all 0.15s',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            width: '100%',
                          }}
                          onMouseEnter={(e) => {
                            if (!active) {
                              e.currentTarget.style.background =
                                'rgba(255, 255, 255, 0.05)';
                              e.currentTarget.style.color = 'var(--text-main)';
                            }
                          }}
                          onMouseLeave={(e) => {
                            if (!active) {
                              e.currentTarget.style.background = 'transparent';
                              e.currentTarget.style.color = 'var(--text-muted)';
                            }
                          }}
                        >
                          <span>{formatLanguageDisplayName(code, t)}</span>
                          {active && <IconCheck size={14} />}
                        </button>
                      );
                    })}
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        )}

        <button
          type="button"
          onClick={onOpenHelp}
          style={{
            background: 'rgba(0, 0, 0, 0.4)',
            border:
              '1px solid color-mix(in srgb, var(--border) 70%, var(--accent) 15%)',
            color: 'var(--accent)',
            cursor: 'pointer',
            width: '32px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '50%',
            transition: 'all 0.2s',
            opacity: 0.8,
            boxShadow: '0 4px 12px rgba(0, 0, 0, 0.2)',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.opacity = '1';
            e.currentTarget.style.background = 'rgba(var(--accent-rgb), 0.15)';
            e.currentTarget.style.borderColor = 'var(--accent)';
            e.currentTarget.style.transform = 'scale(1.05)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.opacity = '0.8';
            e.currentTarget.style.background = 'rgba(0, 0, 0, 0.4)';
            e.currentTarget.style.borderColor =
              'color-mix(in srgb, var(--border) 70%, var(--accent) 15%)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
          title={t('how_to_connect_title')}
        >
          <IconHelp size={18} stroke={2.5} />
        </button>
      </div>
    );
  },
);
