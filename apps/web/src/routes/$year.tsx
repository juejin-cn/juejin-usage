import { useEffect } from 'react';
import { createFileRoute, notFound } from '@tanstack/react-router';
import { Annual } from '../annual/Annual';

const DEFAULT_TITLE = 'AI用量 - 稀土掘金';

function upsertMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMeta(attr: 'name' | 'property', key: string) {
  document.head.querySelector(`meta[${attr}="${key}"]`)?.remove();
}

export const Route = createFileRoute('/$year')({
  beforeLoad: ({ params }) => {
    if (
      !/^20[0-9]{2}$/.test(params.year) ||
      +params.year < 2026 ||
      +params.year > new Date(Date.now() + 28800000).getUTCFullYear()
    )
      throw notFound();
  },
  component: function AnnualPage() {
    const year = Number(Route.useParams().year);

    useEffect(() => {
      const title = `${year}年度总结 - AI用量 - 稀土掘金`;
      const description = `稀土掘金-ai用量 ${year}年度总结`;
      document.title = title;
      upsertMeta('name', 'description', description);
      upsertMeta('property', 'og:title', title);
      upsertMeta('property', 'og:description', description);
      return () => {
        document.title = DEFAULT_TITLE;
        removeMeta('name', 'description');
        removeMeta('property', 'og:title');
        removeMeta('property', 'og:description');
      };
    }, [year]);

    return <Annual year={year} />;
  },
});
