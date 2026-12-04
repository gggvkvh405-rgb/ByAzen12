interface IconProps {
  size?: number;
  className?: string;
}

export function YouTubeIcon({ size = 18, className = '' }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2.5" y="5.5" width="19" height="13" rx="4" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.5 9.4v5.2l4.6-2.6-4.6-2.6Z" fill="currentColor" />
    </svg>
  );
}

export function DotifyIcon({ size = 18, className = '' }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 9.2c2.9-.8 6.3-.5 9.4.9M7.7 12.4c2.4-.5 5.2-.2 7.7.9M8.5 15.5c1.8-.3 3.8-.1 5.6.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function YandexIcon({ size = 18, className = '' }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M14.6 7h-1.8c-2.1 0-3.5 1.1-3.5 2.9 0 1.3.7 2.2 2 2.7L9 17h1.9l2.1-4h1V17h1.7V7h-1.1Zm-.6 4.4h-1c-1.1 0-1.9-.5-1.9-1.5 0-1 .8-1.5 1.9-1.5h1v3Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function VkIcon({ size = 18, className = '' }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M6 8.2h2.1c.2 2.6 1.3 4.2 2.8 4.6V8.2h2v2.9c1.4-.2 2.5-1.7 2.8-2.9h2c-.3 1.7-1.1 2.9-2.1 3.6.9.6 2.3 1.9 2.8 3.9h-2.2c-.4-1.4-1.5-2.7-2.6-3.2v3.2h-.6c-3.4 0-6-2.4-6.4-6.3Z"
        fill="currentColor"
      />
    </svg>
  );
}
