import Link from "next/link";
import { Card } from "@/components/ui";

export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col justify-center gap-6 py-8">
      <div className="space-y-3">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-lime">Party game · 3–8 players</p>
        <h1 className="font-display text-5xl font-extrabold leading-[1.02] tracking-tight">
          Write the answer. <span className="text-violet">Spot the bluff.</span>
        </h1>
        <p className="text-lg text-white/75">
          Everyone answers the same question. Then you guess who wrote what. Fool the table and score.
        </p>
      </div>
      <Card className="space-y-4">
        <h2 className="font-display text-xl font-bold">How a round works</h2>
        <ol className="list-decimal space-y-2 pl-5 text-white/85">
          <li>Answer a prompt in 180 characters or less.</li>
          <li>Guess which player wrote each anonymous answer.</li>
          <li>Vote for the answer you like best, then watch the reveal.</li>
        </ol>
      </Card>
      <Link href="/clubs" className="flex min-h-14 items-center justify-center rounded-2xl bg-lime text-lg font-extrabold text-ink">
        Go to my clubs
      </Link>
      <p className="text-center text-xs text-white/50">
        Free to play. No ads, no tracking, and no AI-generated questions.
      </p>
    </div>
  );
}
