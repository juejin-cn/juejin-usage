import { createFileRoute, notFound } from '@tanstack/react-router';
import { Annual } from '../annual/Annual';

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
    return <Annual year={Number(Route.useParams().year)} />;
  },
});
