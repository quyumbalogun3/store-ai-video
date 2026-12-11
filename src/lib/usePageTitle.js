import { useEffect } from 'react';

export default function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · Store AI Video` : 'Store AI Video';
  }, [title]);
}
