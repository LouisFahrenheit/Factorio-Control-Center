import { useState } from 'react';

interface MapGenIconProps {
  src: string | undefined;
  alt: string;
  className?: string;
  size?: number;
  fallbackText?: string;
}

/** Dynamic icon PNG from Factorio data or mod archives, with text fallback. */
export function MapGenIcon({
  src,
  alt,
  className = '',
  size = 32,
  fallbackText,
}: MapGenIconProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!src || failedSrc === src) {
    if (!fallbackText) return null;
    return (
      <span
        className={
          'create-save__map-gen-icon create-save__map-gen-icon--fallback' +
          (className ? ` ${className}` : '')
        }
        style={{ width: size, height: size }}
        aria-label={alt || undefined}
      >
        {fallbackText}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      className={
        'create-save__map-gen-icon create-save__map-gen-icon--mod-img' +
        (className ? ` ${className}` : '')
      }
      style={{ width: size, height: size }}
      onError={() => setFailedSrc(src)}
    />
  );
}
