import { notFound } from "next/navigation";
import { requireMember } from "@/lib/auth/session";
import { loadSavings } from "@/lib/savings/data";
import { PositionScreen } from "./position-screen";

// One position's detail (spec §4.3, frames O3, O3b, O3c, O3d): a manual savings item or an uploaded
// (statement) account, by its id. S1's loader reads every position (`loadSavings`, „a detail its own
// `positions` entry”); an id that names none of them — a stray address, an archived item with no month
// left in the history, an account with no upload — is the app's not-found.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requireMember();
  const { id } = await params;
  const { view } = await loadSavings();
  const series = view.positions.find((entry) => entry.position.id === id);
  if (series === undefined) notFound();
  return <PositionScreen series={series} />;
}
