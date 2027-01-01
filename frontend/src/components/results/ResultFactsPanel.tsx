import type { ReactNode } from "react";
import { LeafMark } from "@/components/ui/LeafMark";
import type { NameResult } from "@/features/generator/types";
import { factsFor, type ResultsModel } from "@/features/generator/view-model";
import { RelatedForms } from "./RelatedForms";

function Fact({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="max-w-full min-w-0">
      <div className="font-sans text-[15px] font-semibold">{title}</div>
      <div className="mt-1.5 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

/**
 * What an open card or row adds to its face. Shared by Cards and Collapsed, so
 * the two cannot say different things about the same result.
 *
 * `matchNote` is not decoration: it is the only place that says a word was
 * matched by AI (a licensing requirement) or by meaning alone. One click deep
 * is fine; absent is not.
 */
export function ResultFactsPanel({
  result,
  model,
  id,
  className = "",
}: {
  result: NameResult;
  model: ResultsModel;
  id?: string;
  className?: string;
}) {
  const facts = factsFor(result, model);
  // A single step would only repeat the title.
  const chain = facts.chain.length > 1 ? facts.chain : [];
  // With no meaning, the face already shows `meaningSource` in its place.
  const source = facts.meaning ? facts.meaningSource : null;
  const about = [
    facts.origin,
    facts.alsoSurname && "Also a surname",
    facts.hiddenTrigger &&
      `Found through the English word “${facts.hiddenTrigger}”, which isn't shown here.`,
  ].filter((line): line is string => !!line);

  return (
    <div
      id={id}
      className={`flex flex-wrap gap-x-14 gap-y-[18px] text-[18px] ${className}`}
    >
      {(chain.length > 0 || facts.matchNote) && (
        <Fact title="How it connects">
          {chain.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[22px]">
              {chain.map((step, index) => (
                <span key={index} className="contents">
                  {index > 0 && (
                    <LeafMark kind={step.isName ? "name" : "word"} />
                  )}
                  <bdi className="min-w-0">{step.word}</bdi>
                </span>
              ))}
            </div>
          )}
          {facts.matchNote && (
            <p className={chain.length > 0 ? "mt-1" : ""}>{facts.matchNote}</p>
          )}
        </Fact>
      )}

      {facts.nameMeaning && (
        <Fact title="Meaning as a name">
          <p>{facts.nameMeaning}</p>
          {facts.nameMeaningSource && (
            <p className="text-mute italic">{facts.nameMeaningSource}</p>
          )}
        </Fact>
      )}

      {/* On a both-card this label is about the name, and with no separate name
          meaning it is the only text saying how the name and word are
          connected, so it must still show. */}
      {(source || (!facts.nameMeaning && facts.nameMeaningSource)) && (
        <Fact title="Where the meaning comes from">
          <p>{source ?? facts.nameMeaningSource}</p>
        </Fact>
      )}

      {about.length > 0 && (
        <Fact title="About this name">
          {about.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </Fact>
      )}

      {result.green && facts.relatedFormCount > 0 && (
        <Fact title="Related forms">
          <RelatedForms green={result.green} dirFor={model.dirFor} />
        </Fact>
      )}
    </div>
  );
}
