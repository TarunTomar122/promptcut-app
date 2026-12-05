'use client';

import mark from './promptcut-mark.png';

/* The mark: the Promptcut beaver's face on its coral tile (the app icon's character, drawn simply to read small). */
export function BrandLogo({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <img
      width={size}
      height={size}
      src={mark}
      alt="Promptcut"
      className={`block shrink-0 ${className ?? ''}`.trim()}
      draggable={false}
    />
  );
}
