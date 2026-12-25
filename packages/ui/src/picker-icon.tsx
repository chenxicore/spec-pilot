import { Bot, Terminal, Pi } from 'lucide-react';
import { useId } from 'react';

export function PickerIcon({ id }: { id: string }) {
  const gradient = useId();
  if (id === 'antigravity')
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id={gradient} x1="0%" y1="100%" x2="0%" y2="0%">
            <stop stopColor="#4285f4" />
            <stop offset=".4" stopColor="#5599ef" />
            <stop offset=".63" stopColor="#4fb476" />
            <stop offset=".83" stopColor="#f9b449" />
            <stop offset="1" stopColor="#e66261" />
          </linearGradient>
        </defs>
        <path fill={'url(#' + gradient + ')'} d="M1 21C5 20 6 1 12 1s7 19 11 20c-5 3-7-9-11-9S6 24 1 21Z" />
      </svg>
    );
  if (id === 'pi') return <Pi strokeWidth={1.8} />;
  if (id === 'claude')
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" stroke="#cf7957" strokeWidth="2.2">
        {Array.from({ length: 13 }, (_, i) => (
          <path
            key={i}
            transform={'rotate(' + (i * 360) / 13 + ' 12 12)'}
            d={'M12 13L' + (i % 2 ? 11 : 12) + ' ' + (i % 3 ? 1 : 3)}
          />
        ))}
      </svg>
    );
  if (id === 'opencode')
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <path fill="currentColor" fillRule="evenodd" d="M3 1h18v22H3zM8 6v12h8V6Z" />
        <path fill="currentColor" opacity=".4" d="M8 6h8v7H8z" />
      </svg>
    );
  if (id === 'codex')
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      >
        {Array.from({ length: 6 }, (_, i) => (
          <path
            key={i}
            transform={'rotate(' + 60 * i + ' 12 12)'}
            d="M8.5 10V5.8C10.2-.4 19.2 1 19.2 7.2L15.5 5.1 8.5 9.2"
          />
        ))}
      </svg>
    );
  return id.startsWith('local-') ? <Bot /> : <Terminal />;
}
