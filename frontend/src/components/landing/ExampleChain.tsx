import { memo } from "react";
import { EXAMPLES, type ChainStep } from "./landing-data";

const longest = (texts: string[]) =>
  texts.reduce((a, b) => (b.length > a.length ? b : a), "");

// Four steps, each with the longest texts any example has in that place. Drawn
// invisibly under the row, they keep its height the same for every example, so
// nothing below it moves when the example changes.
const TALLEST: ChainStep[] = [0, 1, 2, 3].map((i) => {
  const steps = EXAMPLES.flatMap((example) => example.chain[i] ?? []);
  const widest = steps.reduce((a, b) =>
    (b.text + (b.romanization ?? "")).length >
    (a.text + (a.romanization ?? "")).length
      ? b
      : a
  );
  return {
    ...widest,
    caption: longest(steps.map((step) => step.caption)),
    sub: longest(steps.map((step) => step.sub)),
  };
});

/** One search, step by step: from the example meaning to a real name. */
export const ExampleChain = memo(function ExampleChain({
  chain,
}: {
  chain: ChainStep[];
}) {
  return (
    <div className="grid">
      <div aria-hidden="true" className="invisible [grid-area:1/1]">
        <Steps chain={TALLEST} />
      </div>
      <div data-chain="" className="min-h-[168px] [grid-area:1/1]">
        <Steps chain={chain} />
      </div>
    </div>
  );
});

function Steps({ chain }: { chain: ChainStep[] }) {
  return (
    <div className="flex flex-wrap gap-y-[26px]">
      {chain.map((step, i) => {
        const leaf =
          i === 0
            ? "fill-limb2"
            : step.isName
              ? "fill-name-leaf"
              : "fill-word-leaf";
        return (
          <div key={i} className="min-w-0 flex-[1_1_220px]">
            <div className="flex min-h-[66px] flex-wrap items-end gap-x-3 pr-5">
              <span
                className={`text-[42px] leading-tight ${
                  step.isName ? "font-semibold text-name-ink" : "font-medium"
                }`}
              >
                {step.text}
              </span>
              {step.romanization && (
                <span className="text-xl leading-[1.9] text-mute italic">
                  {step.romanization}
                </span>
              )}
            </div>
            <div className="relative mt-1 h-[22px]">
              <div className="absolute inset-x-0 top-2.5 h-0.5 bg-limb" />
              <svg
                aria-hidden="true"
                width="30"
                height="18"
                viewBox="0 -9 30 18"
                className={`absolute top-0.5 left-0 ${leaf}`}
              >
                <path d="M0 0C6 -7.6 16 -6.5 26 0C16 6.5 6 7.6 0 0Z" />
              </svg>
            </div>
            <div className="mt-2 font-sans text-[17px] leading-[normal] font-semibold">
              {step.caption}
            </div>
            <div className="mt-0.5 pr-6 font-sans text-base leading-[1.4] text-mute">
              {step.sub}
            </div>
          </div>
        );
      })}
    </div>
  );
}
