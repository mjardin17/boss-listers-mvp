import DashboardLoader from "./DashboardLoader";
import DashboardOverview from "./DashboardOverview";
import ReconnectBanner from "../../components/ReconnectBanner";

type DashboardPageProps = {
  searchParams?: Promise<{
    listingId?: string;
  }>;
};

export default async function DashboardPage({ searchParams }: DashboardPageProps) {
  const resolvedSearchParams = await searchParams;
  return (
    <main className="min-h-screen bg-zinc-950 px-4 pb-24 pt-6 text-zinc-100 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        <header>
          <p className="text-sm font-medium text-emerald-300">Boss Listers</p>
          <h1 className="mt-2 text-3xl font-bold tracking-normal">Analytics dashboard</h1>
        </header>

        <ReconnectBanner />

        {resolvedSearchParams?.listingId ? (
          <DashboardLoader listingId={resolvedSearchParams.listingId} />
        ) : (
          <DashboardOverview />
        )}
      </div>
    </main>
  );
}
